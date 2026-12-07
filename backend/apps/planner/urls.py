from django.urls import path

from . import views

urlpatterns = [
    path("agenda/", views.agenda_view),
    path("queue/", views.queue_view),
    path("blocks/", views.create_block),
    path("blocks/<uuid:block_id>/", views.edit_block),
    path("blocks/<uuid:block_id>/cancel/", views.edit_block, {"cancel": True}),
    path("priorities/<uuid:task_id>/", views.pin_task),
]
