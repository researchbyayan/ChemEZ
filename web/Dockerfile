# The browser version of ChemEZ. Build from the repository root: docker build -f web/Dockerfile .
FROM python:3.11-slim-bookworm AS python
WORKDIR /app
# Shared libraries RDKit's drawing module loads; the slim image leaves them out.
RUN apt-get update && apt-get install -y --no-install-recommends libxrender1 libxext6 libexpat1 && rm -rf /var/lib/apt/lists/*
COPY core/backend/requirements-runtime.txt core/backend/constraints-runtime.txt core/backend/
RUN pip install --no-cache-dir -r core/backend/requirements-runtime.txt cryptography==51.0.1 -c core/backend/constraints-runtime.txt

FROM python AS screens
COPY --from=node:24-bookworm-slim /usr/local/bin/node /usr/local/bin/node
COPY --from=node:24-bookworm-slim /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm
COPY package.json package-lock.json ./
# Nothing here needs Electron itself, which install scripts would download.
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY . .
ARG RENDER_GIT_COMMIT
ENV RENDER_GIT_COMMIT=$RENDER_GIT_COMMIT CHEMEZ_LICENSE_PYTHON=/usr/local/bin/python
RUN npm run build:web && node scripts/attributions.mjs && mkdir -p dist-web/release && cp -R dist/release/credits.json dist/release/licenses dist-web/release/

FROM python
RUN useradd --system --create-home chemez
COPY core/backend/chemez core/backend/chemez
COPY core/backend/vendor core/backend/vendor
COPY web/*.py web/
COPY package.json publik-app-token.txt ./
COPY --from=screens /app/dist-web dist-web
ENV PYTHONPATH=/app/core/backend:/app/core/backend/vendor:/app PYTHONUNBUFFERED=1
RUN python -m compileall -q core/backend/chemez web
USER chemez
# Fail the build, not the first visit, if a file, package or system library is missing.
RUN python -c "import web.server; from rdkit.Chem.Draw import rdMolDraw2D"
CMD ["python", "-m", "web.server"]
