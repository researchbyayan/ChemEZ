# Phase 3: local performance evidence

Measured on 2026-12-17 at source checkpoint `d937584` plus the uncommitted phase-3 changes, on Intel macOS with Python 3.11.15 and Node 24.18.0. These are development measurements, not packaged-installer results. No external AI inference was used.

## Changes

- File selection, paste and drop share asynchronous WebP preparation at quality 0.94 and a maximum edge of 1600 pixels. Alpha is retained. Browsers without WebP encoding may return PNG. Pixel, upload-size and attachment-count limits remain in place.
- The desktop bridge, backend request model and provider formatting accept PNG, JPEG and WebP. Saved answers retain each image's actual media type.
- RDKit descriptor imports move to first use in compound properties and NMR facts; the calculations themselves are unchanged. The multiprocessing entry point no longer imports the full API and server when a child starts.
- Local timing diagnostics are opt-in. Desktop/backend: `CHEMEZ_PERF=1`. Renderer image preparation: localStorage `chemez-performance=on`. Diagnostics accept fixed stage names and numeric durations/byte counts only, not prompts, image data, provider responses, paths or credentials. Non-timing backend diagnostics are not forwarded.

## Measurements

Three fresh temporary profiles per set, measured sequentially on the same machine:

| Development backend health readiness | Before (ms) | After (ms) |
|---|---:|---:|
| Run 1 | 9747.4 | 4981.2 |
| Run 2 | 4344.9 | 2814.6 |
| Run 3 | 4113.1 | 2600.7 |
| Median | 4344.9 | 2814.6 |

The observed median improved by approximately 35%. OS caches and CPU load affect these small samples. They are not a guarantee for every machine, cold boot or installer. A separate Electron smoke measured backend health readiness at 6130.3 ms while running the full development app; there is no paired Electron baseline.

The synthetic image benchmark used a 1400×900 gradient-backed chemistry question with repeated text:

| Metric | Result |
|---|---:|
| PNG input | 1,377,779 bytes |
| WebP output | 135,628 bytes |
| Payload reduction | 90.2% |
| WebP preparation | 273.3 ms |
| Dimensions | 1400×900 |
| Transparent corner | Retained |

The image is synthetic, not a representative corpus or an OCR accuracy benchmark. Compression adds local encoding work in exchange for a smaller upload; no claim is made about live-provider answer speed or chemistry accuracy.

## Checks and reproduction

- Desktop and renderer unit suites: timing opt-in/privacy controls, encoding cleanup and file validation.
- Backend regressions: PNG/JPEG/WebP provider formats, image limits, vision handling, native crashes/cancellation, molecule depictions, compound mass and NMR behavior.
- Browser: paste/drop resizing, image preview/removal/history restoration, actual WebP output, transparency and a visual inspection of compressed text.
- Electron: actual IPC → backend → local mock-provider WebP submission and successful answer completion. Measured headers, first event, first provider token, provider completion and chemistry duration. This is transport evidence, not live-model accuracy evidence.
- TypeScript and syntax checks.

Commands using installed dependencies:

```sh
.venv/bin/python scripts/benchmark-startup.py --runs 3 --output tmp/phase3-after.json
node scripts/smoke-speed.mjs
npm test
PYTHONPATH=core/backend .venv/bin/python -m pytest core/backend/tests/test_performance.py core/backend/tests/test_resilience.py core/backend/tests/test_vision.py core/backend/tests/test_providers.py core/backend/tests/test_chemistry.py core/backend/tests/test_app.py -q
```

Local evidence files (ignored by Git): `tmp/phase3-baseline.json`, `tmp/phase3-after.json`, `tmp/phase3-images.json`, `tmp/phase3-desktop.json`, and `tmp/phase3-image-preview.png`. Temporary test profiles remain in the system temp directory. No installers were rebuilt, and no accounts, tokens, dependencies or cloud services were provisioned.

Graph review used the refreshed ChemEZ index for `next-launch`. Image intake and startup resolved as LOW risk. Native-work timing was CRITICAL; compound-property and NMR-fact imports were HIGH. Their runtime behavior was preserved and covered by regressions. Full-text search was unavailable offline, some cross-language relationships were unresolved, and global flow enumeration was truncated; those gaps were not treated as proof of no callers.
