from django.urls import path

from .views import DeliveryListView, DeliveryRetryView

urlpatterns = [
    path("deliveries", DeliveryListView.as_view(), name="delivery-list"),
    path("deliveries/<uuid:delivery_id>/retry", DeliveryRetryView.as_view(), name="delivery-retry"),
]
