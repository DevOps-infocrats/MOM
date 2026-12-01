from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from .models import Folder, ListGroup, Space, WorkList


def _folder_ids(folder):
    ids = {folder.id}
    pending = {folder.id}
    while pending:
        children = set(Folder.objects.filter(parent_id__in=pending).values_list("id", flat=True))
        pending = children - ids
        ids.update(pending)
    return ids


@transaction.atomic
def archive_tree(obj):
    if obj.archived_at:
        return
    marker = timezone.now()
    if isinstance(obj, Space):
        list_ids = WorkList.objects.filter(space=obj).values_list("id", flat=True)
        ListGroup.objects.filter(list_id__in=list_ids, archived_at__isnull=True).update(archived_at=marker)
        WorkList.objects.filter(space=obj, archived_at__isnull=True).update(archived_at=marker)
        Folder.objects.filter(space=obj, archived_at__isnull=True).update(archived_at=marker)
    elif isinstance(obj, Folder):
        folder_ids = _folder_ids(obj)
        list_ids = WorkList.objects.filter(folder_id__in=folder_ids).values_list("id", flat=True)
        ListGroup.objects.filter(list_id__in=list_ids, archived_at__isnull=True).update(archived_at=marker)
        WorkList.objects.filter(folder_id__in=folder_ids, archived_at__isnull=True).update(archived_at=marker)
        Folder.objects.filter(id__in=folder_ids, archived_at__isnull=True).update(archived_at=marker)
    elif isinstance(obj, WorkList):
        ListGroup.objects.filter(list=obj, archived_at__isnull=True).update(archived_at=marker)
    obj.archived_at = marker
    obj.save(update_fields=("archived_at",))


@transaction.atomic
def restore_tree(obj):
    marker = obj.archived_at
    if not marker:
        return
    if isinstance(obj, Folder):
        if obj.space.archived_at or (obj.parent and obj.parent.archived_at):
            raise ValidationError("Restore the parent Space or Folder first.")
        folder_ids = _folder_ids(obj)
        list_ids = WorkList.objects.filter(folder_id__in=folder_ids).values_list("id", flat=True)
        ListGroup.objects.filter(list_id__in=list_ids, archived_at=marker).update(archived_at=None)
        WorkList.objects.filter(folder_id__in=folder_ids, archived_at=marker).update(archived_at=None)
        Folder.objects.filter(id__in=folder_ids, archived_at=marker).update(archived_at=None)
    elif isinstance(obj, Space):
        list_ids = WorkList.objects.filter(space=obj).values_list("id", flat=True)
        ListGroup.objects.filter(list_id__in=list_ids, archived_at=marker).update(archived_at=None)
        WorkList.objects.filter(space=obj, archived_at=marker).update(archived_at=None)
        Folder.objects.filter(space=obj, archived_at=marker).update(archived_at=None)
    elif isinstance(obj, WorkList):
        if obj.space.archived_at or (obj.folder and obj.folder.archived_at):
            raise ValidationError("Restore the parent Space or Folder first.")
        ListGroup.objects.filter(list=obj, archived_at=marker).update(archived_at=None)
    elif isinstance(obj, ListGroup):
        if obj.list.archived_at or obj.list.space.archived_at or (obj.list.folder and obj.list.folder.archived_at):
            raise ValidationError("Restore the parent List first.")
    obj.archived_at = None
    obj.save(update_fields=("archived_at",))
