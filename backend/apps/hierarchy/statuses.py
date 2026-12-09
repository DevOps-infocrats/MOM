from .models import StatusOption


DEFAULT_STATUSES = [
    {"code": "TODO", "name": "To do", "category": "NOT_STARTED", "color": "#87909E", "position": 0},
    {"code": "IN_PROGRESS", "name": "In Progress", "category": "ACTIVE", "color": "#3086E8", "position": 1},
    {"code": "DEPLOYED", "name": "Deployed", "category": "ACTIVE", "color": "#8B5CF6", "position": 2},
    {"code": "TESTING", "name": "Testing", "category": "ACTIVE", "color": "#E6A32E", "position": 3},
    {"code": "DONE", "name": "Done", "category": "DONE", "color": "#32A86D", "position": 4},
    {"code": "BLOCKED", "name": "Blocked", "category": "ACTIVE", "color": "#E57E2A", "position": 5},
    {"code": "ASSIGNED", "name": "Assigned", "category": "NOT_STARTED", "color": "#4F6BED", "position": 6},
]


def effective_statuses(work_list):
    if work_list is None:
        return DEFAULT_STATUSES
    rows = list(StatusOption.objects.filter(list=work_list).values("code", "name", "category", "color", "position"))
    if not rows:
        rows = list(StatusOption.objects.filter(space=work_list.space).values("code", "name", "category", "color", "position"))
    if not rows:
        return DEFAULT_STATUSES
    # Normalize the previously shipped default label without overwriting custom names.
    for row in rows:
        if row["code"] == "TODO" and row["name"].casefold() == "assigned":
            row["name"] = "To do"
    existing_codes = {item["code"] for item in rows}
    next_position = max((item["position"] for item in rows), default=-1) + 1
    rows.extend(
        {**item, "position": next_position + offset}
        for offset, item in enumerate(DEFAULT_STATUSES)
        if item["code"] not in existing_codes
    )
    return rows


def map_status(code, source_options, destination_options):
    if code in {option["code"] for option in destination_options}:
        return code
    source = next((option for option in source_options if option["code"] == code), None)
    category = source["category"] if source else "NOT_STARTED"
    return next((option["code"] for option in destination_options if option["category"] == category),
                next((option["code"] for option in destination_options if option["category"] == "NOT_STARTED"), destination_options[0]["code"]))


def is_completed(code, options):
    option = next((item for item in options if item["code"] == code), None)
    return bool(option and option["category"] in ("DONE", "CLOSED"))
