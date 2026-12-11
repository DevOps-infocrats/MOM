from datetime import timedelta
from types import SimpleNamespace

from django.db import IntegrityError, transaction
from django.db.models import Prefetch, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import serializers
from rest_framework.decorators import api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.workspaces.context import active_membership_for
from apps.workspaces.models import TeamMembership, Workspace, WorkspaceMembership

from .access import visible_task_filter
from .delivery_models import DeliveryCommitment, DeliveryWait
from .delivery_scoring import evaluate, snapshot_calendar, working_calendar
from .models import HomeTask, HomeTaskDependency
from .scheduling import add_dependency_buffer
from .serializers import TaskSerializer

VIEW = "view_delivery_insights"
MANAGE = "manage_delivery_insights"


def actor_for(request, workspace_id):
    workspace = Workspace.objects.filter(pk=workspace_id).first()
    actor = active_membership_for(request, workspace, required=False) if workspace else None
    if not actor or actor.access_scope or not actor.has_permission(VIEW):
        raise PermissionDenied("You do not have View Performance Insights access in this workspace.")
    return actor


def visible_tasks(request, workspace):
    return HomeTask.objects.filter(
        visible_task_filter(request, workspace=workspace), workspace=workspace, archived_at__isnull=True,
    ).distinct()


def can_manage(actor):
    return actor.has_permission(MANAGE)


def assert_role(task, member, role):
    if role == DeliveryCommitment.Role.ASSIGNEE:
        return task.assignees.filter(pk=member.user_id).exists()
    if role == DeliveryCommitment.Role.REVIEWER:
        return task.reviewers.filter(pk=member.user_id).exists()
    return task.accountable_membership_id == member.pk


class CommitmentInput(serializers.Serializer):
    task_id = serializers.UUIDField()
    member_id = serializers.UUIDField()
    role = serializers.ChoiceField(choices=DeliveryCommitment.Role.choices)
    label = serializers.CharField(max_length=160)
    due_at = serializers.DateTimeField()
    planned_minutes = serializers.IntegerField(min_value=1, max_value=100000)


class EventInput(serializers.Serializer):
    action = serializers.ChoiceField(choices=("start", "handoff", "wait", "approve", "reject", "review_unreported", "void"))
    predecessor_id = serializers.UUIDField(required=False)
    blocked_from = serializers.DateTimeField(required=False)
    wait_id = serializers.IntegerField(min_value=1, required=False)
    reason = serializers.CharField(max_length=400, required=False, allow_blank=False)


def release_ready(predecessor, condition, buffer_minutes, calendar):
    edge = SimpleNamespace(release_condition=condition) if condition else None
    # Missing historical timestamps must not be replaced with updated_at.
    if not edge or condition == HomeTaskDependency.ReleaseCondition.COMPLETE:
        released = predecessor.completed_at
    else:
        released = TaskSerializer._release_at(predecessor, edge)
    return add_dependency_buffer(released, buffer_minutes, calendar) if released else None


def dependencies(task):
    edges = {edge.predecessor_id: edge for edge in task.predecessor_edges.all()}
    return [
        (predecessor, edges.get(predecessor.pk)) for predecessor in task.blocked_by.all()
        if predecessor.workspace_id == task.workspace_id and (
            predecessor.pk not in edges or edges[predecessor.pk].relation_type != HomeTaskDependency.RelationType.INFORMATIONAL
        )
    ]


def dependency_terms(task, edge):
    return (
        edge.release_condition if edge else HomeTaskDependency.ReleaseCondition.COMPLETE,
        edge.buffer_override_minutes if edge and edge.buffer_override_minutes is not None else task.dependency_buffer_minutes,
    )


def display_name(member):
    return member.user.full_name or "Workspace member"


def detail(row, actor, dep_ids, now):
    task = row.task
    cal = working_calendar(row.calendar)
    waits = list(row.waits.all())
    ready = row.handed_off_at
    # A single assignee's normal task closure is also their handoff. Never infer
    # individual completion for a shared task or an accountable/reviewer role.
    assignees = list(task.assignees.all())
    if row.role == DeliveryCommitment.Role.ASSIGNEE and len(assignees) == 1 and assignees[0].pk == row.member.user_id:
        if task.completed_at and task.completed_at >= row.created_at:
            ready = min(ready, task.completed_at) if ready else task.completed_at
    current_role = {
        DeliveryCommitment.Role.ASSIGNEE: any(a.pk == row.member.user_id for a in assignees),
        DeliveryCommitment.Role.ACCOUNTABLE: task.accountable_membership_id == row.member_id,
        DeliveryCommitment.Role.REVIEWER: any(r.pk == row.member.user_id for r in task.reviewers.all()),
    }[row.role]
    # A native task cannot be finalized until its gates clear; individual
    # handoffs are useful earlier, but don't issue a score during an open review.
    dep_options = []
    suspected_delay = False
    for predecessor, edge in dependencies(task):
        condition, buffer_minutes = dependency_terms(task, edge)
        eligible = release_ready(predecessor, condition, buffer_minutes, cal)
        can_report = eligible is None or eligible > now
        needs_review = bool(
            row.role == DeliveryCommitment.Role.ASSIGNEE and ready and ready > row.original_due_at
            and (eligible is None or eligible > row.original_due_at)
            and not any(w.predecessor_id == predecessor.pk for w in waits)
        )
        suspected_delay = suspected_delay or needs_review
        if predecessor.pk in dep_ids:
            dep_options.append({"id": predecessor.pk, "title": predecessor.title, "can_report": can_report,
                                "needs_review": needs_review})
    cutoff = ready or now
    intervals = [(w.started_at, min(w.ended_at, cutoff)) for w in waits
                 if w.decision == DeliveryWait.Decision.APPROVED and w.ended_at]
    adjusted, excused, late, points = evaluate(row.original_due_at, ready, row.planned_minutes, intervals, cal)
    pending = any(w.decision == DeliveryWait.Decision.PENDING for w in waits)
    state = (
        "Excluded" if row.voided_at else "Needs review" if pending or suspected_delay or (not current_role and not row.handed_off_at)
        else "Scored" if ready else "Overdue" if now > adjusted else "In progress" if row.prep_started_at else "Open"
    )
    return {
        "id": row.pk, "task_id": task.pk, "task": task.title, "member_id": row.member_id, "member": display_name(row.member),
        "role": row.get_role_display(), "label": row.label, "original_due": row.original_due_at,
        "scoring_due": adjusted, "planned_minutes": row.planned_minutes, "excused_minutes": excused,
        "late_minutes": late if state == "Scored" else None, "handoff_at": ready, "started_at": row.prep_started_at,
        "score": points if state == "Scored" else None, "on_time": state == "Scored" and ready <= adjusted, "state": state, "void_reason": row.void_reason,
        "mine": row.member_id == actor.pk, "current_role": current_role,
        "dependencies": dep_options if not row.voided_at else [],
        "waits": [{
            "id": w.pk, "decision": w.decision, "start": w.started_at, "end": w.ended_at,
            "reason": w.decision_reason, "can_decide": bool(w.predecessor_id and w.predecessor_id in dep_ids),
        } for w in waits],
    }


@api_view(["GET", "POST"])
@permission_classes([IsAuthenticated])
def delivery_insights(request, workspace_id):
    actor = actor_for(request, workspace_id)
    workspace = actor.workspace
    tasks = visible_tasks(request, workspace)
    manage = can_manage(actor)
    members = WorkspaceMembership.objects.filter(workspace=workspace, state=WorkspaceMembership.State.ACTIVE, access_scope="").select_related("user")
    if request.method == "POST":
        if not manage:
            raise PermissionDenied("Manage Performance Insights access is required.")
        data = CommitmentInput(data=request.data)
        data.is_valid(raise_exception=True)
        validated = data.validated_data
        member = get_object_or_404(members, pk=validated["member_id"])
        task = get_object_or_404(tasks, pk=validated["task_id"])
        if task.completed_at or task.status == HomeTask.Status.DONE:
            raise ValidationError("Register commitments before the task is completed.")
        if validated["due_at"] <= timezone.now():
            raise ValidationError("Set a future deadline for the new commitment.")
        if not assert_role(task, member, validated["role"]):
            raise ValidationError("That person does not hold the selected role on this task.")
        try:
            with transaction.atomic():
                row = DeliveryCommitment.objects.create(
                    task=task, member=member, role=validated["role"], label=validated["label"],
                    original_due_at=validated["due_at"], planned_minutes=validated["planned_minutes"],
                    calendar=snapshot_calendar(workspace), created_by=request.user,
                )
        except IntegrityError as err:
            raise ValidationError("An active commitment already exists for that task, person, and role.") from err
        return Response({"id": row.pk}, status=201)

    now = timezone.now()
    since = now - timedelta(days=90)
    pool = DeliveryCommitment.objects.filter(task_id__in=tasks.values("pk"), member__workspace=workspace).filter(
        Q(handed_off_at__gte=since) | Q(task__completed_at__gte=since) |
        Q(handed_off_at__isnull=True, task__completed_at__isnull=True) | Q(created_at__gte=since)
    ).select_related("task", "member__user").prefetch_related(
        "task__assignees", "task__reviewers", "task__blocked_by", "task__predecessor_edges", "waits",
    ).order_by("-created_at")
    visible_ids = set(tasks.values_list("pk", flat=True))
    rows = [detail(row, actor, visible_ids, now) for row in pool]
    group = {}
    for row in rows:
        if row["state"] == "Excluded":
            continue
        profile = group.setdefault(row["member_id"], {
            "id": row["member_id"], "name": row["member"], "scores": [],
            "overdue": 0, "review": 0, "excused_minutes": 0, "on_time": 0,
        })
        if row["score"] is not None and row["handoff_at"] >= since:
            profile["scores"].append(row["score"])
            profile["on_time"] += int(row["on_time"])
        profile["overdue"] += int(row["state"] == "Overdue")
        profile["review"] += int(row["state"] == "Needs review")
        profile["excused_minutes"] += row["excused_minutes"]
    # Expose only workspace members linked to tasks the caller can already see.
    # Managers can additionally browse eligible members without any assigned work.
    by_user = {member.user_id: member for member in members}
    activity = []
    options = []
    browse_tasks = tasks.filter(Q(completed_at__isnull=True) | Q(completed_at__gte=since) | Q(due_at__gte=since)).order_by("title").prefetch_related("assignees", "reviewers").select_related("accountable_membership")
    for task in browse_tasks:
        assigned = [person.pk for person in task.assignees.all()]
        reviewers = [person.pk for person in task.reviewers.all()]
        accountable = task.accountable_membership.user_id if task.accountable_membership_id else None
        if manage and not task.completed_at and task.status != HomeTask.Status.DONE:
            options.append({
                "id": task.pk, "title": task.title, "due_at": task.due_at, "planned_minutes": task.planned_duration_minutes,
                "assignees": assigned, "reviewers": reviewers, "accountable": accountable,
            })
        links = {}
        for role, users in (("Assignee", assigned), ("Reviewer", reviewers), ("Accountable", [accountable])):
            for user_id in users:
                member = by_user.get(user_id)
                if member:
                    links.setdefault(member.pk, []).append(role)
        if links:
            activity.append({
                "id": task.pk, "title": task.title, "status": task.status, "due_at": task.due_at,
                "planned_minutes": task.planned_duration_minutes, "actual_start_at": task.actual_start_at,
                "completed_at": task.completed_at, "created_at": task.created_at, "people": [{"id": key, "roles": roles} for key, roles in links.items()],
            })
    visible_members = set(by_user[uid].pk for uid in by_user) if manage else {actor.pk}
    visible_members.update(person["id"] for task in activity for person in task["people"])
    for member in by_user.values():
        if member.pk in visible_members:
            group.setdefault(member.pk, {"id": member.pk, "name": display_name(member), "scores": [],
                                         "overdue": 0, "review": 0, "excused_minutes": 0, "on_time": 0})
    for profile in group.values():
        scores = profile.pop("scores")
        profile["scored"] = len(scores)
        profile["score"] = int(sum(scores) / len(scores) + 0.5) if len(scores) >= 5 else None
    team_options = {}
    if actor.has_permission("use_teams"):
        links = TeamMembership.objects.filter(team__workspace=workspace, membership__workspace=workspace,
                                                membership_id__in=group.keys(),
                                                membership__state=WorkspaceMembership.State.ACTIVE)
        if not (manage or actor.has_permission("manage_teams")):
            links = links.filter(team_id__in=TeamMembership.objects.filter(membership=actor).values("team_id"))
        for member_id, team_id, team_name in links.values_list("membership_id", "team_id", "team__name"):
            if member_id in group:
                group[member_id].setdefault("team_ids", []).append(team_id)
                team_options[team_id] = team_name
    response = Response({
        "can_manage": manage, "commitments": rows, "chart_as_of": now,
        "teams": [{"id": team_id, "name": team_options[team_id]}
                  for team_id in sorted(team_options, key=lambda key: (team_options[key].casefold(), str(key)))],
        "profiles": sorted(group.values(), key=lambda p: p["name"].casefold()),
        "tasks": options, "activity_tasks": activity,
        "members": [{"id": m.pk, "name": display_name(m), "user_id": m.user_id} for m in members] if manage else [],
    })
    response["Cache-Control"] = "private, no-store"
    return response


@api_view(["POST"])
@permission_classes([IsAuthenticated])
@transaction.atomic
def delivery_event(request, workspace_id, commitment_id):
    actor = actor_for(request, workspace_id)
    tasks = visible_tasks(request, actor.workspace)
    row = get_object_or_404(DeliveryCommitment.objects.select_for_update(of=("self",)).select_related("task", "member"), pk=commitment_id,
                            task_id__in=tasks.values("pk"), member__workspace_id=workspace_id)
    form = EventInput(data=request.data)
    form.is_valid(raise_exception=True)
    values = form.validated_data
    action, now = values["action"], timezone.now()
    reason = values.get("reason", "")
    if row.voided_at:
        raise ValidationError("This commitment is excluded.")
    if action in ("start", "handoff", "wait"):
        if row.member_id != actor.pk or not assert_role(row.task, actor, row.role):
            raise PermissionDenied("Only the current owner of the commitment can record progress.")
        if row.handed_off_at or (row.role == DeliveryCommitment.Role.ASSIGNEE and row.task.completed_at):
            raise ValidationError("This work is already handed off.")
        if action == "start":
            if not row.prep_started_at:
                row.prep_started_at = now
                row.save(update_fields=("prep_started_at",))
        elif action == "handoff":
            row.handed_off_at = now
            row.save(update_fields=("handed_off_at",))
        else:
            if not row.prep_started_at:
                raise ValidationError("Start preparation before reporting a wait.")
            predecessor = get_object_or_404(tasks, pk=values.get("predecessor_id"))
            if not row.task.blocked_by.filter(pk=predecessor.pk).exists():
                raise ValidationError("Select a linked dependency.")
            edge = row.task.predecessor_edges.filter(predecessor=predecessor).first()
            if edge and edge.relation_type == HomeTaskDependency.RelationType.INFORMATIONAL:
                raise ValidationError("Informational dependencies do not hold up delivery.")
            condition, buffer = dependency_terms(row.task, edge)
            ready_at = release_ready(predecessor, condition, buffer, working_calendar(row.calendar))
            if ready_at and ready_at <= now:
                raise ValidationError("This dependency no longer holds up the task.")
            DeliveryWait.objects.get_or_create(
                commitment=row, predecessor=predecessor, decision=DeliveryWait.Decision.PENDING,
                defaults={"started_at": now, "release_condition": condition, "buffer_minutes": buffer},
            )
    else:
        if not can_manage(actor):
            raise PermissionDenied("Manage Performance Insights access is required.")
        if not reason:
            raise ValidationError({"reason": "Provide a reason for the audit record."})
        if action == "void":
            row.voided_at, row.voided_by, row.void_reason = now, request.user, reason
            row.save(update_fields=("voided_at", "voided_by", "void_reason"))
        elif action == "review_unreported":
            predecessor = get_object_or_404(tasks, pk=values.get("predecessor_id"))
            edges = {dep.pk: edge for dep, edge in dependencies(row.task)}
            if predecessor.pk not in edges or row.waits.filter(predecessor=predecessor).exists():
                raise ValidationError("This dependency is not eligible for a new review.")
            condition, buffer = dependency_terms(row.task, edges[predecessor.pk])
            eligible = release_ready(predecessor, condition, buffer, working_calendar(row.calendar))
            start = values.get("blocked_from")
            end = min(eligible, row.handed_off_at or row.task.completed_at or now) if eligible else None
            if start and (not end or eligible > now or start < row.created_at or start >= end):
                raise ValidationError("Use the verified wait start, after registration and before release or handoff.")
            DeliveryWait.objects.create(
                commitment=row, predecessor=predecessor, started_at=start or now, ended_at=end if start else None,
                release_condition=condition, buffer_minutes=buffer,
                decision=DeliveryWait.Decision.APPROVED if start else DeliveryWait.Decision.REJECTED,
                decision_reason=reason, decided_by=request.user, decided_at=now,
            )
        else:
            wait = get_object_or_404(row.waits, pk=values.get("wait_id"))
            if wait.decision != DeliveryWait.Decision.PENDING:
                raise ValidationError("This wait has already been reviewed.")
            if action == "approve":
                predecessor = get_object_or_404(tasks, pk=wait.predecessor_id)
                release = release_ready(predecessor, wait.release_condition, wait.buffer_minutes, working_calendar(row.calendar))
                if not release or release > now or release <= wait.started_at:
                    raise ValidationError("Approve after a recorded release for this wait and any dependency buffer.")
                wait.ended_at = release
                wait.decision = DeliveryWait.Decision.APPROVED
            else:
                wait.decision = DeliveryWait.Decision.REJECTED
            wait.decision_reason, wait.decided_at, wait.decided_by = reason, now, request.user
            wait.save(update_fields=("ended_at", "decision", "decision_reason", "decided_at", "decided_by"))
    return Response({"ok": True})
