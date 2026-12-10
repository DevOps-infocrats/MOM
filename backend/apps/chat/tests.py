from datetime import timedelta
from unittest.mock import patch

from django.utils import timezone

from asgiref.sync import async_to_sync
from django.contrib.auth import get_user_model
from rest_framework.test import APITransactionTestCase

from apps.home.models import HomeComment, HomeTask
from apps.workspaces.models import Team, WorkspaceMembership

from .consumers import consume_ticket
from .models import ChatMention, ChatMessage, ChatParticipant, ChatReadState, ChatRoom


class ChatApiTests(APITransactionTestCase):
    def setUp(self):
        User = get_user_model()
        self.owner = User.objects.create_user(email="chat-owner@example.test", full_name="Chat Owner", password="Valid-Password-983!")
        self.workspace = self.owner.owned_workspaces.get()
        self.member = User.objects.create_user(email="chat-member@example.test", full_name="Chat Member", password="Valid-Password-983!")
        self.other = User.objects.create_user(email="chat-other@example.test", full_name="Other Member", password="Valid-Password-983!")
        self.member_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.member)
        self.other_link = WorkspaceMembership.objects.create(workspace=self.workspace, user=self.other)
        self.client.credentials(HTTP_X_WORKSPACE_ID=str(self.workspace.id))
        self.client.force_authenticate(self.owner)

    def test_team_room_is_created_and_shown_in_workspace_room_list(self):
        team = Team.objects.create(workspace=self.workspace, name="Platform")
        room = ChatRoom.objects.get(team=team)
        self.assertEqual(room.kind, ChatRoom.Kind.TEAM)
        response = self.client.get("/api/v1/chat/rooms/")
        self.assertEqual(response.status_code, 200)
        self.assertTrue(any(row["id"] == str(room.id) and row["kind"] == "TEAM" for row in response.data))

    def test_workspace_channel_is_public_and_duplicate_names_are_rejected(self):
        created = self.client.post("/api/v1/chat/rooms/", {"kind": "CHANNEL", "name": "Announcements"}, format="json")
        self.assertEqual(created.status_code, 201)
        self.client.force_authenticate(self.member)
        visible = self.client.get("/api/v1/chat/rooms/")
        self.assertTrue(any(row["id"] == created.data["id"] for row in visible.data))
        self.assertEqual(self.client.post("/api/v1/chat/rooms/", {"kind": "CHANNEL", "name": "announcements"}, format="json").status_code, 400)

    def test_direct_message_is_private_and_creation_is_idempotent(self):
        payload = {"kind": "DIRECT", "participant_ids": [str(self.member.id)]}
        first = self.client.post("/api/v1/chat/rooms/", payload, format="json")
        second = self.client.post("/api/v1/chat/rooms/", payload, format="json")
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.data["id"], second.data["id"])
        self.assertEqual(ChatParticipant.objects.filter(room_id=first.data["id"]).count(), 2)
        self.other_link.role = WorkspaceMembership.Role.ADMIN
        self.other_link.save(update_fields=("role",))
        self.client.force_authenticate(self.other)
        response = self.client.get(f"/api/v1/chat/rooms/{first.data['id']}/messages/")
        self.assertEqual(response.status_code, 404)

    def test_group_conversation_adds_active_members_without_exposing_it_to_admins(self):
        created = self.client.post("/api/v1/chat/rooms/", {"kind": "GROUP", "participant_ids": [str(self.member.id), str(self.other.id)]}, format="json")
        self.assertEqual(created.status_code, 201)
        outsider = get_user_model().objects.create_user(email="chat-outsider@example.test", full_name="Chat Outsider", password="Valid-Password-983!")
        WorkspaceMembership.objects.create(workspace=self.workspace, user=outsider, role=WorkspaceMembership.Role.ADMIN)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(f"/api/v1/chat/rooms/{created.data['id']}/messages/").status_code, 404)
        self.client.force_authenticate(self.owner)
        added = self.client.post(f"/api/v1/chat/rooms/{created.data['id']}/", {"participant_ids": [str(outsider.id)]}, format="json")
        self.assertEqual(added.status_code, 200)
        self.assertEqual(added.data["participant_count"], 4)
        self.client.force_authenticate(outsider)
        self.assertEqual(self.client.get(f"/api/v1/chat/rooms/{created.data['id']}/messages/").status_code, 200)

    def test_task_conversation_posts_to_existing_task_comment_history(self):
        task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Prepare release")
        task.assignees.add(self.member)
        self.client.force_authenticate(self.member)
        response = self.client.post(f"/api/v1/chat/tasks/{task.id}/messages/", {"body": "Release checklist is ready"}, format="json")
        self.assertEqual(response.status_code, 201)
        self.assertEqual(task.comments.count(), 1)
        history = self.client.get(f"/api/v1/chat/tasks/{task.id}/messages/")
        self.assertEqual(history.status_code, 200)
        self.assertEqual(history.data["results"][0]["body"], "Release checklist is ready")

    def test_room_mention_candidates_are_limited_to_people_with_room_access(self):
        room = ChatRoom.objects.create(workspace=self.workspace, kind=ChatRoom.Kind.DIRECT, created_by=self.owner)
        ChatParticipant.objects.create(room=room, user=self.owner, added_by=self.owner)
        ChatParticipant.objects.create(room=room, user=self.member, added_by=self.owner)

        response = self.client.get(f"/api/v1/chat/rooms/{room.id}/mention-candidates/")

        self.assertEqual(response.status_code, 200)
        self.assertEqual({item["user_id"] for item in response.data["results"]}, {str(self.owner.id), str(self.member.id)})
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.get(f"/api/v1/chat/rooms/{room.id}/mention-candidates/").status_code, 404)

    def test_task_mentions_are_authorized_saved_and_notify_the_mentioned_member(self):
        task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Prepare release")
        task.assignees.add(self.member)
        candidates = self.client.get(f"/api/v1/chat/tasks/{task.id}/mention-candidates/")
        self.assertEqual(candidates.status_code, 200)
        self.assertIn(str(self.member.id), {item["user_id"] for item in candidates.data["results"]})

        self.client.force_authenticate(self.member)
        response = self.client.post(
            f"/api/v1/chat/tasks/{task.id}/messages/",
            {"body": "@Chat Owner please review", "mentioned_user_ids": [str(self.owner.id)]},
            format="json",
        )

        self.assertEqual(response.status_code, 201, response.data)
        self.assertEqual(response.data["mentioned_user_ids"], [str(self.owner.id)])
        self.assertTrue(ChatMention.objects.filter(task_comment_id=response.data["id"], user=self.owner).exists())
        self.assertTrue(self.owner.home_inbox.filter(title="Chat Member mentioned you").exists())

    def test_task_comment_permission_is_independent_of_task_edit_permission(self):
        task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Visible to workspace")
        task.assignees.add(self.member)
        self.member_link.permission_overrides = {"manage_tasks": False, "comment_tasks": True}
        self.member_link.save(update_fields=("permission_overrides",))
        self.client.force_authenticate(self.member)
        response = self.client.post(f"/api/v1/chat/tasks/{task.id}/messages/", {"body": "I can discuss this task"}, format="json")
        self.assertEqual(response.status_code, 201)
        comment_id = response.data["id"]
        self.member_link.permission_overrides = {"comment_tasks": False}
        self.member_link.save(update_fields=("permission_overrides",))
        denied = self.client.post(f"/api/v1/chat/tasks/{task.id}/messages/", {"body": "Now denied"}, format="json")
        self.assertEqual(denied.status_code, 403)
        self.assertEqual(self.client.patch(f"/api/v1/chat/tasks/messages/{comment_id}/", {"body": "Edit denied"}, format="json").status_code, 403)
        self.assertEqual(self.client.post(f"/api/v1/chat/tasks/messages/{comment_id}/reaction/", {"emoji": "👍"}, format="json").status_code, 403)
        self.assertEqual(self.client.delete(f"/api/v1/chat/tasks/messages/{comment_id}/").status_code, 403)

    def test_member_can_edit_and_delete_own_channel_message_but_not_another_members(self):
        channel = ChatRoom.objects.create(workspace=self.workspace, kind=ChatRoom.Kind.CHANNEL, name="General", created_by=self.owner)
        self.client.force_authenticate(self.member)
        posted = self.client.post(f"/api/v1/chat/rooms/{channel.id}/messages/", {"body": "Initial update"}, format="json")
        self.assertEqual(posted.status_code, 201)
        message_id = posted.data["id"]
        self.assertEqual(self.client.patch(f"/api/v1/chat/messages/{message_id}/", {"body": "Edited update"}, format="json").status_code, 200)
        self.client.force_authenticate(self.other)
        self.assertEqual(self.client.patch(f"/api/v1/chat/messages/{message_id}/", {"body": "Not allowed"}, format="json").status_code, 403)
        self.assertEqual(self.client.delete(f"/api/v1/chat/messages/{message_id}/").status_code, 403)
        self.client.force_authenticate(self.member)
        self.assertEqual(self.client.delete(f"/api/v1/chat/messages/{message_id}/").status_code, 204)
        message = ChatMessage.objects.get(pk=message_id)
        self.assertIsNotNone(message.deleted_at)
        self.assertEqual(message.body, "")

    def test_chat_message_windows_are_measured_from_send_time(self):
        room = ChatRoom.objects.create(workspace=self.workspace, kind=ChatRoom.Kind.CHANNEL, name="Windows", created_by=self.owner)
        task = HomeTask.objects.create(owner=self.owner, workspace=self.workspace, title="Windows")
        for resource, post_url, route, model in [
            ("room", f"/api/v1/chat/rooms/{room.id}/messages/", "/api/v1/chat/messages/", ChatMessage),
            ("task", f"/api/v1/chat/tasks/{task.id}/messages/", "/api/v1/chat/tasks/messages/", HomeComment),
            ("legacy", f"/api/v1/chat/tasks/{task.id}/messages/", "/api/v1/home/comments/", HomeComment),
        ]:
            with self.subTest(resource=resource):
                posted = self.client.post(post_url, {"body": "Original"}, format="json")
                self.assertEqual(posted.status_code, 201)
                message = model.objects.get(pk=posted.data["id"])
                url = f"{route}{message.id}/"
                with patch("apps.chat.access.timezone.now", return_value=message.created_at + timedelta(seconds=30)):
                    self.assertEqual(self.client.delete(url).status_code, 403)
                with patch("apps.chat.access.timezone.now", return_value=message.created_at + timedelta(minutes=60)):
                    self.assertEqual(self.client.patch(url, {"body": "Allowed"}, format="json").status_code, 200)
                with patch("apps.chat.access.timezone.now", return_value=message.created_at + timedelta(minutes=60, microseconds=1)):
                    self.assertEqual(self.client.patch(url, {"body": "Expired"}, format="json").status_code, 403)
                message.refresh_from_db()
                self.assertEqual(message.body, "Allowed")
                with patch("apps.chat.access.timezone.now", return_value=message.created_at + timedelta(seconds=29)):
                    self.assertEqual(self.client.delete(url).status_code, 204)

    def test_read_state_and_reaction_are_persisted(self):
        channel = ChatRoom.objects.create(workspace=self.workspace, kind=ChatRoom.Kind.CHANNEL, name="Updates", created_by=self.owner)
        self.client.force_authenticate(self.member)
        post = self.client.post(f"/api/v1/chat/rooms/{channel.id}/messages/", {"body": "Deploy completed"}, format="json")
        message_id = post.data["id"]
        reacted = self.client.post(f"/api/v1/chat/messages/{message_id}/reaction/", {"emoji": "🎉"}, format="json")
        self.assertEqual(reacted.status_code, 200)
        self.assertTrue(reacted.data["reactions"][0]["mine"])
        marked = self.client.post(f"/api/v1/chat/rooms/{channel.id}/read/", {}, format="json")
        self.assertEqual(marked.status_code, 200)
        self.assertTrue(ChatReadState.objects.filter(user=self.member, room=channel).exists())

    def test_socket_ticket_is_stored_hashed_and_can_only_be_consumed_once(self):
        response = self.client.post("/api/v1/chat/socket-ticket/", {}, format="json")
        self.assertEqual(response.status_code, 200)
        raw_ticket = response.data["ticket"]
        identity = async_to_sync(consume_ticket)(raw_ticket)
        self.assertEqual(identity["user_id"], self.owner.id)
        self.assertIsNone(async_to_sync(consume_ticket)(raw_ticket))
