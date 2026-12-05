from django.db import migrations, models


def assign_existing_positions(apps, schema_editor):
    Dependency = apps.get_model("home", "HomeTaskDependency")
    database = schema_editor.connection.alias
    current_successor = None
    position = 0
    for edge in Dependency.objects.using(database).order_by("successor_id", "created_at", "id").iterator():
        if edge.successor_id != current_successor:
            current_successor = edge.successor_id
            position = 0
        edge.position = position
        position += 1
        edge.save(update_fields=("position",), using=database)


class Migration(migrations.Migration):
    dependencies = [("home", "0024_task_agent_assignments")]

    operations = [
        migrations.AddField(
            model_name="hometaskdependency",
            name="position",
            field=models.PositiveIntegerField(default=0),
        ),
        migrations.RunPython(assign_existing_positions, migrations.RunPython.noop),
        migrations.AlterModelOptions(
            name="hometaskdependency",
            options={"ordering": ("position", "created_at")},
        ),
    ]
