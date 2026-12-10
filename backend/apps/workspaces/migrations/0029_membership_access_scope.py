from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0028_designation_master")]
    operations = [
        migrations.AddField(model_name="workspacemembership", name="access_scope",
                            field=models.CharField(max_length=9, blank=True, default="")),
        migrations.AddField(model_name="workspacemembership", name="access_scope_id",
                            field=models.UUIDField(null=True, blank=True)),
    ]
