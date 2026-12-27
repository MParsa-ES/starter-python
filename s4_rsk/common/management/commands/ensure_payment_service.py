from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.models import Group
from django.core.management.base import BaseCommand, CommandError
from django.db import transaction


class Command(BaseCommand):
    help = "Provision the dedicated S3 login or rotate its configured password."

    @transaction.atomic
    def handle(self, *args, **options):
        password = settings.S3_TO_S4_SERVICE_PASSWORD
        username = settings.S3_TO_S4_SERVICE_USERNAME.strip()
        if not password or not username:
            raise CommandError("Configure S3_TO_S4_SERVICE_PASSWORD and a service username.")
        group, _ = Group.objects.get_or_create(name="payment_service")
        user, created = get_user_model().objects.select_for_update().get_or_create(username=username)
        if created:
            user.groups.add(group)
        elif (user.is_staff or user.is_superuser or not user.is_active or user.user_permissions.exists()
              or list(user.groups.all()) != [group]):
            raise CommandError("Refusing to modify an existing non-service or disabled account.")
        if created or not user.check_password(password):
            user.set_password(password)
            user.save(update_fields=["password"])
