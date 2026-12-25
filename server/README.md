---
title: ChemEZ Server
sdk: docker
app_port: 7860
---

# ChemEZ Server

Checks sign-in, stores each user's own AI keys encrypted, applies request limits and answers chemistry questions with the user's own key. `GET /healthz` reports `{"ok":true}`.

- No shared AI key is stored here.
- Chat history is not stored here.
- Settings needed: `KEY_ENCRYPTION_SECRET`, `DATABASE_URL`, `NEON_AUTH_BASE_URL`. The server does not start without them.
