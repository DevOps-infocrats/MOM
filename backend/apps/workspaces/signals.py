from django.contrib.auth import get_user_model
from django.db.models.signals import post_save
from django.dispatch import receiver
from django.utils.text import slugify

from .models import Workspace, WorkspaceMembership
from .role_presets import ensure_preset_roles


@receiver(post_save, sender=Workspace)
def create_workspace_operational_roles(sender, instance, created, raw=False, using="default", **kwargs):
    if created and not raw:
        ensure_preset_roles(instance.pk, using=using)


@receiver(post_save, sender=get_user_model())
def create_personal_workspace(sender, instance, created, **kwargs):
    if not created:
        return
    base = slugify(instance.email.split("@", 1)[0])[:120] or "workspace"
    slug = base
    suffix = 2
    while Workspace.objects.filter(slug=slug).exists():
        slug = f"{base[:145]}-{suffix}"
        suffix += 1
    workspace = Workspace.objects.create(name=f"{instance.full_name or 'My'}'s Workspace", slug=slug, owner=instance)
    WorkspaceMembership.objects.create(workspace=workspace, user=instance, role=WorkspaceMembership.Role.OWNER)
