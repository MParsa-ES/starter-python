#!/usr/bin/env bash
set -e

cd s4_rsk

if [ -n "${PROMETHEUS_MULTIPROC_DIR:-}" ]; then
    rm -rf "${PROMETHEUS_MULTIPROC_DIR}"
    mkdir -p "${PROMETHEUS_MULTIPROC_DIR}"
fi

echo "Applying database migrations..."
python manage.py migrate --noinput

echo "Starting S4-RSK service on port ${PORT:-8084}..."
exec gunicorn -c gunicorn.conf.py config.wsgi:application \
    --bind 0.0.0.0:${PORT:-8084} \
    --workers 3 \
    --access-logfile - \
    --error-logfile - \
    ${GUNICORN_EXTRA_ARGS:-}