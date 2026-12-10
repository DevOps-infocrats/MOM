from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("home", "0051_delivery_dependency_types")]
    operations = [
        migrations.AddField(model_name="hometask", name="scheduled_work_days", field=models.PositiveSmallIntegerField(null=True, blank=True)),
        migrations.AddField(model_name="hometask", name="planned_due_at", field=models.DateTimeField(null=True, blank=True)),
        migrations.AddField(model_name="hometask", name="actual_start_at", field=models.DateTimeField(null=True, blank=True)),
    ]
