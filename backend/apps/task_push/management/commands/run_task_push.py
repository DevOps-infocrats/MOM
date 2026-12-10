import time

from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections
from django.utils import timezone

from apps.task_push.models import TaskPushDevice
from apps.task_push.service import dispatch_one, key_material


class Command(BaseCommand):
    help = "Run the Workday desktop notification worker."

    def add_arguments(self, parser):
        parser.add_argument("--once", action="store_true", help="Deliver ready messages and exit.")

    def handle(self, *args, **options):
        material = key_material()
        if not material:
            raise CommandError("Configure a P-256 VAPID key file and a mailto subject before starting the worker.")
        keep_running = not options["once"]
        while True:
            close_old_connections()
            TaskPushDevice.objects.filter(expires_at__lte=timezone.now()).delete()
            while dispatch_one(material):
                pass
            if not keep_running:
                break
            time.sleep(4)
