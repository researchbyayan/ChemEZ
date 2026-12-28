# Integrations

What ChemEZ connects to, how each connection works, and what it sends. This describes
the web app and the desktop app from version 0.2.0. Version 0.1.4 came before accounts, online
backup, Publik, dictation and the web version.

```mermaid
flowchart LR
  UI["Screens<br/>React"] --> Shell["Electron (desktop)<br/>or web server (browser)"]
  Shell --> Engine["Chemistry engine<br/>FastAPI + RDKit"]
  Engine --> AI["Your AI provider"]
  Engine --> Data["PubChem, Crossref"]
  Engine --> Backup["Online backup<br/>Neon"]
  Shell --> Auth["Sign-in<br/>Neon Auth, Google, Publik"]
```

On desktop, Electron starts the engine on a free port on `127.0.0.1` with a new random token
each launch, and the engine refuses requests without it. Screens run sandboxed, with context
isolation on and Node.js off.

## AI providers

Each provider has its own streaming adapter in
[`providers.py`](../core/backend/chemez/providers.py).

| Provider | API used | Notes |
| :--- | :--- | :--- |
| **Google Gemini** | `streamGenerateContent` | Answers follow a JSON schema. |
| **OpenAI** | Chat Completions | Models are listed from your key. |
| **Anthropic** | Messages | Models are listed from your key. |
| **NVIDIA** | OpenAI-compatible | Some models have tuned settings. |
| **OpenRouter** | OpenAI-compatible | Sign in with OAuth (PKCE), or paste a key. |
| **GitHub Models** | OpenAI-compatible | Uses the GitHub model catalog. |
| **Publik** | OpenAI-compatible | Uses your Publik plan, with no API key to paste. |
| **Ollama** | Local, port 11434 | Desktop only. Installed local models only. |
| **Other endpoints** | OpenAI-compatible | HTTPS, or a gateway on your own computer. See [gateways](GATEWAYS.md). |

- **Image reader.** A second model can read images and pass a text observation to the chat model.
- **Retries.** With your own service, only clear temporary refusals are retried, at most twice, on the same model. ChemEZ does not switch models.
- **Checks.** Structures in an answer are checked by RDKit on the engine before they are drawn.
- **Free questions on the web.** Before signing in, visitors can ask a few questions using ChemEZ's own NVIDIA and OpenRouter access. These may move to another model if one is busy.

## Chemistry tools and data

| Integration | Used for | Runs |
| :--- | :--- | :--- |
| **RDKit** | Structure checks, formulas, stereochemistry, 2D drawings | In the engine |
| **NMRShiftDB2** | ¹³C shift predictions from a table of measured spectra | In the engine |
| **pint, molmass** | Unit conversions and formula masses | In the engine |
| **3Dmol.js** | 3D structures | On screen |
| **RDKit MinimalLib, XSMILES** | Interactive structure views | On screen |
| **KaTeX** | Equations and chemical notation | On screen |
| **PubChem** | Compounds missing from the built-in table and cache. Sends the name. | Online |
| **Crossref** | DOI links in the References panel. Sends the citation title. | Online |

## Accounts and online backup

- **Google and email** sign-in use Neon Auth. The backup checks each signed token against Neon's public keys.
- **Publik** sign-in happens on Publik's own page. The backup checks the sign-in with Publik.
- **Chats** are stored as compressed files, with an index in Postgres. Images are converted to WebP first. Changes wait in a local queue while you are offline, and version checks stop one computer from silently overwriting another.
- **API keys** are encrypted with AES-256-GCM and tied to the account and key name. The service can decrypt them to restore them on your next device, so this is not end-to-end encryption. Publik keys and session-only keys are never backed up.

The service is in [`cloud/history`](../cloud/history).

## Web version

[`web/server.py`](../web/server.py) runs on Render and serves the same screens and engine as the
desktop app. Each signed-in browser gets its own engine and temporary folder. Sign-in and AI
settings are kept in encrypted, HTTP-only cookies, and study data is kept encrypted in the browser.

## Downloads, dictation and updates

- **Chemistry engine.** It can ship inside the installer or download from Hugging Face on first launch. Downloads resume, and must match a SHA-256 checksum.
- **Dictation.** Optional, desktop only. whisper.cpp and the Whisper `tiny.en` model run on your computer. Recordings are not uploaded.
- **Updates.** Releases come from GitHub. Windows uses `electron-updater`. On Mac, the new DMG opens for you to install.
- **Builds.** GitHub Actions builds and tests Mac (Apple Silicon and Intel) and Windows, and publishes the website.

## Shared with BioEZ

[BioEZ](https://github.com/researchbyayan/BioEZ) is ChemEZ's biology sibling in
[LabEZ](https://labezhq.github.io/). Google and email accounts work in both apps, and both connect
to AI models and Crossref in the same way. The subject tools differ:

| | ChemEZ | BioEZ |
| :--- | :--- | :--- |
| **Calculated by** | RDKit | Biopython |
| **Records from** | PubChem, NMRShiftDB2 | NCBI, UniProt, Protein Data Bank |
| **Draws** | Molecules, reactions, mechanisms, spectra | 3D anatomy, cells, proteins, gene maps |

See also [data handling](PRIVACY.md) and [credits](../THIRD_PARTY_NOTICES.md).
