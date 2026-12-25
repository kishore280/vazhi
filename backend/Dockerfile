# syntax=docker/dockerfile:1

FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS builder

COPY --from=ghcr.io/astral-sh/uv:0.11@sha256:77280f2f771df71f90786c314fe1bbc1e023feac652969bbf139c280babf2eb7 /uv /bin/uv

ENV UV_PYTHON_DOWNLOADS=never \
    UV_LINK_MODE=copy

RUN uv venv /opt/venv

ARG INSTALL_EVAL_DEPS=true

RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=requirements.txt,target=/tmp/requirements.txt \
    --mount=type=bind,source=requirements-eval.txt,target=/tmp/requirements-eval.txt \
    if [ "$INSTALL_EVAL_DEPS" = "true" ]; then \
        uv pip install --python /opt/venv/bin/python -r /tmp/requirements.txt -r /tmp/requirements-eval.txt; \
    else \
        uv pip install --python /opt/venv/bin/python -r /tmp/requirements.txt; \
    fi


FROM python:3.12-slim@sha256:df5f432ededef71dda688441d1e57f631b2427541ac6cce5cf65da41745d3f76 AS runtime

# Remove pip/wheel tooling not needed at runtime
RUN rm -rf /usr/local/lib/python3.12/site-packages/pip* /usr/local/bin/pip* \
    && useradd --create-home --uid 1000 appuser

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONPATH=/app/package \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

COPY --link --from=builder /opt/venv /opt/venv
COPY --link --chown=1000:1000 --exclude=**/__pycache__ --exclude=**/*.py[cod] package package
COPY --link --chown=1000:1000 --exclude=**/__pycache__ --exclude=**/*.py[cod] server server
COPY --link --chown=1000:1000 worker_main.py .

USER appuser

CMD ["sh", "-c", "exec uvicorn server.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
