---
title: ChemEZ Server
sdk: docker
app_port: 7860
---

# ChemEZ Server

Backend API service for ChemEZ. Handles Neon Auth verification, encrypted user API key storage, rate limits, health checks (`/healthz`), and remote chemistry answers.

- No shared AI keys are stored here; users provide their own keys.
- Chat history stays in Neon.
