from django.db.models.signals import post_save
from django.db.models.signals import post_migrate
from django.dispatch import receiver

from apps.workspaces.models import Team

from .models import ChatRoom


@receiver(post_save, sender=Team)
def create_team_chat_room(sender, instance, created, **kwargs):
    room, _ = ChatRoom.objects.get_or_create(
        team=instance,
        defaults={"workspace_id": instance.workspace_id, "kind": ChatRoom.Kind.TEAM, "name": instance.name},
    )
    if room.name != instance.name:
        ChatRoom.objects.filter(pk=room.pk).update(name=instance.name)


@receiver(post_migrate)
def backfill_team_chat_rooms(sender, **kwargs):
    if sender.name != "apps.chat":
        return
    for team in Team.objects.all().only("id", "workspace_id", "name").iterator():
        ChatRoom.objects.get_or_create(
            team=team,
            defaults={"workspace_id": team.workspace_id, "kind": ChatRoom.Kind.TEAM, "name": team.name},
        )
