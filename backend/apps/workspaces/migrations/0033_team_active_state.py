from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0032_portal_admin_anchor")]

    operations = [
        migrations.AddField(
            model_name="team", name="is_active", field=models.BooleanField(default=True),
        ),
    ]
