# Build from a folder that holds core/backend and server/ side by side. In the repo that is the root:
#   docker build -f server/Dockerfile -t chemez-server .
# The deploy workflow copies this file to the top of the Space, next to the same two folders.
FROM python:3.11-slim

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    HOME=/home/user \
    PYTHONPATH=/app/core/backend:/app

# Shared libraries RDKit's drawing module loads; the slim image leaves them out.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libxrender1 libxext6 libexpat1 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd -m -u 1000 user

WORKDIR /app

COPY core/backend/requirements-runtime.txt core/backend/constraints-runtime.txt /tmp/
RUN pip install -r /tmp/requirements-runtime.txt cryptography==51.0.1 -c /tmp/constraints-runtime.txt

COPY --chown=user:user core/backend /app/core/backend
COPY --chown=user:user server /app/server

USER 1000

# Fail the build, not the first chat, if a file, package or system library is missing.
RUN python -c "import server.app, chemez.app, chemez.chemistry; from PIL import Image; from rdkit.Chem.Draw import rdMolDraw2D"

EXPOSE 7860

# One worker: the per-minute limit and chat slots are kept in memory.
# No access log: nothing is recorded about key requests.
CMD ["uvicorn", "server.app:app", "--host", "0.0.0.0", "--port", "7860", "--workers", "1", "--no-access-log"]
