"""Project Planner MVP API over existing Workboard tasks and hierarchy."""
from django.db import transaction
from django.db.models import F, Q, Max, Min
from django.db.models.functions import Lower
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.text import slugify
from rest_framework import serializers, viewsets
from rest_framework.permissions import IsAuthenticated
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError

from apps.hierarchy.access import accessible_folders, accessible_spaces, can_access_scope
from apps.hierarchy.models import Folder, Space, WorkList
from apps.home.models import HomeTask
from apps.home.serializers import TaskSerializer
from apps.home.statuses import task_status_options
from apps.home.task_attachments import task_create_payload
from apps.home.views import TaskViewSet
from apps.workspaces.audit import record_audit
from apps.workspaces.models import Workspace, WorkspaceMembership
from .models import Project, ProjectGrant, ProjectList, ProjectTaskReference
from .policy import MANAGE, is_admin, role_for, visible_projects
from .serializers import (EmptyInput, GrantInput, OwnerInput, ProjectCreate, ProjectPatch,
                          TaskCreate, TaskPatch, WbsCreate, WbsMove)
from .services import (MAX_DEPTH, PlannerError, actor, assert_open, bump, check_version,
                       cleaned, command, date_order, eligible_members, get_project,
                       paginate, project_lists, project_task_roots, projects_tasks, remember, require_manager,
                       respond, version)

from .task_references import (create_linked_task, may_manage_reference_shares, overview_reference_rows,
                              project_reference_queryset, reference_sharing_choices,
                              replace_reference_shares, visible_references)

PREFIX = "/api/v1/project-planning/projects/"


def project_payload(project, member):
    role = role_for(project, member)
    capabilities = ["read"]
    active = not (project.archived_at or project.space.archived_at or project.root_folder.archived_at)
    if role in MANAGE:
        if active:
            capabilities += ["manage_plan", "manage_grants", "archive"]
        if project.archived_at and not project.space.archived_at and not project.root_folder.archived_at:
            capabilities.append("restore")
        if role == "ADMIN":
            capabilities.append("transfer_owner")
    elif role == "MEMBER" and active:
        capabilities.append("update_assigned_status")
    return {"id":project.id,"space_id":project.space_id,"root_folder_id":project.root_folder_id,
            "owner_membership_id":project.owner_membership_id,"slug":project.slug,"name":project.name,
            "description":project.description,"goals":project.goals,"success_criteria":project.success_criteria,
            "status":project.status,"start_date":project.start_date,"target_end_date":project.target_end_date,
            "effective_role":role,"capabilities":capabilities,"schedule_revision":project.schedule_revision,
            "created_at":project.created_at,"updated_at":project.updated_at,"archived_at":project.archived_at}


def task_payload(task, project, member, request):
    ids = [user.pk for user in task.assignees.all()]
    role = role_for(project, member)
    editable = False
    if role in MANAGE:
        request._project_planning_write = project.id
        editable = can_access_scope(request, task.work_list, write=True)
    parent_id = task.parent_id
    if parent_id and not projects_tasks(request, project).filter(pk=parent_id).exists():
        parent_id = None
    return {"id":task.id,"project_id":project.id,"home_list_id":task.work_list_id,"parent_task_id":parent_id,
            "title":task.title,"description":task.description,"status":task.status,"priority":task.priority,
            "assignee_user_ids":ids,"assignees":[{"id":user.id,"name":user.full_name or user.email} for user in task.assignees.all()],"estimate_minutes":task.time_estimate_minutes,"deadline_at":task.due_at,
            "tags":task.tags,"progress_percent":task.progress_percent,"planned_start_at":task.planned_start_at,
            "planned_duration_minutes":task.planned_duration_minutes,"created_at":task.created_at,"updated_at":task.updated_at,
            "etag":version(project,task.id),"can_edit":editable,
            "can_update_status":editable or (role == "MEMBER" and member.user_id in ids)}


def project_path(project):
    return f"{PREFIX}{project.id}/"


def grant_payload(grant):
    return {"membership_id":grant.membership_id,"role":grant.role,"granted_at":grant.granted_at}


def eligible_owner(request, project_or_space, membership_id):
    from types import SimpleNamespace
    space = project_or_space.space if isinstance(project_or_space, Project) else project_or_space
    member = WorkspaceMembership.objects.filter(pk=membership_id, workspace_id=space.workspace_id, state="ACTIVE").select_related("user","workspace").first()
    if member:
        target = SimpleNamespace(user=member.user,headers={"X-Workspace-ID":str(member.workspace_id)})
        if accessible_spaces(target, write=True, workspace=member.workspace).filter(pk=space.pk).exists():
            return member
    raise ValidationError({"owner_membership_id":"Choose an active workspace member with edit access to this Space."})


def list_target(request, project, list_id):
    if not list_id:
        raise ValidationError({"home_list_id":"Choose a List in this project."})
    result = project_lists(request, project).filter(pk=list_id).first()
    if not result or not can_access_scope(request, result, write=True):
        raise NotFound("Project List not found.")
    return result


def validate_assignees(data, request, project, task=None):
    if "assignee_user_ids" not in data:
        return
    choices = {m.user_id: m for m,_ in eligible_members(request, project, writers=True)}
    from types import SimpleNamespace
    scope = task.work_list if hasattr(task,"work_list") else task
    for uid in data["assignee_user_ids"]:
        if uid not in choices:
            raise ValidationError({"assignee_user_ids":"Choose active project members with task access."})
        lookup=SimpleNamespace(user=choices[uid].user,headers={"X-Workspace-ID":str(project.workspace_id)})
        if scope and not can_access_scope(lookup,scope):
            raise ValidationError({"assignee_user_ids":"Choose active project members with task access."})


def task_input(data):
    aliases={"deadline_at":"due_at","estimate_minutes":"time_estimate_minutes","assignee_user_ids":"assignee_ids",
             "parent_task_id":"parent","home_list_id":"work_list"}
    return {aliases.get(key,key):[str(x) for x in value] if key=="assignee_user_ids" else str(value) if key.endswith("_id") and value is not None else value
            for key,value in data.items()}


def save_canonical(request, project, data, instance=None):
    request._project_planning_write = project.id
    adapter = TaskViewSet()
    adapter.request = request
    if instance is not None:
        instance._prefetched_objects_cache = {}
    payload=task_input(data)
    if data.get("assignee_user_ids"):
        fallback = project.owner_membership if project.owner_membership.state == "ACTIVE" else actor(request)
        payload["accountable_person_id"] = str(fallback.user_id)
    serializer=TaskSerializer(instance,data=payload,partial=instance is not None,context={"request":request})
    serializer.is_valid(raise_exception=True)
    if instance is None:
        adapter.perform_create(serializer)
    else:
        adapter.perform_update(serializer)
    return serializer.instance


def project_folders(request, project):
    folders=list(accessible_folders(request, workspace=project.workspace).filter(space=project.space, archived_at__isnull=True))
    parents={}
    for folder in folders:
        parents.setdefault(folder.parent_id, []).append(folder)
    rows={}
    pending=[(project.root_folder,0)]
    while pending:
        node, depth=pending.pop()
        if node.id in rows:
            continue
        rows[node.id]=(node,depth)
        pending.extend((child,depth+1) for child in parents.get(node.id,[]))
    return rows


def task_depth(task):
    seen=set()
    while task:
        if task.pk in seen:
            raise PlannerError(409,"SCOPE_CONFLICT","Task hierarchy must not contain a cycle.")
        seen.add(task.pk)
        task=task.parent
    return len(seen)


def deepest_subtask(task):
    longest=0
    seen={task.pk}
    pending=[(task.pk,0)]
    while pending:
        pk,depth=pending.pop()
        for child in HomeTask.objects.filter(parent_id=pk).values_list("pk",flat=True):
            if child in seen:
                raise PlannerError(409,"SCOPE_CONFLICT","Task hierarchy must not contain a cycle.")
            seen.add(child)
            longest=max(longest,depth+1)
            pending.append((child,depth+1))
    return longest


def wbs_row(node, kind, project, request):
    if kind=="TASK":
        visible = projects_tasks(request, project)
        parent_id = node.parent_id if node.parent_id and visible.filter(pk=node.parent_id).exists() else node.work_list_id
        return {"id":node.id,"kind":kind,"parent_id":parent_id,"title":node.title,
                "task_id":node.id,"has_visible_children":visible.filter(parent_id=node.pk).exists()}
    parent=getattr(node,"parent_id",getattr(node,"folder_id",None))
    return {"id":node.id,"kind":kind,"parent_id":None if parent==project.root_folder_id else parent,
            "title":node.name,"has_visible_children": (
                project_lists(request,project).filter(folder_id=node.id).exists()
                or any(descendant.parent_id==node.id for descendant,_depth in project_folders(request,project).values())
            ) if kind=="PHASE" else project_task_roots(projects_tasks(request, project)).filter(work_list_id=node.id).exists()}


class ProjectViewSet(viewsets.ViewSet):
    permission_classes = [IsAuthenticated]

    def metadata_choices(self, request):
        member=actor(request)
        spaces=accessible_spaces(request, workspace=member.workspace).filter(archived_at__isnull=True).order_by("name","id")
        allowed=is_admin(member) or member.has_permission("manage_projects")
        writable=set(accessible_spaces(request,write=True,workspace=member.workspace).values_list("id",flat=True)) if allowed else set()
        return respond({"spaces":[{"id":s.id,"name":s.name,"can_create":s.id in writable} for s in spaces]})

    def overview_references(self, request):
        member = actor(request)
        if member.access_scope or not all(member.has_permission(key) for key in ("use_projects", "use_tasks")):
            raise PermissionDenied("You cannot view linked project work in this workspace.")
        return respond({"results": overview_reference_rows(request, member, visible_projects(request, member))})

    def list(self, request):
        member=actor(request)
        category=request.query_params.get("archived","exclude")
        if category not in ("exclude","include","only"):
            raise ValidationError({"archived":"Use exclude, include or only."})
        rows=visible_projects(request,member,archived=category!="exclude")
        if category=="only":
            rows=rows.filter(archived_at__isnull=False)
        if parameters:=request.query_params.get("space_id"):
            rows=rows.filter(space_id=serializers.UUIDField().run_validation(parameters))
        if status:=request.query_params.get("status"):
            rows=rows.filter(status=serializers.ChoiceField(choices=Project.Status.choices).run_validation(status))
        if search:=request.query_params.get("search"):
            if len(search)>120:
                raise ValidationError({"search":"Use 120 characters or fewer."})
            rows=rows.filter(name__icontains=search)
        rows=rows.select_related("space","root_folder").annotate(name_key=Lower("name"))
        page,next_cursor=paginate(request,member,rows,order=("name_key","id"))
        return respond({"results":[project_payload(p,member) for p in page],"next_cursor":next_cursor})

    @transaction.atomic
    def create(self, request):
        member=actor(request,lock=True)
        if not is_admin(member) and not member.has_permission("manage_projects"):
            raise PermissionDenied("You cannot create projects in this workspace.")
        key,digest,prior=command(request,member)
        if prior:
            project=get_project(request,member,prior.project_id)
            return respond(project_payload(project,member),201,tag=version(project),location=project_path(project))
        data=cleaned(ProjectCreate,request.data)
        date_order(data)
        space=accessible_spaces(request,write=True,workspace=member.workspace).filter(pk=data.pop("space_id"),archived_at__isnull=True).first()
        if not space:
            raise NotFound("Space not found.")
        # Serialize same-Space slug and hierarchy creation.
        space=Space.objects.select_for_update().get(pk=space.pk)
        default_owner = member.id
        if not WorkspaceMembership.objects.filter(pk=member.id, state="ACTIVE").exists():
            default_owner = WorkspaceMembership.objects.filter(workspace=member.workspace, user=member.workspace.owner,
                                                                state="ACTIVE").values_list("pk", flat=True).first()
        owner=eligible_owner(request,space,data.pop("owner_membership_id",default_owner))
        slug=data.pop("slug",None)
        if not slug:
            base=slugify(data["name"])[:85].strip("-_").replace("_","-") or "project"
            slug=base
            num=2
            while Project.objects.filter(workspace_id=member.workspace_id,space=space,slug=slug).exists():
                slug=f"{base}-{num}"; num+=1
        elif Project.objects.filter(workspace_id=member.workspace_id,space=space,slug=slug).exists():
            raise PlannerError(409,"SLUG_TAKEN","That project URL is already in use in this Space.")
        marker=Folder.objects.create(space=space,name=data["name"][:120],visibility="PRIVATE",
                                     position=(space.folders.filter(parent__isnull=True).aggregate(m=Max("position"))["m"] or 0)+1)
        project=Project.objects.create(workspace_id=member.workspace_id,space=space,root_folder=marker,owner_membership=owner,slug=slug,**data)
        ProjectList.objects.create(project=project,work_list=WorkList.objects.create(space=space,folder=marker,name="Tasks"))
        remember(member,key,digest,project)
        record_audit(request,project.workspace,"project.created","project",project.id,{"space_id":str(space.pk)})
        return respond(project_payload(project,member),201,tag=version(project),location=project_path(project))

    def retrieve(self,request,pk=None):
        member=actor(request)
        project=get_project(request,member,pk)
        return respond(project_payload(project,member),tag=version(project))

    @transaction.atomic
    def partial_update(self,request,pk=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member);assert_open(project);check_version(request,project)
        data=cleaned(ProjectPatch,request.data)
        if not data:
            raise ValidationError({"detail":"Choose a field to update."})
        date_order(data,project)
        before={key:str(getattr(project,key)) for key in data}
        for field,value in data.items():
            setattr(project,field,value)
        project.save(update_fields=tuple(data)+("updated_at",))
        if "name" in data:
            Folder.objects.filter(pk=project.root_folder_id).update(name=project.name[:120])
        bump(project)
        record_audit(request,project.workspace,"project.updated","project",project.id,{"before":before,"after":{key:str(val) for key,val in data.items()}})
        return respond(project_payload(project,member),tag=version(project))

    @transaction.atomic
    def lifecycle(self,request,pk=None,restore=False):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member)
        key,digest,prior=command(request,member)
        if prior:
            return respond(project_payload(project,member),tag=version(project))
        check_version(request,project);cleaned(EmptyInput,request.data)
        if restore and (project.space.archived_at or project.root_folder.archived_at):
            raise PlannerError(409,"SCOPE_ARCHIVED","Restore the parent Space before restoring this project.")
        project.archived_at=None if restore else project.archived_at or timezone.now()
        project.save(update_fields=("archived_at","updated_at"))
        bump(project)
        remember(member,key,digest,project)
        record_audit(request,project.workspace,"project.restored" if restore else "project.archived","project",project.id,{})
        return respond(project_payload(project,member),tag=version(project))

    @transaction.atomic
    def transfer(self,request,pk=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        if not is_admin(member):
            raise PermissionDenied("Only a workspace admin may transfer ownership.")
        key,digest,prior=command(request,member)
        if prior:
            return respond(project_payload(project,member),tag=version(project))
        check_version(request,project)
        target=eligible_owner(request,project,cleaned(OwnerInput,request.data)["new_owner_membership_id"])
        old=project.owner_membership_id
        project.owner_membership=target
        project.save(update_fields=("owner_membership","updated_at"))
        bump(project)
        remember(member,key,digest,project)
        record_audit(request,project.workspace,"project.owner_changed","project",project.id,{"before":str(old),"after":str(target.pk)})
        return respond(project_payload(project,member),tag=version(project))

    def options(self,request,pk=None):
        member=actor(request)
        project=get_project(request,member,pk)
        role=role_for(project,member)
        lists=project_lists(request,project)
        can_compose = role in MANAGE and not member.access_scope and not (
            project.archived_at or project.space.archived_at or project.root_folder.archived_at
        ) and all(member.has_permission(key) for key in ("use_projects", "use_tasks", "create_tasks"))
        if can_compose:
            request._project_planning_write = project.id
        response={"lists":[{"id":row.pk,"name":row.name,"statuses":task_status_options(row,project.workspace),
                            "can_create_task":can_compose and can_access_scope(request,row,write=True)}
                           for row in lists.order_by("name","pk")],
                  "members":[],"grant_candidates":[]}
        if role in MANAGE:
            response["members"]=[{"membership_id":m.id,"user_id":m.user_id,"name":m.user.full_name or m.user.email,"role":r} for m,r in eligible_members(request,project,writers=True)]
            response["grant_candidates"]=[{"membership_id":m.id,"name":m.user.full_name or m.user.email} for m in WorkspaceMembership.objects.filter(workspace_id=member.workspace_id,state="ACTIVE").select_related("user").order_by("user__full_name","pk")]
        return respond(response,tag=version(project))

    def grants(self,request,pk=None):
        member=actor(request)
        project=get_project(request,member,pk)
        require_manager(project,member)
        rows,token=paginate(request,member,project.grants.all(),order=("id",))
        return respond({"results":[grant_payload(row) for row in rows],"next_cursor":token},tag=version(project))

    @transaction.atomic
    def grant(self,request,pk=None,membership_id=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member);assert_open(project);check_version(request,project)
        target=get_object_or_404(WorkspaceMembership,workspace_id=member.workspace_id,pk=membership_id,state="ACTIVE")
        if target.id==project.owner_membership_id or is_admin(target):
            raise ValidationError({"membership_id":"Owner and workspace admin access is not changed with project grants."})
        row=project.grants.filter(membership=target).first()
        before=row.role if row else None
        role=cleaned(GrantInput,request.data)["role"] if request.method=="PUT" else None
        if not is_admin(member) and "MANAGER" in (before,role):
            raise PermissionDenied("Only a workspace admin can change manager grants.")
        if before==role:
            return respond(grant_payload(row) if row else None,200 if row else 204,tag=version(project))
        if role in ("VIEWER",None) and HomeTask.objects.filter(workspace=project.workspace,work_list__project_binding__project=project,
                    archived_at__isnull=True,completed_at__isnull=True).filter(Q(assignees=target.user_id)|Q(reviewers=target.user_id)).exists():
            raise PlannerError(409,"ASSIGNMENTS_REMAIN","Reassign this person's open project work before removing edit access.")
        if role:
            project.grants.update_or_create(membership=target,defaults={"role":role})
        elif row:
            row.delete()
        bump(project)
        record_audit(request,project.workspace,"project.grant_changed","project",project.id,
                     {"membership_id":str(target.pk),"before":before,"after":role})
        if not role:
            return respond(None,204,tag=version(project))
        return respond(grant_payload(project.grants.get(membership=target)),tag=version(project))


    def tasks(self,request,pk=None):
        member=actor(request)
        project=get_project(request,member,pk)
        if project.archived_at:
            return respond({"results":[],"next_cursor":None})
        rows=projects_tasks(request,project)
        for key,field in (("home_list_id","work_list_id"),("parent_task_id","parent_id")):
            if raw:=request.query_params.get(key):
                rows=rows.filter(**{field:serializers.UUIDField().run_validation(raw)})
        where=request.query_params
        def values(name,validator,maximum=25):
            raw=where.getlist(name)
            if len(raw)>maximum:
                raise ValidationError({name:"Too many filters."})
            return [validator.run_validation(x) for x in raw]
        if states:=values("status",serializers.CharField(max_length=32)):
            rows=rows.filter(status__in=states)
        if priorities:=values("priority",serializers.ChoiceField(choices=HomeTask.Priority.choices),4):
            rows=rows.filter(priority__in=priorities)
        if assignees:=values("assignee",serializers.UUIDField()):
            rows=rows.filter(assignees__in=assignees).distinct()
        if tags:=values("tag",serializers.CharField(max_length=40)):
            tag_filter=Q(pk__in=[])
            for tag in tags:
                tag_filter |= Q(tags__contains=[tag])
            rows=rows.filter(tag_filter)
        if search:=where.get("search"):
            rows=rows.filter(title__icontains=serializers.CharField(max_length=120).run_validation(search))
        if (state:=where.get("state","all")) not in {"all","open","closed"}:
            raise ValidationError({"state":"Use open, closed or all."})
        if state!="all":
            rows=rows.filter(completed_at__isnull=state=="open")
        from datetime import datetime, time
        from zoneinfo import ZoneInfo
        for key,lookup in (("due_from","due_at__gte"),("due_before","due_at__lt")):
            if raw:=where.get(key):
                day=serializers.DateField().run_validation(raw)
                rows=rows.filter(**{lookup:datetime.combine(day,time.min,tzinfo=ZoneInfo(project.workspace.time_zone))})
        sort=where.get("sort","wbs")
        ordering={"wbs":("project_wbs_position","id"),"due":("due_at","id"),"title":("title_key","id")}
        if sort not in ordering:
            raise ValidationError({"sort":"Use wbs, due or title."})
        page,token=paginate(request,member,rows.annotate(title_key=Lower("title")),order=ordering[sort])
        return respond({"results":[task_payload(task,project,member,request) for task in page],"next_cursor":token})

    @transaction.atomic
    def create_task(self,request,pk=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member);assert_open(project)
        request._project_planning_write=project.id
        key,digest,prior=command(request,member)
        if prior:
            task=get_object_or_404(projects_tasks(request,project),pk=prior.result_id)
        else:
            data=cleaned(TaskCreate,request.data)
            home=list_target(request,project,data["home_list_id"])
            parent=None
            if data.get("parent_task_id"):
                parent=get_object_or_404(projects_tasks(request,project),pk=data["parent_task_id"],work_list=home)
                if task_depth(parent)>=MAX_DEPTH:
                    raise ValidationError({"parent_task_id":"This branch reached its maximum depth."})
            validate_assignees(data,request,project,home)
            task=save_canonical(request,project,data)
            sibling_end=HomeTask.objects.filter(work_list=home,parent=parent,archived_at__isnull=True).exclude(pk=task.pk).aggregate(m=Max("project_wbs_position"))["m"]
            task.project_wbs_position=(sibling_end if sibling_end is not None else -1)+1
            task.save(update_fields=("project_wbs_position",))
            bump(project)
            remember(member,key,digest,project,task.pk)
        return respond(task_payload(task,project,member,request),201,tag=version(project,task.id),location=f"{project_path(project)}tasks/{task.id}/")

    @transaction.atomic
    def compose_task(self, request, pk=None):
        """Create a top-level project task using the standard New Task form."""
        member = actor(request, lock=True)
        if member.access_scope or not all(member.has_permission(key) for key in ("use_projects", "use_tasks", "create_tasks")):
            raise PermissionDenied("Task creation is disabled for your workspace role.")
        project = get_project(request, member, pk, lock=True)
        require_manager(project, member)
        assert_open(project)
        payload = task_create_payload(request)
        if not isinstance(payload, dict) or payload.get("parent"):
            raise ValidationError({"parent": "Use the Project Planner to create a project subtask."})
        destination = request.query_params.get("destination_workspace")
        if destination:
            destination_id = serializers.UUIDField().run_validation(destination)
            if destination_id != project.workspace_id:
                data = create_linked_task(request, project, payload, destination_id)
                bump(project)
                return respond(data, 201)
        home_id = serializers.UUIDField().run_validation(payload.get("work_list"))
        request._project_planning_write = project.id
        home = list_target(request, project, home_id)
        serializer = TaskSerializer(data={**payload, "work_list": str(home.pk)}, context={"request": request})
        serializer.is_valid(raise_exception=True)
        for key, error_field in (("assignees", "assignee_ids"), ("reviewers", "reviewer_ids")):
            try:
                validate_assignees({"assignee_user_ids": [u.pk for u in serializer.validated_data.get(key, [])]}, request, project, home)
            except ValidationError as error:
                raise ValidationError({error_field: error.detail["assignee_user_ids"]}) from None
        adapter = TaskViewSet()
        adapter.request = request
        adapter.perform_create(serializer)
        task = serializer.instance
        sibling_end = HomeTask.objects.filter(work_list=home, parent__isnull=True, archived_at__isnull=True).exclude(pk=task.pk).aggregate(
            end=Max("project_wbs_position"))["end"]
        task.project_wbs_position = (sibling_end if sibling_end is not None else -1) + 1
        task.save(update_fields=("project_wbs_position",))
        bump(project)
        return respond(serializer.data, 201, tag=version(project, task.id),
                       location=f"{project_path(project)}tasks/{task.id}/")

    def task_references(self, request, pk=None):
        member = actor(request)
        project = get_project(request, member, pk)
        if project.archived_at or project.space.archived_at or project.root_folder.archived_at:
            return respond({"results": [], "next_cursor": None})
        raw_cursor = request.query_params.get("cursor")
        after = serializers.IntegerField(min_value=1, max_value=9223372036854775807).run_validation(raw_cursor) if raw_cursor else None
        return respond(visible_references(request, member, project, after))

    def task_reference_detail(self,request,pk=None,task_id=None):
        member=actor(request)
        if member.access_scope or not all(member.has_permission(key) for key in ("use_projects","use_tasks")):
            raise PermissionDenied("You cannot view this linked task.")
        project=get_project(request,member,pk)
        assert_open(project)
        refs=ProjectTaskReference.objects.filter(project=project,task_id=task_id,task__archived_at__isnull=True)
        row=get_object_or_404(project_reference_queryset(request,member,refs).select_related("task__workspace"))
        task=row.task
        return respond({"id":str(task.pk),"title":task.title,"description":task.description,"status":task.status,
                        "priority":task.priority,"due_at":task.due_at,"workspace_name":task.workspace.name})

    @transaction.atomic
    def task_reference_sharing(self,request,pk=None,task_id=None):
        writing=request.method=="PUT"
        member=actor(request,lock=writing)
        project=get_project(request,member,pk,lock=writing)
        require_manager(project,member)
        assert_open(project)
        query=ProjectTaskReference.objects.filter(project=project,task_id=task_id,task__archived_at__isnull=True)
        if writing:
            query=query.select_for_update(of=("self",))
        ref=get_object_or_404(query.select_related("project","task__workspace","task__work_list"))
        if not may_manage_reference_shares(request,member,ref):
            raise PermissionDenied("You need permission to manage this project and share the original task.")
        if writing:
            ids=serializers.ListField(child=serializers.UUIDField(),max_length=200).run_validation(request.data.get("recipients"))
            replace_reference_shares(request,project,ref,ids)
        return respond({"recipients":reference_sharing_choices(request,project,ref)})

    def read_task(self,request,pk=None,task_id=None):
        member=actor(request)
        project=get_project(request,member,pk)
        task=get_object_or_404(projects_tasks(request,project),pk=task_id)
        return respond(task_payload(task,project,member,request),tag=version(project,task.id))

    @transaction.atomic
    def patch_task(self,request,pk=None,task_id=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        assert_open(project)
        task=get_object_or_404(projects_tasks(request,project),pk=task_id)
        data=cleaned(TaskPatch,request.data)
        if not data:
            raise ValidationError({"detail":"Choose a task field to update."})
        role=role_for(project,member)
        request._project_planning_write=project.id
        if role in MANAGE:
            if not can_access_scope(request,task.work_list,write=True):
                raise PermissionDenied("You cannot edit this List.")
        elif not (role=="MEMBER" and set(data)<= {"status","progress_percent"} and task.assignees.filter(pk=member.user_id).exists()):
            raise PermissionDenied("Members may update only status and progress of their assigned work.")
        check_version(request,project,task.id)
        validate_assignees(data,request,project,task)
        task=save_canonical(request,project,data,instance=task)
        bump(project)
        return respond(task_payload(task,project,member,request),tag=version(project,task.id))

    def wbs(self,request,pk=None):
        from django.core import signing
        from .services import scope_hash
        member=actor(request)
        project=get_project(request,member,pk)
        if project.archived_at:
            return respond({"results":[],"next_cursor":None},tag=version(project,"structure"))
        params=request.query_params
        pk_raw=params.get("parent_id")
        parent_id=serializers.UUIDField().run_validation(pk_raw) if pk_raw else None
        kind=params.get("parent_kind")
        if kind and kind not in ("PHASE","LIST","TASK"):
            raise ValidationError({"parent_kind":"Choose PHASE, LIST, or TASK."})
        if bool(parent_id)!=bool(kind):
            raise ValidationError({"parent_id":"Send both a parent kind and ID, or neither for the project root."})
        folders=project_folders(request,project)
        pairs=[]
        task_rows=projects_tasks(request,project)
        lists=project_lists(request,project)
        if kind=="TASK":
            parent=get_object_or_404(task_rows,pk=parent_id)
            pairs=[("TASK",row) for row in task_rows.filter(parent_id=parent.id).order_by(F("project_wbs_position").asc(nulls_last=True),"id")]
        elif kind=="LIST":
            home=get_object_or_404(lists,pk=parent_id)
            pairs=[("TASK",row) for row in project_task_roots(task_rows).filter(work_list=home).order_by(F("project_wbs_position").asc(nulls_last=True),"id")]
        else:
            parent_id=parent_id or project.root_folder_id
            if parent_id not in folders:
                raise NotFound("Project phase not found.")
            pairs=[("PHASE", row) for row,_depth in folders.values() if row.parent_id==parent_id]
            pairs += [("LIST",row) for row in lists.filter(folder_id=parent_id)]
            pairs.sort(key=lambda pair:(pair[1].position,str(pair[1].id)))
        try:
            limit=int(params.get("limit",50))
            offset=0
            assert 1 <= limit <= 100
            if token:=params.get("cursor"):
                payload=signing.loads(token,salt="workboard.project.wbs.v1",max_age=1800)
                assert payload["scope"]==scope_hash(request,member) and payload["version"]==project.row_version
                offset=int(payload["offset"])
                assert 0 <= offset <= len(pairs)
        except (ValueError,TypeError,KeyError,AssertionError,signing.BadSignature) as exc:
            raise PlannerError(400,"INVALID_CURSOR","Restart paging with the current project structure.") from exc
        result=[wbs_row(row,kind,project,request) for kind,row in pairs[offset:offset+limit]]
        more=offset+limit<len(pairs)
        token=signing.dumps({"scope":scope_hash(request,member),"version":project.row_version,"offset":offset+limit},salt="workboard.project.wbs.v1") if more else None
        return respond({"results":result,"next_cursor":token},tag=version(project,"structure"))

    @transaction.atomic
    def create_node(self,request,pk=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member);assert_open(project)
        request._project_planning_write=project.id
        key,digest,prior=command(request,member)
        data=cleaned(WbsCreate,request.data)
        kind=data["kind"]
        if prior:
            rows=project_folders(request,project) if kind=="PHASE" else None
            node=rows.get(prior.result_id,(None,0))[0] if rows is not None else project_lists(request,project).filter(pk=prior.result_id).first()
            if not node:
                raise NotFound("Project node not found.")
        else:
            check_version(request,project,"structure")
            folders=project_folders(request,project)
            parent,depth=folders.get(data.get("parent_id") or project.root_folder_id,(None,0))
            if not parent or not can_access_scope(request,parent,write=True):
                raise NotFound("Project phase not found.")
            if depth>=MAX_DEPTH:
                raise ValidationError({"parent_id":"This branch reached its maximum depth."})
            position=max(parent.children.aggregate(m=Max("position"))["m"] or 0,parent.lists.aggregate(m=Max("position"))["m"] or 0)+1
            if kind=="PHASE":
                node=Folder.objects.create(space=project.space,parent=parent,name=data["title"],position=position)
            else:
                node=WorkList.objects.create(space=project.space,folder=parent,name=data["title"],position=position)
                ProjectList.objects.create(project=project,work_list=node)
            bump(project)
            remember(member,key,digest,project,node.pk)
            record_audit(request,project.workspace,"project.structure_created","project",project.id,{"node_id":str(node.pk),"kind":kind})
        return respond(wbs_row(node,kind,project,request),201,tag=version(project,"structure"),location=project_path(project)+"wbs/")

    @transaction.atomic
    def move_node(self,request,pk=None):
        member=actor(request,lock=True)
        project=get_project(request,member,pk,lock=True)
        require_manager(project,member);assert_open(project)
        request._project_planning_write=project.id
        key,digest,prior=command(request,member)
        data=cleaned(WbsMove,request.data)
        kind=data["kind"]
        task_rows=projects_tasks(request,project)
        lists=project_lists(request,project)
        folders=project_folders(request,project)
        node_id=data["node_id"]
        if kind=="TASK":
            node=get_object_or_404(task_rows,pk=node_id)
            if not can_access_scope(request,node.work_list,write=True):
                raise PermissionDenied("You cannot edit this List.")
        elif kind=="LIST":
            node=list_target(request,project,node_id)
        else:
            node=folders.get(node_id,(None,0))[0]
            if not node or node.pk==project.root_folder_id or not can_access_scope(request,node,write=True):
                raise NotFound("Project phase not found.")
        if prior:
            return respond(wbs_row(node,kind,project,request),tag=version(project,"structure"))
        check_version(request,project,"structure")
        destination=data["new_parent_id"]
        if kind=="TASK":
            if destination==node.work_list_id or destination is None:
                parent=None
            else:
                parent=get_object_or_404(task_rows,pk=destination,work_list_id=node.work_list_id)
                cursor=parent
                while cursor:
                    if cursor.pk==node.pk:
                        raise ValidationError({"new_parent_id":"This move creates a task cycle."})
                    cursor=cursor.parent
            if (task_depth(parent) if parent else 0)+deepest_subtask(node)+1>MAX_DEPTH:
                raise ValidationError({"new_parent_id":"This branch would exceed the maximum depth."})
            node.parent=parent
            node.save(update_fields=("parent","updated_at"))
            siblings=list(task_rows.filter(work_list_id=node.work_list_id,parent=parent).exclude(pk=node.pk)
                          .order_by(F("project_wbs_position").asc(nulls_last=True),"pk"))
            field="project_wbs_position"
        else:
            parent,new_depth=folders.get(destination or project.root_folder_id,(None,0))
            if not parent or not can_access_scope(request,parent,write=True):
                raise NotFound("Destination phase not found.")
            parent_attr="parent" if kind=="PHASE" else "folder"
            if kind=="PHASE":
                cursor=parent
                while cursor:
                    if cursor.pk==node.pk:
                        raise ValidationError({"new_parent_id":"This move creates a phase cycle."})
                    cursor=cursor.parent
                current_depth=folders[node.pk][1]
                subtree_depth=0
                for descendant,item_depth in folders.values():
                    cursor=descendant
                    while cursor and cursor.pk!=node.pk:
                        cursor=cursor.parent
                    if cursor:
                        subtree_depth=max(subtree_depth,item_depth-current_depth)
                if new_depth+1+subtree_depth>MAX_DEPTH:
                    raise ValidationError({"new_parent_id":"This branch would exceed the maximum depth."})
            setattr(node,parent_attr,parent)
            node.save(update_fields=(parent_attr,))
            kind_siblings=[sibling for sibling,_ in folders.values() if sibling.parent_id==parent.id] if kind=="PHASE" else list(lists.filter(folder=parent))
            siblings=sorted([s for s in kind_siblings if s.pk!=node.pk],key=lambda row:(row.position,str(row.pk)))
            field="position"
        anchor=data.get("before_id") or data.get("after_id")
        at=len(siblings)
        if anchor:
            index=next((index for index,row in enumerate(siblings) if row.pk==anchor),None)
            if index is None:
                raise ValidationError({"before_id":"That sibling is not available at this destination."})
            at=index+(1 if "after_id" in data else 0)
        siblings.insert(at,node)
        for pos,row in enumerate(siblings):
            setattr(row,field,pos)
        type(node).objects.bulk_update(siblings,[field])
        bump(project)
        remember(member,key,digest,project,node.pk)
        record_audit(request,project.workspace,"project.structure_moved","project",project.id,{"node_id":str(node.pk),"parent_id":str(destination or "")})
        return respond(wbs_row(node,kind,project,request),tag=version(project,"structure"))
