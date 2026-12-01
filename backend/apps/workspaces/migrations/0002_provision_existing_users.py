from django.db import migrations
from django.utils.text import slugify


def provision_workspaces(apps, schema_editor):
    User = apps.get_model("authentication", "User")
    Workspace = apps.get_model("workspaces", "Workspace")
    Membership = apps.get_model("workspaces", "WorkspaceMembership")
    db = schema_editor.connection.alias
    for user in User.objects.using(db).all().iterator():
        base = slugify(user.email.split("@", 1)[0])[:120] or "workspace"
        slug = base
        suffix = 2
        while Workspace.objects.using(db).filter(slug=slug).exists():
            slug = f"{base[:145]}-{suffix}"
            suffix += 1
        workspace = Workspace.objects.using(db).create(name=f"{user.full_name or 'My'}'s Workspace", slug=slug, owner_id=user.pk)
        Membership.objects.using(db).create(workspace_id=workspace.pk, user_id=user.pk, role="OWNER", state="ACTIVE")


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0001_initial")]

    operations = [migrations.RunPython(provision_workspaces, migrations.RunPython.noop)]
