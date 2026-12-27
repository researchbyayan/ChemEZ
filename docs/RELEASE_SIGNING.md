# Public installer prerequisites

The unsigned native builds are test candidates. The public workflow at
`.github/workflows/release.yml` requires a signed Mac Intel DMG, signed Apple Silicon
DMG, signed Windows x64 setup EXE, and a Linux x64 AppImage with a detached OpenPGP
signature. It does not publish unsigned substitutes.

## GitHub environments

Both environments already exist on `researchbyayan/ChemEZ` and require approval by
`researchbyayan`:

- `release-signing`: grants access to signing and notarization inputs.
- `release-approval`: gates assembly of a draft release after readiness evidence passes.

Add these secrets to the **release-signing environment**, not to this repository or a
chat message:

| Secret | Required value |
| :--- | :--- |
| `MAC_CERT_P12_BASE64` | Base64 encoding of a Developer ID Application `.p12` certificate and private key. |
| `MAC_CERT_PASSWORD` | Password for that `.p12`. |
| `APPLE_ID` | Apple account used for notarization. |
| `APPLE_APP_SPECIFIC_PASSWORD` | App-specific password for notarization. |
| `APPLE_TEAM_ID` | Apple Developer team ID matching the certificate. |
| `WIN_CERT_P12_BASE64` | Base64 encoding of the Windows Authenticode `.p12` or `.pfx` certificate and private key. |
| `WIN_CERT_PASSWORD` | Password for the Windows certificate file. |
| `LINUX_GPG_PRIVATE_KEY` | Base64 encoding of the armoured OpenPGP secret key that signs the AppImage. |
| `LINUX_GPG_PASSPHRASE` | Passphrase for that key. |

Add the key's fingerprint as the repository **variable** `LINUX_GPG_FINGERPRINT` (a
variable, not a secret: a fingerprint is public). When it is set, the release gate fails
if the AppImage was signed with any other key. When it is not set, the gate still
requires a signature and records the fingerprint it found.

After uploading, verify only the **names** of the secrets in GitHub's environment
settings. Do not print their values or include them in logs, screenshots, or commits.

## Linux signing

Linux has no operating system code signing: there is no Gatekeeper and no Authenticode,
and an AppImage is an ordinary file. What a Linux user can check is a detached OpenPGP
signature, so the workflow signs every AppImage with the project key
(`scripts/sign-linux.mjs`), verifies it again in `scripts/release-gate.mjs` and
`scripts/smoke-installer.mjs`, and uploads `ChemEZ-<version>-linux-x64.AppImage.asc`
and `ChemEZ-signing-key.asc` beside the download.

Create the key on your own machine, never in CI and never in a chat message:

```
gpg --quick-generate-key "ChemEZ Releases <you@example.com>" ed25519 sign 3y
gpg --list-secret-keys --keyid-format=long          # note the fingerprint
gpg --armor --export-secret-keys <fingerprint> | base64 | pbcopy
```

Paste that clipboard into the `LINUX_GPG_PRIVATE_KEY` secret, put the passphrase in
`LINUX_GPG_PASSPHRASE`, and the fingerprint in the `LINUX_GPG_FINGERPRINT` variable.
Keep an offline copy of the secret key and its revocation certificate: losing the key
means every later release is signed by a different one, and users have no way to tell
that apart from an impostor.

A user verifies a download with:

```
gpg --import ChemEZ-signing-key.asc
gpg --verify ChemEZ-<version>-linux-x64.AppImage.asc ChemEZ-<version>-linux-x64.AppImage
```

## Release sequence

1. Freeze one source commit and run all four native CI jobs on that exact commit.
2. Complete license and dataset redistribution review, live chemistry and image
   evaluation, and clean-machine installation, upgrade, and uninstall checks on the
   advertised operating systems.
3. Record the owner-reviewed evidence and exact source commit in a separate
   `chemez-readiness` artifact. The tracked `release-config/readiness.json` is an
   unapproved template.
4. Run the signed release workflow. Its signing environment requires owner approval.
   It verifies certificates, notarization, packaged app behavior, attribution, and
   the 250,000,000-byte installer limit.
5. After every target passes, approve the `release-approval` environment to assemble
   a **draft** GitHub release. Review the draft and its files before publishing it.

The most recent unsigned native build is linked from [release progress](RELEASE_PROGRESS.md).
