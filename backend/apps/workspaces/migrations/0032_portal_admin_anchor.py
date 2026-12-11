from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("workspaces", "0031_member_directory_contact")]

    operations = [
        migrations.AddField(
            model_name="workspacemembership", name="portal_admin_anchor",
            field=models.BooleanField(default=False, editable=False),
        ),
        migrations.AddConstraint(
            model_name="workspacemembership",
            constraint=models.CheckConstraint(
                condition=models.Q(portal_admin_anchor=False) | models.Q(state="SUSPENDED", role="MEMBER"),
                name="portal_admin_anchor_is_inactive",
            ),
        ),
    ]
