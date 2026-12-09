from django.db import migrations


def split_assignment_status(apps, schema_editor):
    Task = apps.get_model("home", "HomeTask")
    # Only adjust the two starting states; never reset work already underway.
    tasks = Task.objects.using(schema_editor.connection.alias)
    tasks.filter(status="TODO", assignees__isnull=False).update(status="ASSIGNED")
    tasks.filter(status="ASSIGNED", assignees__isnull=True).update(status="TODO")


def merge_assignment_status(apps, schema_editor):
    Task = apps.get_model("home", "HomeTask")
    Task.objects.using(schema_editor.connection.alias).filter(status="ASSIGNED").update(status="TODO")


class Migration(migrations.Migration):
    dependencies = [("home", "0041_task_brd")]
    operations = [migrations.RunPython(split_assignment_status, merge_assignment_status)]
