from rest_framework import status
from rest_framework.exceptions import APIException


class TaskDependencyConflict(APIException):
    status_code = status.HTTP_409_CONFLICT
    default_detail = "This task is not ready to start."
    default_code = "TASK_BLOCKED_BY_DEPENDENCY"
