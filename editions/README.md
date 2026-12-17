# Editions

ChemEZ is built in two editions from the same code. The edition is a build setting, `CHEMEZ_EDITION=standard|publik`; shared code is never copied.

| | standard | publik |
|---|---|---|
| Sign-in | ChemEZ account (coming) | Sign in with publik, before the app's screens |
| AI | your own key | publik by default; your own key stays available |
| App ID | `org.chemez.desktop` | `org.chemez.publik` (installs beside the standard app) |
| Release tags | `0.1.5` | `publik-v0.1.5` |
| Builds | Mac (Apple silicon and Intel), Windows, Linux | Mac (Apple silicon), Windows |

Each folder holds that edition's `edition.json`, which `scripts/package.mjs` reads when packaging.

```bash
CHEMEZ_EDITION=publik npm run dev          # try the publik edition
npm run package -- --edition publik         # package it
```
