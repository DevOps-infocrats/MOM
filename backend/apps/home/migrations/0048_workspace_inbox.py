from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("home", "0047_task_watcher_exclusions"),
    ]

    operations = [
        migrations.AddField(
            model_name="homeinboxitem",
            name="workspace",
            field=models.ForeignKey(
                null=True,
                on_delete=django.db.models.deletion.CASCADE,
                related_name="inbox_items",
                to="workspaces.workspace",
            ),
        ),
    ]
