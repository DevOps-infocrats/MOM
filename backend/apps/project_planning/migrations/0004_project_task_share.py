from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [
        ("project_planning", "0003_project_task_reference"),
        ("workspaces", "0033_team_active_state"),
    ]

    operations = [
        migrations.CreateModel(
            name="ProjectTaskShare",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("reference", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                                                related_name="shares", to="project_planning.projecttaskreference")),
                ("recipient", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE,
                                                related_name="shared_project_task_refs", to="workspaces.workspacemembership")),
            ],
            options={"constraints":[models.UniqueConstraint(fields=("reference","recipient"),name="pp_reference_recipient_uniq")]},
        ),
    ]