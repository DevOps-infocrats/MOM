from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [("authentication", "0003_sms_login")]

    operations = [
        migrations.AlterField(
            model_name="smscodechallenge",
            name="user",
            field=models.ForeignKey(null=True, on_delete=models.CASCADE, to=settings.AUTH_USER_MODEL),
        ),
    ]
