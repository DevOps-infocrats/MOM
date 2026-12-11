import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("home", "0055_task_blockers_and_schedule_buffer"),
        ("workspaces", "0031_member_directory_contact"),
    ]
    operations = [
        migrations.CreateModel(
            name="WorkspaceBlockerRecipient",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("membership", models.OneToOneField(on_delete=django.db.models.deletion.CASCADE,
                                                   related_name="blocker_recipient", to="workspaces.workspacemembership")),
            ],
        ),
    ]
