import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ("workspaces", "0020_workspacemembership_permission_overrides_and_more"),
    ]

    operations = [
        migrations.AddField(
            model_name="team",
            name="parent_team",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="child_teams",
                to="workspaces.team",
            ),
        ),
    ]
