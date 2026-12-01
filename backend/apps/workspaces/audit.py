from .models import AuditEvent


def record_audit(request, workspace, action, entity_type, entity_id, metadata=None):
    if not request.user.is_authenticated:
        return
    AuditEvent.objects.create(
        workspace=workspace,
        actor=request.user,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        metadata=metadata or {},
    )
