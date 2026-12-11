import hashlib
import secrets
from datetime import datetime, time as datetime_time, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Prefetch, Q
from django.utils import timezone
from django.utils.dateparse import parse_date
from django.utils.text import slugify
from rest_framework import serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import MethodNotAllowed, NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.home.access import visible_task_filter
from apps.home.models import HomeTask, HomeTaskTimeEntry, MemberTaskPriority
from apps.home.schedule_history import record_schedule_revision
from apps.home.serializers import MemberTaskPrioritySerializer
from apps.authentication.services.member_setup import generate_temporary_password, send_member_setup_email, send_workspace_invitation_email
from .audit import record_audit
from .designation_catalog import DesignationCatalogMixin, designation_label
from .context import active_membership_for, active_workspace_for
from .portal_access import has_portal_workspace_access
from .models import Team, TeamAgentMembership, TeamBookmark, TeamMembership, TeamStandup, Workspace, WorkspaceAgent, WorkspaceInvitation, WorkspaceMembership, WorkspaceReportingManagerHistory, WorkspaceRole, WorkspaceSavedTaskView, WorkspaceTimeOff
from .invitation_onboarding import InvitationOnboardingMixin, accept_membership, check_open_invitation, configured_profile
from .presence import hourly_presence_for_date, record_presence_hour
from .serializers import AuditEventSerializer, ManualWorkspaceMemberSerializer, TeamAgentMembershipSerializer, TeamBookmarkSerializer, TeamMembershipSerializer, TeamSerializer, TeamStandupSerializer, WorkspaceAgentSerializer, WorkspaceInvitationSerializer, WorkspaceMembershipSerializer, WorkspaceMemberDetailsSerializer, WorkspaceRoleSerializer, WorkspaceSavedTaskViewSerializer, WorkspaceSerializer, WorkspaceTimeOffSerializer, WorkspacePriorityColorsSerializer, WORKSPACE_PERMISSION_KEYS


def _workspace_permission_set(membership):
    """Resolve inherited role permissions, then apply per-person allow/deny overrides."""
    return {key: membership.has_permission(key) for key in WORKSPACE_PERMISSION_KEYS}


def _has_workspace_permission(membership, permission):
    return membership.has_permission(permission)


def _team_reporting_graph(members, agents):
    graph = {}
    for row in members:
        source = f"human:{row.membership.user_id}"
        target = (f"agent:{row.manager_agent.agent_id}" if row.manager_agent_id else
                  f"human:{row.manager.membership.user_id}" if row.manager_id else None)
        graph[source] = target
    for row in agents:
        source = f"agent:{row.agent_id}"
        target = (f"human:{row.manager_member.membership.user_id}" if row.manager_member_id else
                  f"agent:{row.manager.agent_id}" if row.manager_id else None)
        graph[source] = target
    return graph


@transaction.atomic
def _set_workspace_reporting_manager(workspace, actor_kind, actor_id, manager_kind, manager_id, changed_by=None):
    """Set one workspace-level reporting edge and reject mixed-actor cycles."""
    # Keep locking queries on their base tables: PostgreSQL rejects FOR UPDATE
    # on the nullable side of the manager outer joins.
    members = list(workspace.memberships.select_for_update())
    agents = list(workspace.agents.select_for_update())
    member_by_user = {str(row.user_id): row for row in members}
    member_by_pk = {str(row.pk): row for row in members}
    agent_by_id = {str(row.id): row for row in agents}
    actor_key = f"{actor_kind}:{actor_id}"
    if actor_kind == "human":
        actor = member_by_user.get(str(actor_id))
        if actor is None:
            raise NotFound("Workspace member not found.")
    else:
        actor = agent_by_id.get(str(actor_id))
        if actor is None:
            raise NotFound("Workspace agent not found.")

    selected_manager = None
    manager_key = None
    if manager_id:
        source = member_by_user if manager_kind == "human" else agent_by_id
        selected_manager = source.get(str(manager_id))
        active = selected_manager and (selected_manager.state == WorkspaceMembership.State.ACTIVE if manager_kind == "human" else selected_manager.state == WorkspaceAgent.State.ACTIVE)
        if not active:
            raise ValidationError({"manager_id": "Choose an active person or agent in this workspace."})
        manager_key = f"{manager_kind}:{manager_id}"
        if actor_key == manager_key:
            raise ValidationError({"manager_id": "An actor cannot report to themselves."})

    graph = {}
    for row in members:
        manager = member_by_pk.get(str(row.manager_id)) if row.manager_id else None
        graph[f"human:{row.user_id}"] = (f"agent:{row.manager_agent_id}" if row.manager_agent_id else f"human:{manager.user_id}" if manager else None)
    for row in agents:
        manager = member_by_pk.get(str(row.manager_member_id)) if row.manager_member_id else None
        graph[f"agent:{row.id}"] = (f"human:{manager.user_id}" if manager else f"agent:{row.manager_agent_id}" if row.manager_agent_id else None)
    graph[actor_key] = manager_key
    cursor, seen = manager_key, set()
    while cursor and cursor not in seen:
        if cursor == actor_key:
            raise ValidationError({"manager_id": "This reporting line would create a cycle."})
        seen.add(cursor)
        cursor = graph.get(cursor)

    old_manager_id = actor.manager_id if actor_kind == "human" else None
    old_manager_agent_id = actor.manager_agent_id if actor_kind == "human" else None
    if actor_kind == "human":
        actor.manager = selected_manager if manager_kind == "human" else None
        actor.manager_agent = selected_manager if manager_kind == "agent" else None
        actor.save(update_fields=("manager", "manager_agent"))
        if (old_manager_id, old_manager_agent_id) != (actor.manager_id, actor.manager_agent_id):
            effective_at = timezone.now()
            WorkspaceReportingManagerHistory.objects.filter(
                employee_membership=actor, effective_until__isnull=True,
            ).update(effective_until=effective_at)
            manager_member = selected_manager if manager_kind == "human" else None
            manager_agent = selected_manager if manager_kind == "agent" else None
            WorkspaceReportingManagerHistory.objects.create(
                workspace=workspace,
                employee_membership=actor,
                manager_membership=manager_member,
                manager_agent=manager_agent,
                employee_name_snapshot=actor.user.full_name or actor.user.email,
                manager_name_snapshot=(manager_member.user.full_name or manager_member.user.email) if manager_member else (manager_agent.name if manager_agent else ""),
                effective_from=effective_at,
                changed_by=changed_by,
            )
    else:
        actor.manager_agent = selected_manager if manager_kind == "agent" else None
        actor.manager_member = selected_manager if manager_kind == "human" else None
        actor.save(update_fields=("manager_agent", "manager_member", "updated_at"))
    return actor


class WorkspaceViewSet(InvitationOnboardingMixin, DesignationCatalogMixin, viewsets.ModelViewSet):
    serializer_class = WorkspaceSerializer
    permission_classes = (IsAuthenticated,)
    http_method_names = ("get", "post", "patch", "delete", "head", "options")

    def get_object(self):
        from .developer_scope import require_developer_surface
        workspace = super().get_object()
        if has_portal_workspace_access(self.request):
            return workspace
        membership = next(iter(workspace.request_memberships), None)
        if membership is not None:
            from .member_scope import require_member_scope_surface
            require_developer_surface(self.request, membership)
            require_member_scope_surface(self.request, membership)
            from .feature_policy import require_feature_surface
            require_feature_surface(self.request, membership)
        return workspace

    def destroy(self, request, *args, **kwargs):
        # DELETE is enabled for explicit member, team, priority and time-off
        # actions below. A workspace itself must never be deleted via the
        # generic ModelViewSet detail route.
        raise MethodNotAllowed(request.method)

    @staticmethod
    def _open_tasks_for_member(workspace, user, team=None):
        tasks = HomeTask.objects.filter(
            workspace=workspace,
            archived_at__isnull=True,
            completed_at__isnull=True,
        ).filter(Q(assignees=user) | Q(reviewers=user))
        if team is not None:
            tasks = tasks.filter(team=team)
        return tasks.distinct()

    @staticmethod
    def _require_reassignment(tasks):
        if tasks.exists():
            raise ValidationError({
                "user_id": "Reassign this member's open tasks and reviews before removing or suspending them."
            })

    def get_queryset(self):
        rows = Workspace.objects.all()
        if not has_portal_workspace_access(self.request):
            rows = rows.filter(memberships__user=self.request.user, memberships__state=WorkspaceMembership.State.ACTIVE).distinct()
        return rows.prefetch_related(Prefetch("memberships", queryset=WorkspaceMembership.objects.select_related("custom_role__parent").filter(user=self.request.user, state=WorkspaceMembership.State.ACTIVE), to_attr="request_memberships"))

    def perform_create(self, serializer):
        name = serializer.validated_data["name"]
        base = slugify(name)[:135] or "workspace"
        slug = base
        suffix = 2
        while Workspace.objects.filter(slug=slug).exists():
            slug = f"{base[:145]}-{suffix}"
            suffix += 1
        with transaction.atomic():
            workspace = serializer.save(owner=self.request.user, slug=slug)
            WorkspaceMembership.objects.create(workspace=workspace, user=self.request.user, role=WorkspaceMembership.Role.OWNER)
            record_audit(self.request, workspace, "workspace.created", "workspace", workspace.id)

    @transaction.atomic
    def perform_update(self, serializer):
        membership = active_membership_for(self.request, serializer.instance)
        if not membership.has_permission("manage_workspace"):
            raise PermissionDenied("You do not have permission to edit workspace settings.")
        workspace = serializer.instance
        previous_name = workspace.name
        previous_calendar = {key: getattr(workspace, key) for key in ("time_zone", "work_days", "workday_start", "workday_end", "holidays")}
        workspace = serializer.save()
        if workspace.name != previous_name:
            record_audit(self.request, workspace, "workspace.renamed", "workspace", workspace.id, {"previous_name": previous_name, "name": workspace.name})
        changed_calendar = {
            key: (current.isoformat() if hasattr(current := getattr(workspace, key), "isoformat") else current)
            for key, value in previous_calendar.items()
            if value != getattr(workspace, key)
        }
        if changed_calendar:
            record_audit(self.request, workspace, "workspace.work_calendar_updated", "workspace", workspace.id, changed_calendar)
            scheduled_tasks = HomeTask.objects.filter(workspace=workspace, archived_at__isnull=True).filter(
                Q(planned_start_date__isnull=False)
                | Q(planned_start_at__isnull=False)
                | Q(due_at__isnull=False)
                | Q(planned_duration_minutes__isnull=False)
                | Q(predecessor_edges__isnull=False)
            ).distinct().values_list("id", flat=True)
            for task_id in scheduled_tasks.iterator():
                record_schedule_revision(
                    task_id,
                    self.request.user,
                    "WORKSPACE_CALENDAR_CHANGED",
                    "Forecast recalculated after workspace working calendar settings changed.",
                )

    @action(detail=True, methods=("get", "put"), url_path="priority-colors")
    def priority_colors(self, request, pk=None):
        workspace = self.get_object()
        membership = active_membership_for(request, workspace)
        if request.method == "GET":
            return Response({"priority_colors": workspace.priority_colors})
        if not membership.has_permission("manage_tasks"):
            raise PermissionDenied("You do not have permission to manage workspace task settings.")
        serializer = WorkspacePriorityColorsSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        workspace.priority_colors = serializer.validated_data["priority_colors"]
        workspace.save(update_fields=("priority_colors", "updated_at"))
        record_audit(request, workspace, "workspace.priority_colors_updated", "workspace", workspace.id, {"priority_colors": workspace.priority_colors})
        return Response({"priority_colors": workspace.priority_colors})

    @action(detail=True, methods=("get",), url_path="members")
    def members(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        rows = workspace.memberships.filter(portal_admin_anchor=False).select_related("user", "manager__user", "manager_agent")
        if not actor.has_permission("manage_members"):
            rows = rows.filter(state=WorkspaceMembership.State.ACTIVE)
        if actor.work_role == WorkspaceRole.Preset.DEVELOPER:
            own_teams = actor.teams.values("id")
            rows = rows.filter(Q(pk=actor.pk) | Q(teams__in=own_teams)).distinct()
        return Response(WorkspaceMembershipSerializer(rows, many=True).data)

    @action(detail=True, methods=("get", "post"), url_path="roles")
    def roles(self, request, pk=None):
        workspace = self.get_object()
        if request.method == "GET":
            return Response(WorkspaceRoleSerializer(workspace.roles.select_related("parent"), many=True).data)
        actor = active_membership_for(request, workspace)
        if not _has_workspace_permission(actor, "manage_roles"):
            raise PermissionDenied("You do not have permission to manage workspace roles.")
        serializer = WorkspaceRoleSerializer(data=request.data, context={"workspace": workspace})
        serializer.is_valid(raise_exception=True)
        role = serializer.save(workspace=workspace)
        record_audit(request, workspace, "workspace.role_created", "role", role.id, {"name": role.name})
        return Response(WorkspaceRoleSerializer(role).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("patch", "delete"), url_path=r"roles/(?P<role_id>[^/.]+)")
    def role_detail(self, request, pk=None, role_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not _has_workspace_permission(actor, "manage_roles"):
            raise PermissionDenied("You do not have permission to manage workspace roles.")
        role = workspace.roles.select_related("parent").filter(pk=role_id).first()
        if role is None:
            raise NotFound("Workspace role not found.")
        if role.preset:
            if request.method != "PATCH" or set(request.data) != {"permissions"}:
                raise PermissionDenied("Built-in role names, inheritance, and deletion are locked.")
            from .feature_policy import FEATURE_KEYS, SIDEBAR_KEYS, surface_default
            serializer = WorkspaceRoleSerializer(role, data=request.data, partial=True, context={"workspace": workspace})
            serializer.is_valid(raise_exception=True)
            values = serializer.validated_data["permissions"]
            editable = set(FEATURE_KEYS + SIDEBAR_KEYS)
            insights = {"view_delivery_insights", "manage_delivery_insights"}
            if actor.role == WorkspaceMembership.Role.OWNER and role.preset != WorkspaceRole.Preset.DEVELOPER:
                editable.update(insights)
            if values.keys() - editable:
                raise PermissionDenied("Built-in administrative privileges are locked.")
            if any(enabled and key not in insights and not surface_default(key, role.preset) for key, enabled in values.items()):
                raise PermissionDenied("This feature falls outside the built-in role's access scope.")
            if values.get("manage_delivery_insights") and not values.get("view_delivery_insights"):
                raise ValidationError({"permissions": "Enable View Performance Insights before enabling Manage."})
            saved = {key: value for key, value in role.permissions.items() if key not in editable}
            saved.update(values)
            updated = serializer.save(permissions=saved)
            record_audit(request, workspace, "workspace.role_updated", "role", updated.id, {"name": updated.name, "permissions": updated.permissions})
            return Response(WorkspaceRoleSerializer(updated).data)
        if request.method == "DELETE":
            if role.memberships.exists() or role.child_roles.exists():
                raise ValidationError("Reassign members and child roles before deleting this role.")
            record_audit(request, workspace, "workspace.role_deleted", "role", role.id, {"name": role.name})
            role.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = WorkspaceRoleSerializer(role, data=request.data, partial=True, context={"workspace": workspace})
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        record_audit(request, workspace, "workspace.role_updated", "role", updated.id, {"name": updated.name, "permissions": updated.permissions})
        return Response(WorkspaceRoleSerializer(updated).data)

    @action(detail=True, methods=("post",), url_path="members/manual")
    @transaction.atomic
    def add_member_manually(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to add workspace members.")
        serializer = ManualWorkspaceMemberSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        details = serializer.validated_data
        if details["role"] == WorkspaceMembership.Role.OWNER and not has_portal_workspace_access(request):
            raise PermissionDenied("Only a Portal Admin can add a Workspace Owner.")
        from .member_scope import enrollment_scope
        scope_fields = enrollment_scope(request, workspace, actor, details)
        if details.get("designation_id"):
            details["job_title"] = designation_label(workspace, details["designation_id"])
        if details["role"] == WorkspaceMembership.Role.ADMIN and actor.role != WorkspaceMembership.Role.OWNER:
            raise PermissionDenied("Only the workspace owner can add an admin.")

        team = None
        if details.get("team_id"):
            self._require_team_admin(workspace, request)
            team = workspace.teams.select_for_update().filter(pk=details["team_id"], is_active=True).first()
            if not team:
                raise serializers.ValidationError({"team_id": "Choose an active team in this workspace."})

        manager, access_role = configured_profile(workspace, actor, details, details["email"], details["role"])

        employee_id = details["employee_id"]
        if workspace.memberships.filter(employee_id__iexact=employee_id).exists():
            return Response({"employee_id": ["This employee ID is already used in this workspace."]}, status=status.HTTP_409_CONFLICT)

        User = get_user_model()
        email = details["email"]
        user = User.objects.filter(email__iexact=email).first()
        account_created = user is None
        if user and not user.is_active:
            return Response({"email": ["This account is inactive and cannot be added to a team."]}, status=status.HTTP_409_CONFLICT)
        if user and workspace.memberships.filter(user=user).exists():
            return Response({"email": ["This person already has a workspace membership. Use the existing member controls instead."]}, status=status.HTTP_409_CONFLICT)
        if user and details.get("temporary_password"):
            return Response({"temporary_password": ["A password can only be set while creating a new account. Existing users keep their current password."]}, status=status.HTTP_400_BAD_REQUEST)

        temporary_password = None
        if account_created:
            temporary_password = details.get("temporary_password") or generate_temporary_password()
            user = User.objects.create_user(
                email=email,
                full_name=details["full_name"],
                password=temporary_password,
                password_setup_required=True,
                password_setup_expires_at=timezone.now() + timedelta(hours=24),
            )
        membership = WorkspaceMembership.objects.create(
            workspace=workspace,
            user=user,
            role=details["role"],
            custom_role=access_role,
            **scope_fields,
            state=WorkspaceMembership.State.ACTIVE,
            manager=None,
            employee_id=employee_id,
            phone_number=details.get("phone_number", "").strip(),
            job_title=details.get("job_title", "").strip(),
            department=details.get("department", "").strip(),
            location=details.get("location", "").strip(),
            employment_type=details.get("employment_type", ""),
            start_date=details.get("start_date"),
        )
        if manager:
            membership = _set_workspace_reporting_manager(
                workspace, "human", user.id, "human", manager.user_id, changed_by=request.user,
            )

        team_member = None
        if team:
            team_member = TeamMembership.objects.create(team=team, membership=membership)
            if manager:
                team_manager = TeamMembership.objects.filter(team=team, membership=manager).first()
                if team_manager:
                    team_member.manager = team_manager
                    team_member.save(update_fields=("manager",))
            record_audit(request, workspace, "workspace.team_member_added", "team", team.id, {
                "user_id": str(user.id), "employee_id": employee_id, "reason": "manual_member_creation",
            })
        record_audit(request, workspace, "workspace.member_manually_added", "membership", membership.id, {
            "user_id": str(user.id), "email": email, "employee_id": employee_id,
            "team_id": str(team.id) if team else None, "role": membership.role,
            "access_scope": membership.access_scope or "WORKSPACE",
            "access_scope_id": str(membership.access_scope_id) if membership.access_scope_id else None,
            "custom_role_id": str(membership.custom_role_id) if membership.custom_role_id else None,
        })

        password_setup_email_sent = bool(temporary_password and send_member_setup_email(user, temporary_password))

        return Response({
            "member": WorkspaceMembershipSerializer(membership).data,
            "team_member": TeamMembershipSerializer(team_member).data if team_member else None,
            "account_created": account_created,
            "password_setup_email_sent": password_setup_email_sent,
        }, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("get", "post"), url_path="agents")
    def agents(self, request, pk=None):
        workspace = self.get_object()
        if request.method == "GET":
            agents = workspace.agents.select_related("manager_agent", "manager_member__user").all()
            return Response(WorkspaceAgentSerializer(agents, many=True, context={"workspace": workspace}).data)
        self._require_team_admin(workspace, request)
        serializer = WorkspaceAgentSerializer(data=request.data, context={"workspace": workspace})
        serializer.is_valid(raise_exception=True)
        agent = serializer.save(workspace=workspace, created_by=request.user)
        record_audit(request, workspace, "workspace.agent_created", "agent", agent.id, {"name": agent.name, "kind": agent.kind})
        return Response(WorkspaceAgentSerializer(agent, context={"workspace": workspace}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("get", "patch", "delete"), url_path=r"agents/(?P<agent_id>[^/.]+)")
    @transaction.atomic
    def agent_detail(self, request, pk=None, agent_id=None):
        workspace = self.get_object()
        agent = workspace.agents.select_for_update().filter(pk=agent_id).first()
        if not agent:
            raise NotFound("Agent not found in this workspace.")
        if request.method == "GET":
            return Response(WorkspaceAgentSerializer(agent, context={"workspace": workspace}).data)
        self._require_team_admin(workspace, request)
        if request.method == "DELETE":
            if agent.state != WorkspaceAgent.State.RETIRED:
                agent.state = WorkspaceAgent.State.RETIRED
                agent.save(update_fields=("state", "updated_at"))
                record_audit(request, workspace, "workspace.agent_retired", "agent", agent.id, {"name": agent.name})
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = WorkspaceAgentSerializer(agent, data=request.data, partial=True, context={"workspace": workspace})
        serializer.is_valid(raise_exception=True)
        updated = serializer.save()
        manager_change = "manager_agent_id" in request.data or "manager_member_id" in request.data
        if request.data.get("manager_agent_id") and request.data.get("manager_member_id"):
            raise serializers.ValidationError({"manager_agent_id": "Choose either an agent or a person as manager."})
        if manager_change:
            manager_kind = "human" if request.data.get("manager_member_id") else "agent"
            manager_id = request.data.get("manager_member_id") or request.data.get("manager_agent_id")
            updated = _set_workspace_reporting_manager(workspace, "agent", updated.id, manager_kind, manager_id, changed_by=request.user)
        record_audit(request, workspace, "workspace.agent_updated", "agent", updated.id, {
            "name": updated.name, "kind": updated.kind, "state": updated.state,
            "manager_agent_id": str(updated.manager_agent_id) if updated.manager_agent_id else None,
            "manager_member_id": str(updated.manager_member.user_id) if updated.manager_member_id else None,
        })
        updated = workspace.agents.select_related("manager_agent", "manager_member__user").get(pk=updated.pk)
        return Response(WorkspaceAgentSerializer(updated, context={"workspace": workspace}).data)

    @action(detail=True, methods=("get", "post"), url_path="task-views")
    def task_views(self, request, pk=None):
        workspace = self.get_object()
        if request.method == "GET":
            saved_views = WorkspaceSavedTaskView.objects.filter(workspace=workspace, owner=request.user)
            return Response(WorkspaceSavedTaskViewSerializer(saved_views, many=True).data)
        serializer = WorkspaceSavedTaskViewSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        saved_view = serializer.save(workspace=workspace, owner=request.user)
        record_audit(request, workspace, "workspace.task_view_created", "task_view", saved_view.id, {"name": saved_view.name})
        return Response(WorkspaceSavedTaskViewSerializer(saved_view).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("patch", "delete"), url_path=r"task-views/(?P<view_id>[^/.]+)")
    def task_view_detail(self, request, pk=None, view_id=None):
        workspace = self.get_object()
        saved_view = WorkspaceSavedTaskView.objects.filter(pk=view_id, workspace=workspace, owner=request.user).first()
        if saved_view is None:
            raise NotFound("Saved task view not found.")
        if request.method == "DELETE":
            record_audit(request, workspace, "workspace.task_view_deleted", "task_view", saved_view.id, {"name": saved_view.name})
            saved_view.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = WorkspaceSavedTaskViewSerializer(saved_view, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        saved_view = serializer.save()
        record_audit(request, workspace, "workspace.task_view_updated", "task_view", saved_view.id, {"name": saved_view.name})
        return Response(WorkspaceSavedTaskViewSerializer(saved_view).data)

    @action(detail=True, methods=("get", "post"), url_path="presence")
    def presence(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if request.method == "POST":
            observed_at = timezone.now()
            actor.last_seen_at = observed_at
            actor.save(update_fields=("last_seen_at",))
            record_presence_hour(actor, workspace=workspace, observed_at=observed_at)
            return Response({"last_seen_at": actor.last_seen_at})
        rows = workspace.memberships.filter(state=WorkspaceMembership.State.ACTIVE).select_related("user")
        return Response({
            "members": WorkspaceMembershipSerializer(rows, many=True).data,
            "online_window_seconds": 300,
            "observed_at": timezone.now(),
        })

    @action(detail=True, methods=("get",), url_path="presence/analytics")
    def presence_analytics(self, request, pk=None):
        workspace = self.get_object()
        selected_date = None
        if "date" in request.query_params:
            selected_date = parse_date(request.query_params.get("date", ""))
            if selected_date is None:
                raise ValidationError({"date": "Use an ISO date in YYYY-MM-DD format."})
        team_id = request.query_params.get("team_id")
        team = None
        if team_id:
            team = workspace.teams.filter(pk=team_id).first()
            if team is None:
                raise NotFound("Choose a team in the active workspace.")
            actor = active_membership_for(request, workspace)
            if not actor.has_permission("view_analytics") and actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(
                team=team,
                membership=actor,
                membership__state=WorkspaceMembership.State.ACTIVE,
            ).exists():
                raise PermissionDenied("Only members of this team can view its presence analytics.")
        return Response(hourly_presence_for_date(workspace, selected_date, team))

    @staticmethod
    def _require_team_admin(workspace, request):
        actor = active_membership_for(request, workspace)
        if not _has_workspace_permission(actor, "manage_teams"):
            raise PermissionDenied("You do not have permission to manage teams.")
        return actor

    @action(detail=True, methods=("get", "post"), url_path="teams")
    def teams(self, request, pk=None):
        workspace = self.get_object()
        if request.method == "GET":
            actor = active_membership_for(request, workspace)
            active_team_links = TeamMembership.objects.select_related("membership").filter(membership__state=WorkspaceMembership.State.ACTIVE)
            teams = workspace.teams.prefetch_related(Prefetch("team_memberships", queryset=active_team_links))
            context = {"request": request, "workspace": workspace}
            if actor.work_role == WorkspaceRole.Preset.DEVELOPER:
                context["visible_team_ids"] = set(actor.teams.values_list("id", flat=True))
                teams = teams.filter(pk__in=context["visible_team_ids"])
            return Response(TeamSerializer(teams, many=True, context=context).data)
        actor = self._require_team_admin(workspace, request)
        serializer = TeamSerializer(data=request.data, context={"request": request, "workspace": workspace})
        serializer.is_valid(raise_exception=True)
        # Make the team usable immediately: its creator is an active
        # workspace owner/admin and should be part of the team roster.
        with transaction.atomic():
            team = serializer.save(workspace=workspace, created_by=request.user)
            if workspace.memberships.filter(pk=actor.pk, state=WorkspaceMembership.State.ACTIVE).exists():
                TeamMembership.objects.create(team=team, membership=actor)
        record_audit(request, workspace, "workspace.team_created", "team", team.id, {"name": team.name})
        record_audit(request, workspace, "workspace.team_member_added", "team", team.id, {"user_id": str(request.user.id), "reason": "team_creator"})
        return Response(TeamSerializer(team, context={"request": request, "workspace": workspace}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("patch", "delete"), url_path=r"teams/(?P<team_id>[^/.]+)")
    @transaction.atomic
    def team_detail(self, request, pk=None, team_id=None):
        workspace = self.get_object()
        self._require_team_admin(workspace, request)
        team = workspace.teams.select_for_update().filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        if request.method == "DELETE":
            record_audit(request, workspace, "workspace.team_deleted", "team", team.id, {"name": team.name})
            team.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = TeamSerializer(team, data=request.data, partial=True, context={"request": request, "workspace": workspace})
        serializer.is_valid(raise_exception=True)
        was_active = team.is_active
        team = serializer.save()
        action = ("workspace.team_activated" if team.is_active else "workspace.team_deactivated") if was_active != team.is_active else "workspace.team_updated"
        record_audit(request, workspace, action, "team", team.id, {"name": team.name, "is_active": team.is_active})
        return Response(TeamSerializer(team, context={"request": request, "workspace": workspace}).data)

    @action(detail=True, methods=("get", "post", "delete"), url_path=r"teams/(?P<team_id>[^/.]+)/members")
    @transaction.atomic
    def team_members(self, request, pk=None, team_id=None):
        workspace = self.get_object()
        if request.method != "GET":
            self._require_team_admin(workspace, request)
        team_query = workspace.teams
        if request.method != "GET":
            team_query = team_query.select_for_update()
        team = team_query.filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        if request.method == "GET":
            rows = team.team_memberships.select_related("membership__user", "manager__membership__user", "manager_agent__agent")
            actor = active_membership_for(request, workspace)
            if actor.work_role == WorkspaceRole.Preset.DEVELOPER and not actor.teams.filter(pk=team.pk).exists():
                raise NotFound("Team not found in this workspace.")
            if not actor.has_permission("manage_teams"):
                rows = rows.filter(membership__state=WorkspaceMembership.State.ACTIVE)
            return Response(TeamMembershipSerializer(rows, many=True).data)
        user_id = request.data.get("user_id")
        if not user_id:
            return Response({"user_id": ["This field is required."]}, status=status.HTTP_400_BAD_REQUEST)
        memberships = workspace.memberships.select_related("user").filter(portal_admin_anchor=False)
        if request.method != "DELETE":
            if not team.is_active:
                raise serializers.ValidationError({"team_id": "Activate this team before adding members."})
            memberships = memberships.filter(state=WorkspaceMembership.State.ACTIVE)
        try:
            membership = memberships.get(user_id=user_id)
        except WorkspaceMembership.DoesNotExist as exc:
            raise NotFound("Choose a member of this workspace.") from exc
        if request.method == "DELETE":
            self._require_reassignment(self._open_tasks_for_member(workspace, membership.user, team=team))
            TeamMembership.objects.filter(team=team, membership=membership).delete()
            record_audit(request, workspace, "workspace.team_member_removed", "team", team.id, {"user_id": str(membership.user_id)})
            return Response(status=status.HTTP_204_NO_CONTENT)
        _, created = TeamMembership.objects.get_or_create(team=team, membership=membership)
        if created:
            record_audit(request, workspace, "workspace.team_member_added", "team", team.id, {"user_id": str(membership.user_id)})
        row = team.team_memberships.select_related("membership__user").get(membership=membership)
        return Response(TeamMembershipSerializer(row).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @action(detail=True, methods=("get", "post", "delete"), url_path=r"teams/(?P<team_id>[^/.]+)/agents")
    @transaction.atomic
    def team_agents(self, request, pk=None, team_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if request.method != "GET":
            self._require_team_admin(workspace, request)
        team_query = workspace.teams
        if request.method != "GET":
            team_query = team_query.select_for_update()
        team = team_query.filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        if request.method == "GET":
            if actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(
                team=team, membership=actor, membership__state=WorkspaceMembership.State.ACTIVE,
            ).exists():
                raise PermissionDenied("Only members of this team can view its agent roster.")
            rows = team.agent_memberships.select_related("agent", "manager__agent", "manager_member__membership__user")
            return Response(TeamAgentMembershipSerializer(rows, many=True).data)
        agent_id = request.data.get("agent_id")
        if not agent_id:
            return Response({"agent_id": ["This field is required."]}, status=status.HTTP_400_BAD_REQUEST)
        agent_id = serializers.UUIDField().run_validation(agent_id)
        agent = WorkspaceAgent.objects.select_for_update().filter(
            workspace=workspace, pk=agent_id, state=WorkspaceAgent.State.ACTIVE,
        ).first()
        if request.method == "POST":
            if not agent:
                raise NotFound("Choose an active agent from this workspace.")
            link, created = TeamAgentMembership.objects.get_or_create(team=team, agent=agent)
            if created:
                record_audit(request, workspace, "workspace.team_agent_added", "team", team.id, {"agent_id": str(agent.id)})
            return Response(TeamAgentMembershipSerializer(link).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)
        link = team.agent_memberships.filter(agent_id=agent_id).first()
        if not link:
            raise NotFound("Agent is not a member of this team.")
        # The Team row is already locked above, which serializes this check
        # with task assignment writes. Avoid locking a DISTINCT join query.
        open_agent_work = HomeTask.objects.filter(
            workspace=workspace, team=team, agent_assignments__agent_id=agent_id,
            archived_at__isnull=True, completed_at__isnull=True,
        ).exclude(status__in=(HomeTask.Status.DONE, "CLOSED")).distinct()
        if open_agent_work.exists():
            raise ValidationError({"agent_id": "Reassign or complete this agent's open tasks before removing it from the team."})
        link.delete()
        record_audit(request, workspace, "workspace.team_agent_removed", "team", team.id, {"agent_id": str(agent_id)})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("patch",), url_path=r"teams/(?P<team_id>[^/.]+)/agents/(?P<agent_membership_id>[^/.]+)")
    @transaction.atomic
    def team_agent_detail(self, request, pk=None, team_id=None, agent_membership_id=None):
        workspace = self.get_object()
        self._require_team_admin(workspace, request)
        team = workspace.teams.select_for_update().filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        # Lock only roster rows; joining the nullable manager FK into a FOR
        # UPDATE query is rejected by PostgreSQL on the outer-join side.
        links = list(team.agent_memberships.select_for_update().order_by("pk"))
        members = list(team.team_memberships.select_for_update().order_by("pk"))
        link = next((row for row in links if str(row.pk) == str(agent_membership_id)), None)
        if not link:
            raise NotFound("Team agent not found.")
        manager_agent_id = request.data.get("manager_agent_id")
        manager_member_id = request.data.get("manager_member_id")
        manager = None
        manager_member = None
        if "manager_agent_id" in request.data or "manager_member_id" in request.data:
            if manager_agent_id and manager_member_id:
                raise ValidationError({"manager_agent_id": "Choose either an agent or a person as manager."})
            if manager_agent_id:
                manager = next((row for row in links if str(row.agent_id) == str(manager_agent_id) and row.agent.state == WorkspaceAgent.State.ACTIVE), None)
                if not manager:
                    raise ValidationError({"manager_agent_id": "Choose an active agent in this team."})
                manager_key = f"agent:{manager.agent_id}"
            elif manager_member_id:
                manager_member = next((row for row in members if str(row.membership.user_id) == str(manager_member_id) and row.membership.state == WorkspaceMembership.State.ACTIVE), None)
                if not manager_member:
                    raise ValidationError({"manager_member_id": "Choose an active member of this team."})
                manager_key = f"human:{manager_member.membership.user_id}"
            else:
                manager_key = None
            if manager_key:
                graph = _team_reporting_graph(members, links)
                subject_key = f"agent:{link.agent_id}"
                cursor, seen = manager_key, set()
                while cursor and cursor not in seen:
                    if cursor == subject_key:
                        raise ValidationError({"manager_agent_id": "This team reporting line would create a cycle."})
                    seen.add(cursor)
                    cursor = graph.get(cursor)
            link.manager = manager
            link.manager_member = manager_member
            link.save(update_fields=("manager", "manager_member"))
        record_audit(request, workspace, "workspace.team_agent_manager_updated", "team_agent_membership", link.id, {
            "team_id": str(team.id), "agent_id": str(link.agent_id),
            "manager_agent_id": str(manager.agent_id) if manager else None,
            "manager_member_id": str(manager_member.membership.user_id) if manager_member else None,
        })
        link = team.agent_memberships.select_related("agent", "manager__agent", "manager_member__membership__user").get(pk=link.pk)
        return Response(TeamAgentMembershipSerializer(link).data)

    @action(detail=True, methods=("patch",), url_path=r"teams/(?P<team_id>[^/.]+)/members/(?P<team_membership_id>[^/.]+)")
    @transaction.atomic
    def team_member_detail(self, request, pk=None, team_id=None, team_membership_id=None):
        workspace = self.get_object()
        self._require_team_admin(workspace, request)
        team = workspace.teams.select_for_update().filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        # Lock the team's reporting rows in one stable order before checking and
        # changing the graph. This serializes concurrent manager edits so two
        # individually valid updates cannot combine into a reporting cycle.
        locked_members = list(team.team_memberships.select_for_update().order_by("pk"))
        locked_agents = list(team.agent_memberships.select_for_update().order_by("pk"))
        member = next((row for row in locked_members if str(row.pk) == str(team_membership_id)), None)
        if not member:
            raise NotFound("Team member not found.")
        manager = None
        manager_agent = None
        if "manager_id" in request.data or "manager_agent_id" in request.data:
            manager_user_id = request.data.get("manager_id")
            manager_agent_id = request.data.get("manager_agent_id")
            if manager_user_id and manager_agent_id:
                raise ValidationError({"manager_id": "Choose either a person or an agent as manager."})
            if manager_user_id:
                active_manager_ids = {
                    str(user_id): team_membership_id
                    for user_id, team_membership_id in team.team_memberships.filter(
                        membership__state=WorkspaceMembership.State.ACTIVE,
                    ).values_list("membership__user_id", "id")
                }
                manager_id = active_manager_ids.get(str(manager_user_id))
                manager = next((row for row in locked_members if str(row.pk) == str(manager_id)), None)
                if not manager:
                    raise ValidationError({"manager_id": "Choose an active member of this team."})
                manager_key = f"human:{manager.membership.user_id}"
            elif manager_agent_id:
                manager = None
                manager_agent = next((row for row in locked_agents if str(row.agent_id) == str(manager_agent_id) and row.agent.state == WorkspaceAgent.State.ACTIVE), None)
                if not manager_agent:
                    raise ValidationError({"manager_agent_id": "Choose an active agent in this team."})
                manager_key = f"agent:{manager_agent.agent_id}"
            else:
                manager_key = None
            if manager_key:
                graph = _team_reporting_graph(locked_members, locked_agents)
                subject_key = f"human:{member.membership.user_id}"
                cursor, seen = manager_key, set()
                while cursor and cursor not in seen:
                    if cursor == subject_key:
                        raise ValidationError({"manager_id": "This team reporting line would create a cycle."})
                    seen.add(cursor)
                    cursor = graph.get(cursor)
            member.manager = manager
            member.manager_agent = manager_agent
            member.save(update_fields=("manager", "manager_agent"))
        record_audit(request, workspace, "workspace.team_member_manager_updated", "team_membership", member.id, {
            "team_id": str(team.id),
            "user_id": str(member.membership.user_id),
            "manager_user_id": str(manager.membership.user_id) if manager else None,
            "manager_agent_id": str(manager_agent.agent_id) if manager_agent else None,
        })
        member = team.team_memberships.select_related("membership__user", "manager__membership__user", "manager_agent__agent").get(pk=member.pk)
        return Response(TeamMembershipSerializer(member).data)

    @action(detail=True, methods=("get", "post"), url_path=r"teams/(?P<team_id>[^/.]+)/standups")
    def team_standups(self, request, pk=None, team_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        try:
            team = workspace.teams.get(pk=team_id)
        except Team.DoesNotExist as exc:
            raise NotFound("Team not found in this workspace.") from exc
        is_active_team_member = TeamMembership.objects.filter(
            team=team,
            membership=actor,
            membership__state=WorkspaceMembership.State.ACTIVE,
        ).exists()
        if actor.role == WorkspaceMembership.Role.MEMBER and not is_active_team_member:
            raise PermissionDenied("Only members of this team can read or submit its standup.")
        if request.method == "POST" and not is_active_team_member:
            raise PermissionDenied("Join this team before submitting a standup.")
        if request.method == "GET":
            rows = team.standups.select_related("membership__user")
            date_value = request.query_params.get("date")
            if date_value:
                rows = rows.filter(date=date_value)
            return Response(TeamStandupSerializer(rows, many=True).data)
        serializer = TeamStandupSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        date_value = serializer.validated_data["date"]
        record, created = TeamStandup.objects.update_or_create(
            team=team,
            membership=actor,
            date=date_value,
            defaults={key: serializer.validated_data.get(key, "") for key in ("yesterday", "today", "blockers")},
        )
        record_audit(request, workspace, "workspace.team_standup_saved", "team_standup", record.id, {"team_id": str(team.id), "date": date_value.isoformat()})
        return Response(TeamStandupSerializer(record).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @action(detail=True, methods=("get", "post", "delete"), url_path=r"teams/(?P<team_id>[^/.]+)/bookmarks(?:/(?P<bookmark_id>[^/.]+))?")
    def team_bookmarks(self, request, pk=None, team_id=None, bookmark_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        team = workspace.teams.filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        is_team_admin = actor.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
        is_team_member = TeamMembership.objects.filter(team=team, membership=actor, membership__state=WorkspaceMembership.State.ACTIVE).exists()
        if not is_team_admin and not is_team_member:
            raise PermissionDenied("Only members of this team can access its bookmarks.")
        if request.method == "GET":
            visible_tasks = HomeTask.objects.filter(
                visible_task_filter(request, workspace=workspace), workspace=workspace, team=team, archived_at__isnull=True,
            )
            rows = team.bookmarks.select_related("created_by").prefetch_related(
                Prefetch("task", queryset=visible_tasks, to_attr="visible_task"),
            )
            return Response(TeamBookmarkSerializer(rows, many=True, context={"request": request, "workspace": workspace, "team": team}).data)
        if request.method == "POST":
            serializer = TeamBookmarkSerializer(data=request.data, context={"request": request, "workspace": workspace, "team": team})
            serializer.is_valid(raise_exception=True)
            bookmark = serializer.save(team=team, created_by=request.user)
            record_audit(request, workspace, "workspace.team_bookmark_created", "team_bookmark", bookmark.id, {"team_id": str(team.id), "label": bookmark.label, "task_id": str(bookmark.task_id) if bookmark.task_id else None})
            bookmark.visible_task = bookmark.task
            return Response(TeamBookmarkSerializer(bookmark, context={"request": request, "workspace": workspace, "team": team}).data, status=status.HTTP_201_CREATED)
        bookmark = team.bookmarks.filter(pk=bookmark_id).first()
        if not bookmark:
            raise NotFound("Bookmark not found in this team.")
        if not is_team_admin and bookmark.created_by_id != request.user.id:
            raise PermissionDenied("Only the bookmark creator or a workspace admin can remove it.")
        record_audit(request, workspace, "workspace.team_bookmark_deleted", "team_bookmark", bookmark.id, {"team_id": str(team.id), "label": bookmark.label})
        bookmark.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=("get",), url_path=r"teams/(?P<team_id>[^/.]+)/activity")
    def team_activity(self, request, pk=None, team_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        team = workspace.teams.filter(pk=team_id).first()
        if not team:
            raise NotFound("Team not found in this workspace.")
        if actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(team=team, membership=actor, membership__state=WorkspaceMembership.State.ACTIVE).exists():
            raise PermissionDenied("Only members of this team can view its activity.")
        task_ids = list(HomeTask.objects.filter(
            visible_task_filter(request, workspace=workspace),
            workspace=workspace,
            team=team,
            archived_at__isnull=True,
        ).values_list("id", flat=True))
        if not task_ids:
            return Response([])
        task_keys = [str(task_id) for task_id in task_ids]
        events = workspace.audit_events.select_related("actor").filter(
            Q(entity_type="task", entity_id__in=task_keys)
            | Q(action="comment.created", metadata__task_id__in=task_keys),
        ).filter(Q(action__startswith="task.") | Q(action="comment.created")).order_by("-created_at")[:50]
        result = AuditEventSerializer(events, many=True).data
        for event in result:
            event["task_id"] = event["metadata"].get("task_id") or (event["entity_id"] if event["entity_type"] == "task" else None)
        return Response(result)

    @action(detail=True, methods=("get",), url_path="timesheet")
    def timesheet(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        start_date = serializers.DateField().run_validation(request.query_params.get("start_date"))
        end_date = serializers.DateField().run_validation(request.query_params.get("end_date"))
        if end_date < start_date:
            raise serializers.ValidationError({"end_date": "End date must be on or after start date."})
        if (end_date - start_date).days > 92:
            raise serializers.ValidationError({"end_date": "Timesheet ranges cannot exceed 93 days."})

        task_scope = HomeTask.objects.filter(
            visible_task_filter(request, workspace=workspace), workspace=workspace,
        ).distinct()
        include_archived = serializers.BooleanField().run_validation(request.query_params.get("include_archived", False))
        if not include_archived:
            task_scope = task_scope.filter(archived_at__isnull=True)
        team_id = request.query_params.get("team_id")
        if team_id:
            team_id = serializers.UUIDField().run_validation(team_id)
            team = workspace.teams.filter(pk=team_id).first()
            if not team:
                raise NotFound("Team not found in this workspace.")
            if actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(team=team, membership=actor, membership__state=WorkspaceMembership.State.ACTIVE).exists():
                raise PermissionDenied("Only members of this team can view its timesheet.")
            task_scope = task_scope.filter(team_id=team_id)

        page_size = min(serializers.IntegerField(min_value=1, max_value=500).run_validation(request.query_params.get("limit", 500)), 500)
        offset = serializers.IntegerField(min_value=0).run_validation(request.query_params.get("offset", 0))
        zone = ZoneInfo(workspace.time_zone)
        start_at = datetime.combine(start_date, datetime_time.min, tzinfo=zone)
        end_at = datetime.combine(end_date + timedelta(days=1), datetime_time.min, tzinfo=zone)
        entries = HomeTaskTimeEntry.objects.filter(
            task__in=task_scope,
            user__workspace_memberships__workspace=workspace,
            started_at__gte=start_at,
            started_at__lt=end_at,
        ).select_related("task", "user").order_by("started_at", "id")
        total = entries.count()
        results = [{
            "id": str(entry.id),
            "task_id": str(entry.task_id),
            "task_title": entry.task.title,
            "task_status": entry.task.status,
            "user_id": str(entry.user_id),
            "user_name": entry.user.full_name or entry.user.email,
            "duration_minutes": entry.duration_minutes,
            "note": entry.note,
            "is_billable": entry.is_billable,
            "tags": entry.tags,
            "started_at": entry.started_at.isoformat(),
            "created_at": entry.created_at.isoformat(),
        } for entry in entries[offset:offset + page_size]]
        next_offset = offset + len(results) if offset + len(results) < total else None
        return Response({"results": results, "total": total, "next_offset": next_offset})

    @action(detail=True, methods=("get", "post"), url_path="time-off")
    def time_off(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if request.method == "GET":
            rows = workspace.time_off.select_related("membership__user", "created_by")
            if actor.role == WorkspaceMembership.Role.MEMBER:
                rows = rows.filter(membership=actor)
            return Response(WorkspaceTimeOffSerializer(rows, many=True, context={"request": request, "workspace": workspace}).data)
        serializer = WorkspaceTimeOffSerializer(data=request.data, context={"request": request, "workspace": workspace})
        serializer.is_valid(raise_exception=True)
        target = serializer.validated_data.get("membership", actor)
        if target.pk != actor.pk and actor.role == WorkspaceMembership.Role.MEMBER:
            raise PermissionDenied("Members can only add time off for themselves.")
        if target.workspace_id != workspace.id or target.state != WorkspaceMembership.State.ACTIVE:
            raise serializers.ValidationError({"membership_id": "Choose an active workspace member."})
        item = serializer.save(workspace=workspace, membership=target, created_by=request.user)
        record_audit(request, workspace, "workspace.time_off_created", "time_off", item.id, {"user_id": str(target.user_id), "start_date": item.start_date.isoformat(), "end_date": item.end_date.isoformat()})
        return Response(WorkspaceTimeOffSerializer(item, context={"request": request, "workspace": workspace}).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("patch", "delete"), url_path=r"time-off/(?P<time_off_id>[^/.]+)")
    def time_off_detail(self, request, pk=None, time_off_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        item = workspace.time_off.select_related("membership__user").filter(pk=time_off_id).first()
        if not item:
            raise NotFound("Time-off record not found.")
        if actor.role == WorkspaceMembership.Role.MEMBER and item.membership_id != actor.id:
            raise PermissionDenied("You can only manage your own time-off records.")
        if request.method == "DELETE":
            record_audit(request, workspace, "workspace.time_off_deleted", "time_off", item.id, {"user_id": str(item.membership.user_id)})
            item.delete()
            return Response(status=status.HTTP_204_NO_CONTENT)
        serializer = WorkspaceTimeOffSerializer(item, data=request.data, partial=True, context={"request": request, "workspace": workspace})
        serializer.is_valid(raise_exception=True)
        target = serializer.validated_data.get("membership", item.membership)
        if actor.role == WorkspaceMembership.Role.MEMBER and target.pk != actor.pk:
            raise PermissionDenied("Members can only manage their own time-off records.")
        updated = serializer.save()
        record_audit(request, workspace, "workspace.time_off_updated", "time_off", updated.id, {})
        return Response(WorkspaceTimeOffSerializer(updated, context={"request": request, "workspace": workspace}).data)

    @action(detail=True, methods=("get",), url_path="availability")
    def availability(self, request, pk=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        start_value = serializers.DateField().run_validation(request.query_params.get("start_date"))
        end_value = serializers.DateField().run_validation(request.query_params.get("end_date"))
        if end_value < start_value:
            raise serializers.ValidationError({"end_date": "End date must be on or after start date."})
        records = workspace.time_off.filter(
            membership__state=WorkspaceMembership.State.ACTIVE,
            start_date__lte=end_value,
            end_date__gte=start_value,
        )
        team_id = request.query_params.get("team_id")
        if team_id:
            team = workspace.teams.filter(pk=team_id).first()
            if team is None:
                raise NotFound("Choose a team in the active workspace.")
            if actor.role == WorkspaceMembership.Role.MEMBER and not TeamMembership.objects.filter(
                team=team,
                membership=actor,
                membership__state=WorkspaceMembership.State.ACTIVE,
            ).exists():
                raise PermissionDenied("Only members of this team can view its availability.")
            records = records.filter(membership__team_memberships__team=team).distinct()
        elif actor.role == WorkspaceMembership.Role.MEMBER:
            records = records.filter(membership=actor)
        records = records.values_list("membership__user_id", "start_date", "end_date")
        return Response([{
            "user_id": str(user_id),
            "start_date": start_date.isoformat(),
            "end_date": end_date.isoformat(),
        } for user_id, start_date, end_date in records])

    @action(detail=True, methods=("post", "get"), url_path="invitations")
    @transaction.atomic
    def invitations(self, request, pk=None):
        workspace = self.get_object()
        actor_membership = active_membership_for(request, workspace)
        if not actor_membership.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to manage workspace invitations.")
        if request.method == "GET":
            pending = workspace.invitations.all() if request.query_params.get("history") == "1" else workspace.invitations.filter(accepted_at__isnull=True, revoked_at__isnull=True, expires_at__gt=timezone.now())
            if team_id := request.query_params.get("team_id"):
                team_id = serializers.UUIDField().run_validation(team_id)
                pending = pending.filter(team_id=team_id)
            if request.query_params.get("history") == "1":
                pending = pending[:100]
            return Response(WorkspaceInvitationSerializer(pending, many=True).data)

        email = serializers.EmailField().run_validation(request.data.get("email", "")).strip().lower()
        role = str(request.data.get("role", WorkspaceMembership.Role.MEMBER)).upper()
        if role not in (WorkspaceMembership.Role.ADMIN, WorkspaceMembership.Role.MEMBER):
            return Response({"role": ["Invitations can grant Admin or Member only."]}, status=status.HTTP_400_BAD_REQUEST)
        if role == WorkspaceMembership.Role.ADMIN and actor_membership.role != WorkspaceMembership.Role.OWNER:
            raise PermissionDenied("Only the workspace owner can invite an admin.")
        if workspace.memberships.filter(user__email__iexact=email, state=WorkspaceMembership.State.ACTIVE).exists():
            return Response({"email": ["This user is already an active workspace member."]}, status=status.HTTP_409_CONFLICT)

        User = get_user_model()
        user = User.objects.filter(email__iexact=email).first()
        if user and not user.is_active:
            return Response({"email": ["This account is inactive and cannot accept a workspace invitation."]}, status=status.HTTP_409_CONFLICT)
        temporary_password = None
        if not user:
            display_name = email.partition("@")[0].replace(".", " ").replace("_", " ").strip().title() or "New member"
            temporary_password = generate_temporary_password()
            user = User.objects.create_user(
                email=email,
                full_name=display_name,
                password=temporary_password,
                password_setup_required=True,
                password_setup_expires_at=timezone.now() + timedelta(hours=24),
            )
        elif user.password_setup_required or not user.has_usable_password():
            temporary_password = generate_temporary_password()
            user.set_password(temporary_password)
            user.password_setup_required = True
            user.password_setup_expires_at = timezone.now() + timedelta(hours=24)
            user.save(update_fields=("password", "password_setup_required", "password_setup_expires_at", "updated_at"))

        raw_token = secrets.token_urlsafe(32)
        token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
        WorkspaceInvitation.objects.filter(workspace=workspace, email__iexact=email, accepted_at__isnull=True, revoked_at__isnull=True).update(revoked_at=timezone.now())
        invitation = WorkspaceInvitation.objects.create(
            workspace=workspace,
            email=email,
            role=role,
            token_hash=token_hash,
            invited_by=request.user,
            expires_at=timezone.now() + timedelta(days=7),
        )
        record_audit(request, workspace, "workspace.invitation_created", "invitation", invitation.id, {"email": email, "role": role})
        invitation_url = f"{settings.FRONTEND_URL}/workspace/accept-invitation?token={raw_token}"
        if temporary_password:
            email_sent = bool(send_member_setup_email(user, temporary_password, workspace_name=workspace.name, invitation_url=invitation_url))
        else:
            email_sent = bool(send_workspace_invitation_email(email, workspace.name, invitation_url))
        data = WorkspaceInvitationSerializer(invitation).data
        data["token"] = raw_token
        data["email_sent"] = email_sent
        data["account_setup_required"] = bool(temporary_password)
        return Response(data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=("post",), url_path=r"invitations/(?P<invitation_id>[^/.]+)/revoke")
    @transaction.atomic
    def revoke_invitation(self, request, pk=None, invitation_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to revoke workspace invitations.")
        try:
            invitation = workspace.invitations.select_for_update().get(pk=invitation_id)
        except WorkspaceInvitation.DoesNotExist as exc:
            raise NotFound("Workspace invitation not found.") from exc
        if invitation.onboarding and invitation.role == "ADMIN" and actor.role != "OWNER":
            raise PermissionDenied("Only the workspace owner can revoke an admin invitation.")
        if invitation.accepted_at or invitation.revoked_at:
            raise NotFound("This invitation is already closed.")
        invitation.revoked_at = timezone.now()
        invitation.save(update_fields=("revoked_at",))
        record_audit(request, workspace, "workspace.invitation_revoked", "invitation", invitation.id, {"email": invitation.email})
        return Response(WorkspaceInvitationSerializer(invitation).data)

    @action(detail=False, methods=("post",), url_path="accept-invitation")
    def accept_invitation(self, request):
        token = str(request.data.get("token", "")).strip()
        if not token:
            return Response({"token": ["This field is required."]}, status=status.HTTP_400_BAD_REQUEST)
        token_hash = hashlib.sha256(token.encode("utf-8")).hexdigest()
        with transaction.atomic():
            invitation = WorkspaceInvitation.objects.select_for_update().select_related("workspace").filter(token_hash=token_hash).first()
            if not invitation or invitation.revoked_at or invitation.accepted_at or invitation.expires_at <= timezone.now():
                raise NotFound("This invitation is invalid, expired, or already used.")
            if invitation.email.casefold() != request.user.email.casefold():
                raise PermissionDenied("Sign in with the email address this invitation was sent to.")
            if invitation.onboarding:
                check_open_invitation(invitation)
                membership = accept_membership(request, invitation, request.user)
                return Response(WorkspaceMembershipSerializer(membership).data)
            membership, _ = WorkspaceMembership.objects.get_or_create(
                workspace=invitation.workspace,
                user=request.user,
                defaults={"role": invitation.role, "state": WorkspaceMembership.State.ACTIVE, "phone_number": request.user.phone_number},
            )
            if membership.state != WorkspaceMembership.State.ACTIVE:
                membership.state = WorkspaceMembership.State.ACTIVE
                membership.role = invitation.role
                membership.save(update_fields=("state", "role"))
            invitation.accepted_at = timezone.now()
            invitation.save(update_fields=("accepted_at",))
            record_audit(request, invitation.workspace, "workspace.invitation_accepted", "membership", membership.id, {"email": request.user.email, "role": membership.role})
        return Response(WorkspaceMembershipSerializer(membership).data, status=status.HTTP_200_OK)

    @action(detail=True, methods=("patch",), url_path=r"members/(?P<membership_id>[^/.]+)/ownership")
    @transaction.atomic
    def manage_ownership(self, request, pk=None, membership_id=None):
        if not has_portal_workspace_access(request):
            raise PermissionDenied("Only a Portal Admin can change workspace ownership.")
        workspace = self.get_object()
        target_id = serializers.UUIDField().run_validation(membership_id)
        member = workspace.memberships.select_for_update(of=("self",)).select_related("user", "workspace").filter(
            pk=target_id, portal_admin_anchor=False,
        ).first()
        if not member:
            raise NotFound("Workspace member not found.")
        if member.user_id == workspace.owner_id:
            raise PermissionDenied("The primary workspace owner cannot be changed here.")
        role = serializers.ChoiceField(choices=WorkspaceMembership.Role.choices).run_validation(
            request.data.get("role", serializers.empty),
        )
        previous_role = member.role
        if role != previous_role:
            if role != WorkspaceMembership.Role.OWNER and previous_role != WorkspaceMembership.Role.OWNER:
                raise ValidationError({"role": "Use the regular member controls to change a non-owner's role."})
            if role == WorkspaceMembership.Role.OWNER and (
                member.access_scope or member.state != WorkspaceMembership.State.ACTIVE or not member.user.is_active
            ):
                raise ValidationError({"role": "Choose an active member with full workspace access."})
            member.role = role
            # This is an explicit base-role change; don't silently resurrect old overrides later.
            member.custom_role = None
            member.permission_overrides = {}
            member.save(update_fields=("role", "custom_role", "permission_overrides"))
            record_audit(request, workspace, "workspace.ownership_changed", "membership", member.id, {
                "user_id": str(member.user_id), "previous_role": previous_role, "role": role,
            })
        return Response(WorkspaceMembershipSerializer(member).data)

    @action(detail=True, methods=("patch",), url_path=r"members/(?P<membership_id>[^/.]+)")
    @transaction.atomic
    def manage_member(self, request, pk=None, membership_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if not _has_workspace_permission(actor, "manage_members"):
            raise PermissionDenied("You do not have permission to manage workspace members.")
        try:
            membership = workspace.memberships.select_for_update(of=("self",)).select_related("user").get(pk=membership_id, portal_admin_anchor=False)
        except WorkspaceMembership.DoesNotExist as exc:
            raise NotFound("Workspace member not found.") from exc
        if membership.role == WorkspaceMembership.Role.OWNER or membership.user_id == workspace.owner_id:
            raise PermissionDenied("The workspace owner membership cannot be changed here.")
        if membership.role == WorkspaceMembership.Role.ADMIN and actor.role != WorkspaceMembership.Role.OWNER:
            raise PermissionDenied("Only the workspace owner can change an admin membership.")
        if membership.access_scope and any(key in request.data for key in ("role", "custom_role_id", "permission_overrides")):
            raise ValidationError({"role": "Scoped viewer memberships cannot be promoted or assigned workspace privileges."})
        if "role" in request.data:
            role = str(request.data["role"]).upper()
            if role not in (WorkspaceMembership.Role.ADMIN, WorkspaceMembership.Role.MEMBER):
                return Response({"role": ["Role must be Admin or Member."]}, status=status.HTTP_400_BAD_REQUEST)
            if role == WorkspaceMembership.Role.ADMIN and actor.role != WorkspaceMembership.Role.OWNER:
                raise PermissionDenied("Only the workspace owner can grant admin access.")
            membership.role = role
        if "state" in request.data:
            state_value = str(request.data["state"]).upper()
            if state_value not in (WorkspaceMembership.State.ACTIVE, WorkspaceMembership.State.SUSPENDED):
                return Response({"state": ["State must be ACTIVE or SUSPENDED."]}, status=status.HTTP_400_BAD_REQUEST)
            if state_value == WorkspaceMembership.State.SUSPENDED and membership.state != WorkspaceMembership.State.SUSPENDED:
                self._require_reassignment(self._open_tasks_for_member(workspace, membership.user))
            membership.state = state_value
        update_fields = [field for field in ("role", "state") if field in request.data]
        changed_details = []
        details = WorkspaceMemberDetailsSerializer(data=request.data)
        details.is_valid(raise_exception=True)
        for field, value in details.validated_data.items():
            if field == "employee_id" and value and workspace.memberships.exclude(pk=membership.pk).filter(employee_id__iexact=value).exists():
                raise serializers.ValidationError({"employee_id": "This employee ID is already used in this workspace."})
            if getattr(membership, field) != value:
                setattr(membership, field, value)
                update_fields.append(field)
                changed_details.append(field)
        if "designation_id" in request.data:
            designation_id = serializers.UUIDField(allow_null=True).run_validation(request.data["designation_id"])
            membership.job_title = designation_label(workspace, designation_id) if designation_id else ""
            update_fields.append("job_title")
        if "custom_role_id" in request.data:
            if not _has_workspace_permission(actor, "manage_roles"):
                raise PermissionDenied("You do not have permission to assign workspace roles.")
            role_id = serializers.UUIDField().run_validation(request.data["custom_role_id"]) if request.data["custom_role_id"] else None
            custom_role = workspace.roles.filter(pk=role_id).first() if role_id else None
            if role_id and custom_role is None:
                raise serializers.ValidationError({"custom_role_id": "Choose a role from this workspace."})
            if custom_role and custom_role.preset:
                if membership.role != WorkspaceMembership.Role.MEMBER:
                    raise ValidationError({"custom_role_id": "Set the member's base role to Member before assigning an operational preset."})
                if custom_role.preset == WorkspaceRole.Preset.DEVELOPER:
                    if not settings.ENABLE_DEVELOPER_WORKSPACE_ROLE:
                        raise ValidationError({"custom_role_id": "Developer assignment is not available until team and shared-task access is ready."})
                    if membership.user.is_staff or membership.user.is_superuser or membership.user.role == membership.user.Role.ADMIN:
                        raise ValidationError({"custom_role_id": "Do not use the Developer preset to restrict an existing portal admin."})
            membership.custom_role = custom_role
            update_fields.append("custom_role")
        if "permission_overrides" in request.data:
            if membership.work_role:
                raise ValidationError({"permission_overrides": "Built-in operational roles use fixed permissions. Assign a custom role to use overrides."})
            if not _has_workspace_permission(actor, "manage_roles"):
                raise PermissionDenied("You do not have permission to assign user-specific permissions.")
            overrides = request.data["permission_overrides"]
            if not isinstance(overrides, dict) or any(key not in WORKSPACE_PERMISSION_KEYS or type(value) is not bool for key, value in overrides.items()):
                raise serializers.ValidationError({"permission_overrides": "Use supported permission keys with true or false values."})
            membership.permission_overrides = overrides
            update_fields.append("permission_overrides")
        manager_change = "manager_id" in request.data or "manager_agent_id" in request.data
        if "manager_id" in request.data and "manager_agent_id" in request.data and request.data.get("manager_id") and request.data.get("manager_agent_id"):
            raise serializers.ValidationError({"manager_id": "Choose either a person or an agent as manager."})
        membership.save(update_fields=update_fields)
        if manager_change:
            manager_kind = "agent" if request.data.get("manager_agent_id") else "human"
            manager_id = request.data.get("manager_agent_id") or request.data.get("manager_id")
            membership = _set_workspace_reporting_manager(workspace, "human", membership.user_id, manager_kind, manager_id, changed_by=request.user)
        record_audit(request, workspace, "workspace.member_updated", "membership", membership.id, {
            "email": membership.user.email, "role": membership.role, "state": membership.state,
            "changed_details": changed_details,
            "custom_role_id": str(membership.custom_role_id) if membership.custom_role_id else None,
            "manager_id": str(membership.manager.user_id) if membership.manager_id else None,
            "manager_agent_id": str(membership.manager_agent_id) if membership.manager_agent_id else None,
        })
        membership = workspace.memberships.select_related("user", "manager__user", "manager_agent").get(pk=membership.pk)
        return Response(WorkspaceMembershipSerializer(membership).data)

    @action(detail=True, methods=("get",), url_path=r"members/(?P<membership_id>[^/.]+)/reporting-history")
    def member_reporting_history(self, request, pk=None, membership_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        target = workspace.memberships.filter(pk=membership_id, portal_admin_anchor=False).first()
        if target is None:
            raise NotFound("Workspace member not found.")
        if target.user_id != request.user.id and not actor.has_permission("manage_members"):
            raise PermissionDenied("You do not have permission to view this reporting history.")
        rows = WorkspaceReportingManagerHistory.objects.filter(
            workspace=workspace, employee_membership=target,
        ).order_by("effective_from")
        return Response([{
            "id": str(row.id),
            "employee_name": row.employee_name_snapshot,
            "manager_name": row.manager_name_snapshot or None,
            "effective_from": row.effective_from,
            "effective_until": row.effective_until,
            "changed_by_id": str(row.changed_by_id) if row.changed_by_id else None,
        } for row in rows])

    @action(detail=True, methods=("get", "post"), url_path=r"members/(?P<membership_id>[^/.]+)/priorities")
    def member_priorities(self, request, pk=None, membership_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        target = workspace.memberships.filter(pk=membership_id, state=WorkspaceMembership.State.ACTIVE).first()
        if not target:
            raise NotFound("Active workspace member not found.")
        if request.method == "GET":
            visible_tasks = HomeTask.objects.filter(visible_task_filter(request), workspace=workspace, archived_at__isnull=True).distinct()
            rows = target.task_priorities.select_related("task").filter(task__in=visible_tasks)
            return Response(MemberTaskPrioritySerializer(rows, many=True).data)
        if actor.pk != target.pk and actor.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("You can only manage your own task priorities.")
        task_id = request.data.get("task_id")
        task = HomeTask.objects.filter(visible_task_filter(request), workspace=workspace, archived_at__isnull=True, assignees=target.user).distinct().filter(pk=task_id).first()
        if not task:
            raise serializers.ValidationError({"task_id": "Choose an active, visible task assigned to this member."})
        item, created = MemberTaskPriority.objects.get_or_create(
            membership=target,
            task=task,
            defaults={"position": target.task_priorities.count()},
        )
        if created:
            record_audit(request, workspace, "workspace.member_task_priority_added", "member_task_priority", item.id, {"user_id": str(target.user_id), "task_id": str(task.id)})
        return Response(MemberTaskPrioritySerializer(item).data, status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    @action(detail=True, methods=("get",), url_path=r"members/(?P<membership_id>[^/.]+)/activity")
    def member_activity(self, request, pk=None, membership_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        target = workspace.memberships.select_related("user").filter(pk=membership_id, portal_admin_anchor=False).first()
        if not target:
            raise NotFound("Workspace member not found.")
        tasks = HomeTask.objects.filter(
            workspace=workspace,
            archived_at__isnull=True,
        ).filter(Q(assignees=target.user) | Q(reviewers=target.user)).filter(visible_task_filter(request))
        team_id = request.query_params.get("team_id")
        if team_id:
            team_id = serializers.UUIDField().run_validation(team_id)
            team = workspace.teams.filter(pk=team_id).first()
            if not team:
                raise NotFound("Team not found in this workspace.")
            is_team_member = TeamMembership.objects.filter(team=team, membership__user=actor.user, membership__state=WorkspaceMembership.State.ACTIVE).exists()
            if actor.role == WorkspaceMembership.Role.MEMBER and not is_team_member:
                raise PermissionDenied("Only members of this team can view its member activity.")
            if not TeamMembership.objects.filter(team=team, membership__user=target.user, membership__state=WorkspaceMembership.State.ACTIVE).exists():
                return Response([])
            tasks = tasks.filter(team=team)
        task_ids = list(tasks.values_list("id", flat=True).distinct())
        if not task_ids:
            return Response([])
        task_keys = [str(task_id) for task_id in task_ids]
        events = workspace.audit_events.select_related("actor").filter(
            Q(entity_type="task", entity_id__in=task_keys)
            | Q(action="comment.created", metadata__task_id__in=task_keys),
        ).filter(Q(action__startswith="task.") | Q(action="comment.created"))[:100]
        result = AuditEventSerializer(events, many=True).data
        for event in result:
            event["task_id"] = event["metadata"].get("task_id") or (event["entity_id"] if event["entity_type"] == "task" else None)
        return Response(result)

    @action(detail=True, methods=("patch", "delete"), url_path=r"members/(?P<membership_id>[^/.]+)/priorities/(?P<priority_id>[^/.]+)")
    def member_priority_detail(self, request, pk=None, membership_id=None, priority_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        target = workspace.memberships.filter(pk=membership_id, state=WorkspaceMembership.State.ACTIVE).first()
        if not target:
            raise NotFound("Active workspace member not found.")
        if actor.pk != target.pk and actor.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("You can only manage your own task priorities.")
        with transaction.atomic():
            priorities = list(target.task_priorities.select_for_update().select_related("task").order_by("position", "created_at"))
            item = next((row for row in priorities if str(row.pk) == str(priority_id)), None)
            if not item:
                raise NotFound("Member task priority not found.")
            if request.method == "DELETE":
                task_id = item.task_id
                item.delete()
                for index, row in enumerate(row for row in priorities if row.pk != item.pk):
                    row.position = index
                MemberTaskPriority.objects.bulk_update([row for row in priorities if row.pk != item.pk], ("position",))
                record_audit(request, workspace, "workspace.member_task_priority_removed", "member_task_priority", priority_id, {"user_id": str(target.user_id), "task_id": str(task_id)})
                return Response(status=status.HTTP_204_NO_CONTENT)
            try:
                position = int(request.data.get("position"))
            except (TypeError, ValueError) as exc:
                raise serializers.ValidationError({"position": "Provide a valid list position."}) from exc
            priorities.remove(item)
            position = max(0, min(position, len(priorities)))
            priorities.insert(position, item)
            for index, row in enumerate(priorities):
                row.position = index
            MemberTaskPriority.objects.bulk_update(priorities, ("position",))
            record_audit(request, workspace, "workspace.member_task_priority_reordered", "member_task_priority", item.id, {"user_id": str(target.user_id), "position": position})
            item.refresh_from_db()
            return Response(MemberTaskPrioritySerializer(item).data)

    @action(detail=True, methods=("post",), url_path=r"members/(?P<membership_id>[^/.]+)/remove")
    @transaction.atomic
    def remove_member(self, request, pk=None, membership_id=None):
        workspace = self.get_object()
        actor = active_membership_for(request, workspace)
        if actor.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can remove members.")
        try:
            membership = workspace.memberships.select_for_update(of=("self",)).select_related("user").get(pk=membership_id, portal_admin_anchor=False)
        except WorkspaceMembership.DoesNotExist as exc:
            raise NotFound("Workspace member not found.") from exc
        if membership.role == WorkspaceMembership.Role.OWNER or membership.user_id == workspace.owner_id:
            raise PermissionDenied("The workspace owner membership cannot be removed here.")
        if membership.role == WorkspaceMembership.Role.ADMIN and actor.role != WorkspaceMembership.Role.OWNER:
            raise PermissionDenied("Only the workspace owner can remove an admin membership.")
        self._require_reassignment(self._open_tasks_for_member(workspace, membership.user))
        email, role, member_id = membership.user.email, membership.role, membership.id
        if membership.owned_projects.exists():
            return Response({"code": "OWNER_TRANSFER_REQUIRED", "detail": "Transfer this person's projects before removing their workspace access."}, status=status.HTTP_409_CONFLICT)
        membership.delete()
        record_audit(request, workspace, "workspace.member_removed", "membership", member_id, {"email": email, "role": role})
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=("get",), url_path="audit-events")
    def audit_events(self, request):
        workspace = active_workspace_for(request)
        membership = active_membership_for(request, workspace)
        if membership.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN):
            raise PermissionDenied("Only a workspace owner or admin can view audit events.")
        events = workspace.audit_events.select_related("actor")[:200]
        return Response(AuditEventSerializer(events, many=True).data)
