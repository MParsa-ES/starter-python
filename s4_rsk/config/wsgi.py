"""
WSGI config for config project.

It exposes the WSGI callable as a module-level variable named ``application``.

For more information on this file, see
https://docs.djangoproject.com/en/5.1/howto/deployment/wsgi/
"""

import os
from io import BytesIO

from django.conf import settings
from django.core.wsgi import get_wsgi_application

os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')

_django = get_wsgi_application()


def application(environ, start_response):
    """Expose already decoded Gunicorn chunks to Django's length-limited WSGI reader."""
    if (
        environ.get("wsgi.input_terminated")
        and environ.get("HTTP_TRANSFER_ENCODING", "").strip().lower() == "chunked"
        and not environ.get("CONTENT_LENGTH")
        and environ.get("REQUEST_METHOD") == "POST"
        and environ.get("PATH_INFO") in {
            "/api/v1/auth/token/", "/api/v1/auth/token/refresh/", "/api/v1/risk-assessments",
        }
    ):
        # Never read an unbounded stream. The extra byte lets RequestBodyLimitMiddleware
        # return the same correlated HTTP 413 as it does for a known Content-Length.
        body = environ["wsgi.input"].read(settings.DATA_UPLOAD_MAX_MEMORY_SIZE + 1)
        environ["wsgi.input"] = BytesIO(body)
        environ["CONTENT_LENGTH"] = str(len(body))
        del environ["HTTP_TRANSFER_ENCODING"]
    return _django(environ, start_response)
