# PanelProse engine: FastAPI + SQLite + in-process enrichment worker.
FROM python:3.13-slim

COPY --from=ghcr.io/astral-sh/uv:0.7.19 /uv /usr/local/bin/uv

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PYTHONUNBUFFERED=1

WORKDIR /app

# Dependencies first so code edits don't reinstall them
COPY pyproject.toml uv.lock .python-version ./
RUN uv sync --frozen --no-dev --no-install-project

COPY panelprose ./panelprose
COPY migrations ./migrations

# The database lives on /data: mount a persistent disk there to keep the library
ENV PATH="/app/.venv/bin:$PATH" \
    PANELPROSE_DB=/data/panelprose.db
RUN mkdir -p /data

EXPOSE 8000
# Render (and most hosts) pass the port in $PORT. One process: the worker is a thread inside it.
CMD ["sh", "-c", "uvicorn panelprose.api:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
