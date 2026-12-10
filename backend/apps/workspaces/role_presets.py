"""Default operational roles. No account is automatically assigned a preset."""
from .feature_policy import FEATURE_KEYS, SIDEBAR_KEYS, surface_default
from .models import DELIVERY_INSIGHTS_PERMISSION_KEYS, WORKSPACE_PERMISSION_KEYS, WorkspaceRole


def ensure_preset_roles(workspace_id, *, using):
    roles = WorkspaceRole.objects.using(using).filter(workspace_id=workspace_id)
    management_abilities = tuple(key for key in WORKSPACE_PERMISSION_KEYS if key not in DELIVERY_INSIGHTS_PERMISSION_KEYS)
    definitions = (
        ("MANAGEMENT", "Management", "Manage workspace operations, teams, people and projects. Does not grant portal admin access.", management_abilities),
        ("BUSINESS_ANALYST", "Business Analyst", "Work across assigned workspaces. Private project grants and workspace administration stay separate.", ("comment_tasks", "view_analytics")),
        ("DEVELOPER", "Developer", "Own-team and explicitly shared tasks. Assignment is disabled until all access checks are ready.", ("comment_tasks",)),
    )
    for code, base_name, description, abilities in definitions:
        if roles.filter(preset=code).exists():
            continue
        name, counter = base_name, 1
        while roles.filter(name__iexact=name).exists():
            count_suffix = f" {counter}" if counter > 1 else ""
            name = f"{base_name} (preset{count_suffix})"
            counter += 1
        roles.create(workspace_id=workspace_id, preset=code, name=name, description=description,
                     permissions={key: surface_default(key, code) if key in (*FEATURE_KEYS, *SIDEBAR_KEYS) else key in abilities for key in WORKSPACE_PERMISSION_KEYS})
