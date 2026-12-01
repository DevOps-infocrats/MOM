from rest_framework.routers import DefaultRouter

from .views import FolderViewSet, ListGroupViewSet, SpaceViewSet, WorkListViewSet

router = DefaultRouter()
router.register("spaces", SpaceViewSet, basename="space")
router.register("folders", FolderViewSet, basename="folder")
router.register("lists", WorkListViewSet, basename="work-list")
router.register("groups", ListGroupViewSet, basename="list-group")
urlpatterns = router.urls
