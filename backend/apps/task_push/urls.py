from django.urls import path

from . import views

urlpatterns = [
    path("", views.devices, name="task-push-device"),
    path("<uuid:device_id>/", views.remove_device, name="task-push-remove"),
]
