from django.db import migrations, models


_KEYS = ("manage_teams", "manage_members", "manage_roles", "manage_tasks", "manage_projects",
         "manage_project_access", "approve_reviews", "view_analytics", "manage_workspace",
         "manage_chat", "comment_tasks")


def provision_presets(apps, schema_editor):
    workspace = apps.get_model("workspaces", "Workspace")
    role = apps.get_model("workspaces", "WorkspaceRole")
    connection = schema_editor.connection.alias
    definitions = (
        ("MANAGEMENT", "Management", "Manage workspace operations, teams, people and projects. Does not grant portal admin access.", _KEYS),
        ("BUSINESS_ANALYST", "Business Analyst", "Work across assigned workspaces. Private project grants and workspace administration stay separate.", ("comment_tasks", "view_analytics")),
        ("DEVELOPER", "Developer", "Own-team and explicitly shared tasks. Assignment is disabled until all access checks are ready.", ("comment_tasks",)),
    )
    for workspace_id in workspace.objects.using(connection).values_list("pk", flat=True).iterator():
        roles = role.objects.using(connection).filter(workspace_id=workspace_id)
        for code, base_name, description, abilities in definitions:
            name, counter = base_name, 1
            while roles.filter(name__iexact=name).exists():
                suffix = f" {counter}" if counter > 1 else ""
                name = f"{base_name} (preset{suffix})"
                counter += 1
            roles.create(workspace_id=workspace_id, preset=code, name=name, description=description,
                         permissions={key: key in abilities for key in _KEYS})


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0025_invitation_onboarding")]
    operations = [
        migrations.AddField(model_name="workspacerole", name="preset",
                            field=models.CharField(blank=True, null=True, max_length=16, choices=[
                                ("MANAGEMENT", "Management"), ("BUSINESS_ANALYST", "Business Analyst"),
                                ("DEVELOPER", "Developer")])),
        migrations.AddConstraint(model_name="workspacerole",
                                 constraint=models.UniqueConstraint(fields=("workspace", "preset"), name="workspace_role_preset_uniq")),
        migrations.RunPython(provision_presets),
    ]
