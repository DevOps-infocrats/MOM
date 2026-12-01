from django.db import migrations


def add_active_team_creators(apps, schema_editor):
    Team = apps.get_model("workspaces", "Team")
    TeamMembership = apps.get_model("workspaces", "TeamMembership")
    WorkspaceMembership = apps.get_model("workspaces", "WorkspaceMembership")
    database = schema_editor.connection.alias

    teams = Team.objects.using(database).filter(created_by_id__isnull=False).values_list(
        "id", "workspace_id", "created_by_id"
    )
    for team_id, workspace_id, user_id in teams.iterator():
        membership = WorkspaceMembership.objects.using(database).filter(
            workspace_id=workspace_id,
            user_id=user_id,
            state="ACTIVE",
        ).first()
        if membership:
            TeamMembership.objects.using(database).get_or_create(
                team_id=team_id,
                membership_id=membership.pk,
            )


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0011_teambookmark_task_alter_teambookmark_label_and_more")]

    operations = [migrations.RunPython(add_active_team_creators, migrations.RunPython.noop)]
