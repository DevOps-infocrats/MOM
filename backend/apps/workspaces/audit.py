from .models import AuditEvent


def record_audit(request, workspace, action, entity_type, entity_id, metadata=None, *, actor=None):
    actor = actor or request.user
    if not actor.is_authenticated:
        return
    AuditEvent.objects.create(
        workspace=workspace,
        actor=actor,
        action=action,
        entity_type=entity_type,
        entity_id=str(entity_id),
        metadata=metadata or {},
    )
