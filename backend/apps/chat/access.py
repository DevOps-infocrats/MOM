from datetime import timedelta
from types import SimpleNamespace

from django.utils import timezone

from rest_framework.exceptions import NotFound, PermissionDenied

from apps.home.access import visible_task_filter
from apps.home.models import HomeTask
from apps.workspaces.models import TeamMembership, WorkspaceMembership, WorkspaceRole
from apps.workspaces.portal_access import is_portal_admin_user, workspace_actor_for_user

from .models import ChatParticipant, ChatRoom


def membership_for(user, workspace):
    return WorkspaceMembership.objects.filter(user=user, workspace=workspace, state=WorkspaceMembership.State.ACTIVE).select_related("custom_role").first()


def can_manage_chat(user, workspace):
    if is_portal_admin_user(user):
        return True
    membership = membership_for(user, workspace)
    return bool(membership and (membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or membership.has_permission("manage_chat")))


def can_access_room(user, room):
    if is_portal_admin_user(user):
        if room.kind in (ChatRoom.Kind.DIRECT, ChatRoom.Kind.GROUP):
            return ChatParticipant.objects.filter(room=room, user=user).exists()
        return True
    membership = membership_for(user, room.workspace)
    if not membership or membership.work_role == WorkspaceRole.Preset.DEVELOPER:
        return False
    if room.kind == ChatRoom.Kind.CHANNEL:
        return True
    if room.kind in (ChatRoom.Kind.DIRECT, ChatRoom.Kind.GROUP):
        return ChatParticipant.objects.filter(room=room, user=user).exists()
    if membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN) or membership.has_permission("manage_chat"):
        return True
    if room.kind == ChatRoom.Kind.TEAM and room.team_id:
        rows = list(TeamMembership.objects.filter(team=room.team, membership__state=WorkspaceMembership.State.ACTIVE).select_related("membership__manager", "manager__membership__manager"))
        by_id = {row.id: row for row in rows}
        for row in rows:
            if row.membership.user_id == user.id:
                return True
            cursor = row
            seen = set()
            while cursor and cursor.manager_id and cursor.id not in seen:
                seen.add(cursor.id)
                manager = by_id.get(cursor.manager_id)
                if manager and manager.membership.user_id == user.id:
                    return True
                cursor = manager
            member = row.membership
            seen_members = set()
            while member and member.manager_id and member.pk not in seen_members:
                seen_members.add(member.pk)
                member = WorkspaceMembership.objects.filter(pk=member.manager_id, workspace=room.workspace, state=WorkspaceMembership.State.ACTIVE).select_related("manager").first()
                if member and member.user_id == user.id:
                    return True
        return False
    return False


def require_room_access(user, room):
    if not can_access_room(user, room):
        raise NotFound("Conversation not found.")


def task_visible(user, task):
    if task.workspace_id is None:
        return False
    membership = membership_for(user, task.workspace)
    if not is_portal_admin_user(user) and (not membership or membership.work_role == WorkspaceRole.Preset.DEVELOPER):
        return False
    request = SimpleNamespace(user=user, headers={"X-Workspace-ID": str(task.workspace_id)})
    return HomeTask.objects.filter(visible_task_filter(request, task.workspace), pk=task.pk, archived_at__isnull=True).exists()


def require_task_access(user, task):
    if not task_visible(user, task):
        raise NotFound("Task conversation not found.")


def require_task_comment(user, task):
    require_task_access(user, task)
    membership = workspace_actor_for_user(task.workspace, user, portal=True)
    from apps.project_planning.policy import canonical_project, role_for
    project = canonical_project(task)
    if project and role_for(project, membership) == "VIEWER":
        raise PermissionDenied("Project viewers cannot post in task conversations.")
    if not membership or not membership.has_permission("comment_tasks"):
        raise PermissionDenied("Your workspace role cannot post in task conversations.")


def require_message_edit_window(created_at):
    if timezone.now() > created_at + timedelta(minutes=60):
        raise PermissionDenied("The 60-minute edit window has ended.")


def require_message_delete_window(created_at):
    if timezone.now() >= created_at + timedelta(seconds=30):
        raise PermissionDenied("The 30-second delete window has ended.")


def require_message_owner(user, author, workspace):
    membership = membership_for(user, workspace)
    moderator = membership and (membership.role in (WorkspaceMembership.Role.OWNER, WorkspaceMembership.Role.ADMIN)
                                or membership.has_permission("manage_chat"))
    if user.id != author.id and not moderator:
        raise PermissionDenied("You can only edit or delete your own messages.")
