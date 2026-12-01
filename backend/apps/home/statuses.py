from apps.hierarchy.statuses import DEFAULT_STATUSES, effective_statuses

from .models import HomeTaskStatus


def task_status_options(work_list, workspace):
    if work_list is not None:
        return effective_statuses(work_list)
    options = [dict(item) for item in DEFAULT_STATUSES]
    for item in HomeTaskStatus.objects.filter(workspace=workspace).order_by("position", "name"):
        options.append({
            "code": item.name,
            "name": item.name,
            "category": item.category,
            "color": item.color,
            "position": item.position + len(DEFAULT_STATUSES),
        })
    return options
