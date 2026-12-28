from io import BytesIO
from wsgiref.util import setup_testing_defaults

import pytest

from config import wsgi


def chunked_environ(path, body):
    environ = {
        "REQUEST_METHOD": "POST",
        "PATH_INFO": path,
        "HTTP_HOST": "testserver",
        "CONTENT_TYPE": "application/json",
        "HTTP_TRANSFER_ENCODING": "chunked",
        "wsgi.input_terminated": True,
        "wsgi.input": BytesIO(body),
    }
    setup_testing_defaults(environ)
    return environ


@pytest.mark.parametrize("path", [
    "/api/v1/auth/token/", "/api/v1/auth/token/refresh/", "/api/v1/risk-assessments",
])
def test_decoded_chunks_reach_django(path, monkeypatch):
    body = b'{"a":1}'
    environ = chunked_environ(path, body)
    monkeypatch.setattr(wsgi, "_django", lambda env, start: env)
    result = wsgi.application(environ, None)
    assert result["CONTENT_LENGTH"] == str(len(body))
    assert "HTTP_TRANSFER_ENCODING" not in result
    assert result["wsgi.input"].read() == body


def test_never_reads_unterminated_input(monkeypatch):
    environ = chunked_environ("/api/v1/auth/token/", b"{}")
    del environ["wsgi.input_terminated"]
    stream = environ["wsgi.input"]
    monkeypatch.setattr(wsgi, "_django", lambda env, start: env)
    wsgi.application(environ, None)
    assert stream.tell() == 0


def test_oversized_chunked_body_is_bounded_and_rejected(settings):
    settings.DATA_UPLOAD_MAX_MEMORY_SIZE = 64
    environ = chunked_environ("/api/v1/risk-assessments", b"x" * 4096)
    stream = environ["wsgi.input"]
    response = wsgi.application(environ, lambda status, headers: None)
    try:
        assert stream.tell() == 65
        assert response.status_code == 413
        assert b"PAYLOAD_TOO_LARGE" in response.content
    finally:
        response.close()
