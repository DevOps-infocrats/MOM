import time
from datetime import timedelta

from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from ...models import SmsCodeChallenge, SmsRateBucket
from ...services import login_sms


class Command(BaseCommand):
    help = "Deliver queued Workboard sign-in codes. Never prints codes or recipients."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true")

    def handle(self, *args, **options):
        if not login_sms.configured():
            raise CommandError("Configure and enable LOGIN_SMS before starting the SMS worker.")
        cleanup_at = 0
        while True:
            if time.monotonic() >= cleanup_at:
                cutoff = timezone.now() - timedelta(days=1)
                SmsCodeChallenge.objects.filter(expires_at__lt=cutoff).delete()
                SmsRateBucket.objects.filter(started_at__lt=cutoff).delete()
                cleanup_at = time.monotonic() + 600
            if not login_sms.deliver_next():
                if options["once"]:
                    return
                time.sleep(1)
