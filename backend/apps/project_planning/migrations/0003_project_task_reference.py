from django.db import migrations, models
import django.db.models.deletion


class Migration(migrations.Migration):
    dependencies = [("project_planning", "0002_project_scope_guards")]

    operations = [
        migrations.CreateModel(
            name="ProjectTaskReference",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("project", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="linked_tasks", to="project_planning.project")),
                ("task", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="project_references", to="home.hometask")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("project", "task"), name="pp_task_reference_uniq")]},
        ),
    ]
