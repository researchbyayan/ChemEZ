"""Delete files from the ChemEZ Hugging Face model repo.

Reads HF_TOKEN and CHEMEZ_ENGINE_REPO from the environment. The token is never printed.
Only paths naming a dropped platform can be deleted: this tool exists to clear away a
platform ChemEZ no longer builds, not to edit a repo that live installers download from.

usage: remove-hf-files.py <path> [<path> ...]
"""
import os
import sys

ALLOWED = ("linux-x64",)


def main(paths):
    if not paths:
        raise SystemExit("Give at least one path in the repo to delete.")
    for path in paths:
        if not any(marker in path for marker in ALLOWED):
            raise SystemExit(f"Refusing to delete {path}: only {', '.join(ALLOWED)} files may be removed.")
    repo = os.environ.get("CHEMEZ_ENGINE_REPO", "").strip()
    token = os.environ.get("HF_TOKEN", "").strip()
    if not repo:
        raise SystemExit("CHEMEZ_ENGINE_REPO is not set.")
    if not token:
        raise SystemExit("HF_TOKEN is not set. It needs write access to the model repo.")
    from huggingface_hub import HfApi
    from huggingface_hub.utils import EntryNotFoundError
    api = HfApi(token=token)
    present = set(api.list_repo_files(repo_id=repo, repo_type="model"))
    for path in paths:
        if path not in present:
            print(f"already gone: {path}")
            continue
        try:
            api.delete_file(path_in_repo=path, repo_id=repo, repo_type="model",
                            commit_message=f"Remove {path}: ChemEZ no longer builds for Linux")
        except EntryNotFoundError:
            print(f"already gone: {path}")
            continue
        print(f"deleted: {path}")
    left = [f for f in api.list_repo_files(repo_id=repo, repo_type="model") if any(m in f for m in ALLOWED)]
    print("Linux files left in the repo:", left or "none")


if __name__ == "__main__":
    main(sys.argv[1:])
