import apps.workspaces.models
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0023_alter_workspacereportingmanagerhistory_effective_from")]

    operations = [
        migrations.AddField(
            model_name="workspace",
            name="priority_colors",
            field=models.JSONField(blank=True, default=apps.workspaces.models.default_priority_colors),
        ),
    ]
