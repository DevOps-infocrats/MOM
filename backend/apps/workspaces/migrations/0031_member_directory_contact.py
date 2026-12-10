from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0030_workspace_api_keys")]

    operations = [
        migrations.AddField(
            model_name="workspacemembership",
            name="directory_name",
            field=models.CharField(blank=True, default="", max_length=180),
        ),
        migrations.AddField(
            model_name="workspacemembership",
            name="contact_email",
            field=models.EmailField(blank=True, default="", max_length=254),
        ),
    ]
