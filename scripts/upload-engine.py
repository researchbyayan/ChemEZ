"""Upload the engine archive made by stage-engine.mjs to its public Hugging Face model repo.

Reads HF_TOKEN and CHEMEZ_ENGINE_REPO from the environment. The token is never printed.
"""
import hashlib
import json
import os
import random
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ATTEMPTS = 8
# 409/412: another build job committed to the repo first. The rest are temporary server trouble.
RETRY_STATUS = {408, 409, 412, 429, 500, 502, 503, 504}


class UploadError(Exception):
    pass


def load_engine(repo):
    """Return (engine.json contents, archive path, path in the repo) after checking they agree."""
    descriptor = ROOT / "build/engine/engine.json"
    if not descriptor.is_file():
        raise UploadError("build/engine/engine.json is missing. Package with CHEMEZ_ENGINE_REPO set first.")
    engine = json.loads(descriptor.read_text(encoding="utf-8"))
    target, sha256 = str(engine.get("target")), str(engine.get("sha256"))
    if target not in {"mac-arm64", "mac-x64", "windows-x64", "linux-x64"} or not re.fullmatch(r"[a-f0-9]{64}", sha256):
        raise UploadError("build/engine/engine.json has an invalid target or sha256.")
    remote = f"engine/{target}/{sha256}.tar.gz"
    if engine.get("url") != f"https://huggingface.co/{repo}/resolve/main/{remote}":
        raise UploadError("engine.json was made for a different repo. Package again with this CHEMEZ_ENGINE_REPO.")
    archive = ROOT / "build/engine-archive" / target / f"{sha256}.tar.gz"
    if not archive.is_file():
        raise UploadError(f"The engine archive is missing: {archive}")
    digest = hashlib.sha256()
    with archive.open("rb") as file:
        for chunk in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != sha256 or archive.stat().st_size != engine.get("size"):
        raise UploadError("The engine archive does not match engine.json.")
    return engine, archive, remote


def already_uploaded(api, repo, remote, engine):
    found = api.get_paths_info(repo, [remote], repo_type="model")
    if not found:
        return False
    stored = getattr(found[0], "lfs", None)
    if found[0].size != engine["size"] or (stored and stored.sha256 != engine["sha256"]):
        raise UploadError(f"{remote} already exists in {repo} with different contents.")
    return True


def status_of(error):
    return getattr(getattr(error, "response", None), "status_code", None)


def upload(api, repo, archive, remote, engine, what="engine"):
    from huggingface_hub.errors import RepositoryNotFoundError

    missing = (
        f"The Hugging Face model repo {repo} was not found, or HF_TOKEN cannot see it. "
        "Create it as a public model repo and give the token write access to it."
    )
    for attempt in range(1, ATTEMPTS + 1):
        try:
            info = api.repo_info(repo, repo_type="model")
            if info.private or getattr(info, "gated", False):
                raise UploadError(f"The model repo {repo} must be public and not gated: the app downloads without a token.")
            # Asked again on every attempt: a failed reply can still have been a finished upload.
            if already_uploaded(api, repo, remote, engine):
                print(f"{remote} is already in {repo}.")
                return
            api.upload_file(
                path_or_fileobj=str(archive),
                path_in_repo=remote,
                repo_id=repo,
                repo_type="model",
                commit_message=f"Add ChemEZ {what} {engine['target']} {engine['sha256'][:12]}",
            )
            print(f"Uploaded {remote} to {repo} ({engine['size']} bytes).")
            return
        except UploadError:
            raise
        except RepositoryNotFoundError:
            raise UploadError(missing) from None
        except Exception as error:
            status = status_of(error)
            # No status means the connection failed (the Xet uploader reports that as RuntimeError).
            network = status is None and (
                isinstance(error, (OSError, RuntimeError)) or type(error).__module__.split(".")[0] in {"httpx", "httpcore", "requests", "urllib3"}
            )
            # Only the type and status are shown: a library message could quote the request.
            reason = f"{type(error).__name__}, status {status}"
            if status in {401, 403}:
                raise UploadError(f"Hugging Face refused HF_TOKEN ({status}). It needs write access to {repo}.") from None
            if not (network or status in RETRY_STATUS) or attempt == ATTEMPTS:
                raise UploadError(f"The upload failed after {attempt} attempt(s): {reason}.") from None
            delay = min(60, 2**attempt) + random.uniform(0, 5)
            print(f"Attempt {attempt} failed ({reason}); trying again in {delay:.0f} s.")
            time.sleep(delay)


def public_size(url):
    """Size of the file as the app sees it: no token, redirects followed, only one byte requested."""
    request = urllib.request.Request(url, headers={"Range": "bytes=0-0", "User-Agent": "engine-upload-check"})
    with urllib.request.urlopen(request, timeout=60) as response:
        if response.status == 206:
            total = response.headers.get("Content-Range", "").rpartition("/")[2]
        else:
            total = response.headers.get("Content-Length", "")
        return int(total) if total.isdigit() else None


def check_public(engine):
    problem = ""
    for attempt in range(1, 7):
        try:
            size = public_size(engine["url"])
            if size == engine["size"]:
                print(f"Public download works without a token: {engine['url']} ({size} bytes).")
                return
            problem = f"it reports {size} bytes, expected {engine['size']}"
        except urllib.error.HTTPError as error:
            problem = f"status {error.code}"
        except OSError as error:
            problem = type(error).__name__
        if attempt < 6:
            time.sleep(5 * attempt)
    raise UploadError(f"The public download check failed for {engine['url']}: {problem}.")


def main():
    token = os.environ.get("HF_TOKEN", "").strip()
    repo = os.environ.get("CHEMEZ_ENGINE_REPO", "")
    if not repo:
        raise UploadError("CHEMEZ_ENGINE_REPO is not set (owner/name of the Hugging Face model repo).")
    if not token:
        raise UploadError("HF_TOKEN is not set. It needs write access to the model repo.")
    engine, archive, remote = load_engine(repo)
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
    try:
        from huggingface_hub import HfApi
    except ImportError:
        raise UploadError("Install huggingface_hub first (build.yml has the pinned version).") from None
    upload(HfApi(token=token), repo, archive, remote, engine)
    check_public(engine)


if __name__ == "__main__":
    try:
        main()
    except UploadError as error:
        print(f"Engine upload: {error}", file=sys.stderr)
        sys.exit(1)
