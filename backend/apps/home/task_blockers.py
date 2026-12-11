from datetime import datetime
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from django.db import transaction
from django.db.models import Exists, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.workspaces.audit import record_audit
from apps.workspaces.context import active_membership_for, active_workspace_for
from apps.workspaces.models import WorkspaceMembership
from .access import require_task_edit, visible_task_filter
from .models import HomeInboxItem, HomeTask, HomeTaskBlocker, HomeTaskBlockerEntry, WorkspaceBlockerRecipient
from .schedule_history import record_downstream_schedule_revisions, record_schedule_revision
from .scheduling import add_schedule_buffer_days
from .statuses import task_status_options


class BlockerInput(serializers.Serializer):
    description = serializers.CharField(max_length=3000)
    recipient_id = serializers.UUIDField()


class BlockerAction(serializers.Serializer):
    operation = serializers.ChoiceField(choices=("reply", "resolve", "preview", "apply", "request", "approve", "decline"))
    body = serializers.CharField(max_length=3000, required=False, allow_blank=True)
    days = serializers.IntegerField(min_value=1, max_value=90, required=False)
    expected_request_id = serializers.IntegerField(required=False)
    base_date = serializers.DateField(required=False)
    expected_due_at = serializers.DateTimeField(required=False, allow_null=True)
    expected_proposed_due_at = serializers.DateTimeField(required=False)


def _name(user):
    return (user.full_name or user.email) if user else "Former member"


def _member_request(member):
    return SimpleNamespace(user=member.user)


def _workspace_members(workspace_id):
    return WorkspaceMembership.objects.filter(
        workspace_id=workspace_id, state=WorkspaceMembership.State.ACTIVE, access_scope="",
        user__is_active=True,
    ).select_related("user", "custom_role__parent")


def _members(task):
    return _workspace_members(task.workspace_id)


def _recipient_shortlist(workspace_id):
    return WorkspaceBlockerRecipient.objects.filter(membership__workspace_id=workspace_id)


def _report_targets(task, actor):
    return _members(task).exclude(user_id=actor.pk).alias(
        shortlist_configured=Exists(_recipient_shortlist(task.workspace_id))
    ).filter(Q(shortlist_configured=False) | Q(blocker_recipient__isnull=False))


class RecipientSelection(serializers.Serializer):
    member_id = serializers.UUIDField()


def _directory_member(member, available):
    return {"id": member.pk, "name": member.directory_name or _name(member.user), "available": available}


@api_view(("GET", "POST", "DELETE"))
@transaction.atomic
def blocker_recipients(request):
    workspace = active_workspace_for(request)
    member = active_membership_for(request, workspace)
    if (member.access_scope or member.role not in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
            or not member.has_permission("manage_members")):
        raise PermissionDenied("Only workspace owners and administrators who can manage members can configure blocker recipients.")

    shortlist = _recipient_shortlist(workspace.pk)
    if request.method == "GET":
        eligible = {
            candidate.pk: candidate
            for candidate in _workspace_members(workspace.pk).order_by("user__full_name", "user__email", "pk")
            if candidate.has_permission("use_inbox")
        }
        saved = shortlist.select_related("membership__user").order_by("membership__user__full_name", "membership_id")
        recipients = [_directory_member(row.membership, row.membership_id in eligible) for row in saved]
        saved_ids = {row["id"] for row in recipients}
        return Response({"recipients": recipients, "candidates": [
            _directory_member(candidate, True) for pk, candidate in eligible.items() if pk not in saved_ids
        ]})

    selection = RecipientSelection(data=request.data if request.method == "POST" else request.query_params)
    selection.is_valid(raise_exception=True)
    member_id = selection.validated_data["member_id"]
    if request.method == "DELETE":
        deleted, _ = shortlist.filter(membership_id=member_id).delete()
        if deleted:
            record_audit(request, workspace, "workspace.blocker_recipient_removed", "workspace_membership", member_id)
        return Response(status=204)

    candidate = _workspace_members(workspace.pk).filter(pk=member_id).first()
    if not candidate or not candidate.has_permission("use_inbox"):
        raise ValidationError({"member_id": "Choose an active workspace member who can use Inbox."})
    _, created = WorkspaceBlockerRecipient.objects.get_or_create(membership=candidate)
    if created:
        record_audit(request, workspace, "workspace.blocker_recipient_added", "workspace_membership", member_id)
    return Response(_directory_member(candidate, True), status=201 if created else 200)


def _visible(task, member):
    guard = visible_task_filter(_member_request(member), task.workspace)
    return HomeTask.objects.filter(guard, pk=task.pk, archived_at__isnull=True).exists()


def _eligible(task, member):
    return member.has_permission("use_inbox") and _visible(task, member)


def _scheduler(request, task, member):
    if member.access_scope or not member.has_permission("edit_tasks"):
        return False
    from apps.project_planning.policy import canonical_project, role_for
    project = canonical_project(task)
    if project:
        return role_for(project, member) in ("ADMIN", "MANAGER")
    accountable = task.accountable_membership_id == member.pk
    if not (member.has_permission("manage_tasks") or task.owner_id == member.user_id or accountable):
        return False
    try:
        require_task_edit(request, task)
    except PermissionDenied:
        return False
    return True


def _approver(task, excluding):
    from django.db.models import Case, Value, When
    ranked = _members(task).exclude(user_id=excluding).order_by(
        Case(When(pk=task.accountable_membership_id, then=Value(0)),
             When(user_id=task.owner_id, then=Value(1)), default=Value(2)),
        "joined_at", "pk",
    )
    for member in ranked:
        if _eligible(task, member) and _scheduler(_member_request(member), task, member):
            return member.user_id
    return None


def _notify(task, blocker, actor, user_ids, title, summary):
    for member in _members(task).filter(user_id__in={u for u in user_ids if u and u != actor.pk}):
        if _eligible(task, member):
            HomeInboxItem.objects.update_or_create(
                user_id=member.user_id, blocker=blocker,
                defaults={"workspace_id":task.workspace_id, "task":task, "kind":HomeInboxItem.Kind.TASK_BLOCKER,
                          "title":title, "summary":summary[:1000], "state":HomeInboxItem.State.PRIMARY,
                          "is_read":False, "snoozed_until":None, "created_at":timezone.now()},
            )


def _payload(task, blocker, actor, can_schedule):
    can_act = not blocker.resolved_at and (can_schedule or actor.pk in (blocker.reporter_id, blocker.recipient_id))
    return {
        "id":blocker.pk, "description":blocker.description, "reporter":_name(blocker.reporter),
        "recipient":_name(blocker.recipient), "created_at":blocker.created_at, "resolved_at":blocker.resolved_at,
        "can_act":can_act, "can_apply":bool(can_act and can_schedule),
        "pending": ({"days":blocker.pending_days, "reason":blocker.pending_reason,
                     "requester":_name(blocker.pending_by)} if blocker.pending_days else None),
        "entries":[{"id":entry.pk,"kind":entry.kind,"body":entry.body,"author":_name(entry.actor),
                    "days":entry.days,"previous_due_at":entry.previous_due_at,"due_at":entry.due_at,
                    "created_at":entry.created_at} for entry in blocker.entries.all()],
    }


def _entry(blocker, actor, kind, **fields):
    return HomeTaskBlockerEntry.objects.create(blocker=blocker, actor=actor, kind=kind, **fields)


def _schedule_preview(task, days, baseline):
    if task.completed_at or any(item["code"] == task.status and item["category"] in ("DONE", "CLOSED")
                                for item in task_status_options(task.work_list, task.workspace)):
        raise ValidationError({"detail":"A completed task's due date cannot be extended."})
    if not baseline:
        raise ValidationError({"base_date":"Choose a starting target date before previewing buffer days."})
    if task.schedule_buffer_days + days > 365:
        raise ValidationError({"days":"The total schedule buffer cannot exceed 365 business days."})
    if not task.workspace.work_days:
        raise ValidationError({"detail":"Configure business days in Workspace Settings first."})
    try:
        return add_schedule_buffer_days(baseline, days, task.workspace)
    except (ValueError, OverflowError) as exc:
        raise ValidationError({"base_date":"Choose a date within the supported scheduling range."}) from exc


class TaskBlockersMixin:
    def _locked_blocker_task(self):
        return get_object_or_404(
            HomeTask.objects.select_for_update(of=("self",)).select_related("workspace", "work_list__space"),
            pk__in=self.get_queryset().values("pk"), pk=self.kwargs["pk"], archived_at__isnull=True,
        )

    @action(detail=True, methods=("get", "post"), url_path="blockers")
    @transaction.atomic
    def blockers(self, request, pk=None):
        task = self.get_object() if request.method == "GET" else self._locked_blocker_task()
        member = active_membership_for(request, task.workspace)
        if member.access_scope:
            raise PermissionDenied("Scoped viewers cannot access task blockers.")
        can_schedule = _scheduler(request, task, member)
        if request.method == "GET":
            rows = task.blockers.select_related("reporter", "recipient", "pending_by").prefetch_related("entries__actor")
            if request.query_params.get("people") == "1":
                people = [{"id":m.user_id,"name":_name(m.user)} for m in _report_targets(task, request.user)
                          .order_by("user__full_name", "user_id") if _eligible(task, m)]
                return Response(people)
            focus = serializers.UUIDField(required=False).run_validation(request.query_params["blocker"]) if request.query_params.get("blocker") else None
            listed = list(rows[:100])
            if focus and all(row.pk != focus for row in listed):
                row = rows.filter(pk=focus).first()
                if row:
                    listed.insert(0, row)
            return Response({"results":[_payload(task,row,request.user,can_schedule) for row in listed],
                             "open_count":task.blockers.filter(resolved_at__isnull=True).count(),
                             "due_at":task.due_at,"time_zone":task.workspace.time_zone})
        data = BlockerInput(data=request.data)
        data.is_valid(raise_exception=True)
        values = data.validated_data
        target = _report_targets(task, request.user).filter(user_id=values["recipient_id"]).first()
        if not target or not _eligible(task, target):
            raise ValidationError({"recipient_id":"Choose an eligible blocker recipient who can already open this task and use Inbox."})
        item = task.blockers.filter(reporter=request.user, recipient=target.user, description=values["description"],
                                    resolved_at__isnull=True).first()
        if item:
            return Response(_payload(task,item,request.user,can_schedule))
        item = task.blockers.create(reporter=request.user, recipient=target.user, description=values["description"])
        _notify(task,item,request.user,[target.user_id],"You were tagged on a blocker",
                f"{task.title} — {_name(request.user)}: {item.description}")
        record_audit(request,task.workspace,"task.blocker_reported","task",task.pk,{"blocker_id":str(item.pk)})
        return Response(_payload(task,item,request.user,can_schedule),status=201)

    @action(detail=True, methods=("post",), url_path=r"blockers/(?P<blocker_id>[0-9a-fA-F-]{36})")
    @transaction.atomic
    def blocker_action(self, request, pk=None, blocker_id=None):
        task = self._locked_blocker_task()
        member = active_membership_for(request, task.workspace)
        if member.access_scope:
            raise PermissionDenied("Scoped viewers cannot change blockers.")
        can_schedule = _scheduler(request, task, member)
        blocker_pk = serializers.UUIDField().run_validation(blocker_id)
        blocker = get_object_or_404(task.blockers, pk=blocker_pk)
        if not can_schedule and request.user.pk not in (blocker.reporter_id, blocker.recipient_id):
            raise PermissionDenied("Only the reporter, tagged person, or a task scheduler can act on this blocker.")
        if blocker.resolved_at:
            raise ValidationError({"detail":"This blocker is already resolved."})
        form = BlockerAction(data=request.data)
        form.is_valid(raise_exception=True)
        fields = form.validated_data
        op, body = fields["operation"], fields.get("body", "")
        recipients = [blocker.reporter_id,blocker.recipient_id]
        summary = f"{task.title} — {_name(request.user)}"
        if op == "reply":
            if not body:
                raise ValidationError({"body":"Write a reply."})
            _entry(blocker,request.user,"REPLY",body=body)
            _notify(task,blocker,request.user,recipients,"New blocker reply",f"{summary}: {body}")
        elif op == "resolve":
            if blocker.pending_days:
                raise ValidationError({"detail":"Decide the pending buffer request before resolving this blocker."})
            blocker.resolved_at = timezone.now()
            blocker.save(update_fields=("resolved_at",))
            _entry(blocker,request.user,"RESOLVED",body=body)
            _notify(task,blocker,request.user,recipients,"Blocker resolved",summary)
            record_audit(request,task.workspace,"task.blocker_resolved","task",task.pk,{"blocker_id":str(blocker.pk)})
        elif op == "decline":
            if not can_schedule:
                raise PermissionDenied("You do not have permission to decide this buffer request.")
            if not blocker.pending_days:
                raise ValidationError({"detail":"There is no pending buffer request."})
            recipients.append(blocker.pending_by_id)
            _entry(blocker,request.user,"DECLINED",body=body,days=blocker.pending_days)
            blocker.pending_days,blocker.pending_reason,blocker.pending_by = None,"",None
            blocker.save(update_fields=("pending_days","pending_reason","pending_by"))
            _notify(task,blocker,request.user,recipients,"Buffer request declined",summary)
        else:
            if op in ("apply","approve") and not can_schedule:
                raise PermissionDenied("You do not have permission to change this due date.")
            approving = op == "approve" or (op == "preview" and bool(blocker.pending_days))
            days = blocker.pending_days if approving else fields.get("days")
            if not days:
                raise ValidationError({"days":"Choose the number of business days."})
            pending_entry = blocker.entries.filter(kind="REQUESTED").order_by("-pk").first() if approving else None
            request_id = pending_entry.pk if pending_entry else None
            base_date = fields.get("base_date") if not approving and not task.due_at else None
            initial_baseline = None
            if task.due_at is None:
                if pending_entry:
                    initial_baseline = pending_entry.previous_due_at
                elif base_date:
                    initial_baseline = datetime.combine(base_date, task.workspace.workday_end,
                                                        tzinfo=ZoneInfo(task.workspace.time_zone))
            target = _schedule_preview(task, days, task.due_at or initial_baseline)
            if op == "preview":
                return Response({"due_at":task.due_at,"proposed_due_at":target,"days":days,
                                 "base_date":base_date,"base_due_at":initial_baseline,
                                 "time_zone":task.workspace.time_zone,"request_id":request_id})
            if op == "approve" and fields.get("expected_request_id") != request_id:
                return Response({"detail":"The request changed. Review the buffer again."},status=409)
            if fields.get("expected_due_at") != task.due_at or fields.get("expected_proposed_due_at") != target:
                return Response({"detail":"The due date or workspace calendar changed. Preview the buffer again."},status=409)
            if op == "approve" and not blocker.pending_days:
                raise ValidationError({"detail":"There is no pending buffer request."})
            if op in ("apply","request") and blocker.pending_days:
                raise ValidationError({"detail":"A buffer request is already pending."})
            if op == "request":
                if can_schedule:
                    raise ValidationError({"detail":"Apply the buffer directly after reviewing the new date."})
                approver_id = _approver(task,request.user.pk)
                if not approver_id:
                    raise ValidationError({"detail":"No eligible task scheduler is available to approve this request."})
                blocker.pending_days,blocker.pending_reason,blocker.pending_by = days,body,request.user
                blocker.save(update_fields=("pending_days","pending_reason","pending_by"))
                _entry(blocker,request.user,"REQUESTED",body=body,days=days,previous_due_at=initial_baseline)
                _notify(task,blocker,request.user,[approver_id],"Buffer days requested",f"{summary}: {days} business day(s)")
            else:
                if op == "approve":
                    recipients.append(blocker.pending_by_id)
                    body = blocker.pending_reason
                    blocker.pending_days,blocker.pending_reason,blocker.pending_by = None,"",None
                    blocker.save(update_fields=("pending_days","pending_reason","pending_by"))
                before = task.due_at
                record_schedule_revision(task.pk,request.user,"PRE_BLOCKER_BUFFER")
                task.due_at = target
                task.schedule_buffer_days += days
                task.save(update_fields=("due_at","schedule_buffer_days","updated_at"))
                _entry(blocker,request.user,"APPLIED",body=body,days=days,previous_due_at=before,due_at=target)
                record_audit(request,task.workspace,"task.blocker_buffer_added","task",task.pk,
                             {"blocker_id":str(blocker.pk),"days":days,
                              "previous_due_at":before.isoformat() if before else None,
                              "base_due_at":initial_baseline.isoformat() if initial_baseline else None,"due_at":target.isoformat()})
                record_schedule_revision(task.pk,request.user,"BLOCKER_BUFFER",body)
                record_downstream_schedule_revisions(task,request.user,"Recalculated after a blocker extended a predecessor's due date.")
                _notify(task,blocker,request.user,recipients,"Buffer days added",
                        f"{summary}: {'due date set with' if before is None else 'due date extended by'} {days} business day(s)")
        return Response({"blocker":_payload(task,blocker,request.user,can_schedule),
                         "due_at":task.due_at,"schedule_buffer_days":task.schedule_buffer_days,"schedule_changed":op in ("apply","approve")})
