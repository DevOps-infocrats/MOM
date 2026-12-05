from rest_framework.permissions import BasePermission


class IsPortalAdmin(BasePermission):
    message = "Only a portal administrator can manage portal-wide settings."

    def has_permission(self, request, view):
        user = request.user
        return bool(user and user.is_authenticated and (user.is_superuser or user.role == "ADMIN"))
