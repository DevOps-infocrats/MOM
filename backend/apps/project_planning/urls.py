from django.urls import path
from .views import ProjectViewSet

def view(**methods):
    return ProjectViewSet.as_view(methods)

urlpatterns = [
    path("context/", view(get="metadata_choices")),
    path("overview/references/", view(get="overview_references")),
    path("projects/", view(get="list", post="create")),
    path("projects/<uuid:pk>/", view(get="retrieve", patch="partial_update")),
    path("projects/<uuid:pk>/archive/", view(post="lifecycle")),
    path("projects/<uuid:pk>/restore/", view(post="lifecycle"), {"restore": True}),
    path("projects/<uuid:pk>/transfer-owner/", view(post="transfer")),
    path("projects/<uuid:pk>/options/", view(get="options")),
    path("projects/<uuid:pk>/grants/", view(get="grants")),
    path("projects/<uuid:pk>/grants/<uuid:membership_id>/", view(put="grant", delete="grant")),
    path("projects/<uuid:pk>/tasks/", view(get="tasks", post="create_task")),
    path("projects/<uuid:pk>/tasks/compose/", view(post="compose_task")),
    path("projects/<uuid:pk>/tasks/references/", view(get="task_references")),
    path("projects/<uuid:pk>/tasks/references/<uuid:task_id>/", view(get="task_reference_detail")),
    path("projects/<uuid:pk>/tasks/references/<uuid:task_id>/sharing/", view(get="task_reference_sharing",put="task_reference_sharing")),
    path("projects/<uuid:pk>/tasks/<uuid:task_id>/", view(get="read_task", patch="patch_task")),
    path("projects/<uuid:pk>/wbs/", view(get="wbs")),
    path("projects/<uuid:pk>/wbs/nodes/", view(post="create_node")),
    path("projects/<uuid:pk>/wbs/move/", view(post="move_node")),
]
