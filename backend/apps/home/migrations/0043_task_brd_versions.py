from django.db import migrations, models
import django.db.models.deletion


def preserve_existing_brd(apps, schema_editor):
    old = apps.get_model("home", "HomeTaskBrd")
    versions = apps.get_model("home", "HomeTaskBrdVersion")
    db = schema_editor.connection.alias
    for row in old.objects.using(db).iterator(chunk_size=1):
        versions.objects.using(db).create(
            task_id=row.task_id, version=1, name=row.name, size=row.size,
            content=row.content, uploaded_at=row.uploaded_at,
        )


class Migration(migrations.Migration):
    dependencies = [("home", "0042_assignment_status")]

    operations = [
        migrations.CreateModel(
            name="HomeTaskBrdVersion",
            fields=[
                ("id", models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name="ID")),
                ("version", models.PositiveIntegerField()),
                ("name", models.CharField(max_length=255)),
                ("size", models.PositiveIntegerField()),
                ("content", models.BinaryField()),
                ("uploaded_at", models.DateTimeField()),
                ("task", models.ForeignKey(on_delete=django.db.models.deletion.CASCADE, related_name="brd_versions", to="home.hometask")),
            ],
            options={"constraints": [models.UniqueConstraint(fields=("task", "version"), name="home_unique_task_brd_version")]},
        ),
        # The old schema cannot represent version history. Do not roll back by discarding files.
        migrations.RunPython(preserve_existing_brd),
        migrations.DeleteModel(name="HomeTaskBrd"),
    ]
