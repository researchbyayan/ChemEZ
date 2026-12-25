"""Build the dictation files for one system and, with --upload, put them on Hugging Face.

The archive holds whisper.cpp's whisper-cli and the tiny.en speech model. The app downloads it when someone sets
dictation up (desktop/whisper.cjs), so installers stay small and this only has to run again for a new version.
Prints the entry to paste into desktop/dictation-files.cjs.

usage: build-dictation.py mac-arm64|mac-x64|windows-x64|linux-x64 [--upload]
"""
import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
WORK = ROOT / "build/dictation"
SOURCE_REPO = "https://github.com/ggml-org/whisper.cpp"
SOURCE_TAG = "v1.9.6"
SOURCE_COMMIT = "96ec4d9823e9d0211944172da35f9f29134af990"
MODEL = "ggml-tiny.en-q5_1.bin"
MODEL_URL = f"https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/{MODEL}"
MODEL_SHA256 = "c77c5766f1cef09b6b7d47f21b546cbddd4157886b3b5d6d4f709e91e66c7c2b"
TARGETS = {"mac-arm64": "darwin", "mac-x64": "darwin", "windows-x64": "win32", "linux-x64": "linux"}


def flags(target):
    """One self-contained program that runs on every computer the installer supports, not only the build machine."""
    # macOS 14 needs a 2017 Mac or newer, and all of those have AVX2. Windows and Linux computers may not.
    avx2 = "ON" if target == "mac-x64" else "OFF"
    result = [
        "-DCMAKE_BUILD_TYPE=Release", "-DBUILD_SHARED_LIBS=OFF", "-DWHISPER_BUILD_TESTS=OFF",
        "-DGGML_NATIVE=OFF", "-DGGML_OPENMP=OFF", "-DGGML_METAL=OFF", "-DGGML_BLAS=OFF",
    ]
    if target != "mac-arm64":
        result += ["-DGGML_SSE42=ON", *(f"-DGGML_{name}={avx2}" for name in ("AVX", "AVX2", "FMA", "F16C", "BMI2"))]
    if target.startswith("mac"):
        arch = "arm64" if target == "mac-arm64" else "x86_64"
        result += [f"-DCMAKE_OSX_ARCHITECTURES={arch}", "-DCMAKE_OSX_DEPLOYMENT_TARGET=14.0"]
    elif target == "windows-x64":
        result += ["-DCMAKE_POLICY_DEFAULT_CMP0091=NEW", "-DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded"]
    else:
        result += ["-DCMAKE_EXE_LINKER_FLAGS=-static-libstdc++ -static-libgcc"]
    return result


def sha256(file):
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def run(*command, **options):
    return subprocess.run([str(part) for part in command], check=True, **options)


def fetch_source():
    source = WORK / "whisper.cpp"
    if not source.exists():
        run("git", "clone", "--quiet", "--depth", "1", "--branch", SOURCE_TAG, SOURCE_REPO, source)
    commit = run("git", "-C", source, "rev-parse", "HEAD", capture_output=True, text=True).stdout.strip()
    if commit != SOURCE_COMMIT:
        raise SystemExit(f"{SOURCE_TAG} is {commit}, expected {SOURCE_COMMIT}.")
    return source


def fetch_model():
    model = WORK / MODEL
    if not model.exists():
        with urllib.request.urlopen(MODEL_URL, timeout=120) as response, model.open("wb") as file:
            shutil.copyfileobj(response, file)
    if sha256(model) != MODEL_SHA256:
        model.unlink()
        raise SystemExit("The speech model does not have the expected SHA-256.")
    return model


def build(source, target):
    folder = WORK / f"cmake-{target}"
    run("cmake", "-S", source, "-B", folder, *flags(target))
    run("cmake", "--build", folder, "--config", "Release", "--target", "whisper-cli", "--parallel", os.cpu_count() or 2)
    name = "whisper-cli.exe" if target == "windows-x64" else "whisper-cli"
    found = [path for path in (folder / "bin").rglob(name) if path.is_file()]
    if len(found) != 1:
        raise SystemExit(f"Expected one {name}, found {len(found)}.")
    return found[0]


def check_program(folder, name, sample, target):
    """Run it exactly as the app does: beside the model, with the sound on stdin."""
    if target.startswith("mac"):
        wanted = "arm64" if target == "mac-arm64" else "x86_64"
        archs = run("lipo", "-archs", folder / name, capture_output=True, text=True).stdout.split()
        if archs != [wanted]:
            raise SystemExit(f"The program is built for {archs}, expected {wanted}.")
        run("codesign", "--verify", folder / name) if target == "mac-arm64" else None
        libraries = run("otool", "-L", folder / name, capture_output=True, text=True).stdout.splitlines()[1:]
        foreign = [line.strip() for line in libraries if not line.strip().startswith(("/usr/lib/", "/System/"))]
        if foreign:
            raise SystemExit(f"The program needs libraries other Macs do not have: {foreign}")
        import platform
        if target == "mac-arm64" and platform.machine() != "arm64":
            print("::warning::The Apple silicon program was built and inspected, but this machine cannot run it.")
            return
    started = time.time()
    result = subprocess.run(
        [str(folder / name), "-m", MODEL, "-f", "-", "-of", "text", "-nt", "-np", "-l", "en"],
        cwd=folder, input=sample.read_bytes(), capture_output=True, timeout=120,
    )
    text = " ".join(result.stdout.decode("utf-8").split())
    if result.returncode or "what you can do for your country" not in text.lower():
        raise SystemExit(f"Test dictation failed (exit {result.returncode}): {text!r}\n{result.stderr.decode(errors='replace')[-800:]}")
    print(f"Test dictation of an 11 second recording took {time.time() - started:.1f} s: {text}")


def pack(program, model, target):
    folder = WORK / f"files-{target}"
    shutil.rmtree(folder, ignore_errors=True)
    folder.mkdir(parents=True)
    shutil.copy2(program, folder / program.name)
    (folder / program.name).chmod(0o755)
    shutil.copy2(model, folder / MODEL)
    for name in ("whisper.cpp-LICENSE.txt", "openai-whisper-LICENSE.txt"):
        shutil.copy2(ROOT / "licenses" / name, folder / name)
    return folder


def archive(folder, target, repo):
    draft = WORK / f"{target}.tar.gz"
    with tarfile.open(draft, "w:gz") as tar:
        for file in sorted(folder.iterdir()):
            tar.add(file, arcname=file.name)
    digest = sha256(draft)
    remote = f"dictation/{target}/{digest}.tar.gz"
    entry = {
        "version": 1, "target": target, "url": f"https://huggingface.co/{repo}/resolve/main/{remote}",
        "sha256": digest, "size": draft.stat().st_size, "unpacked": sum(file.stat().st_size for file in folder.iterdir()),
    }
    return draft, remote, entry


def main():
    arguments = sys.argv[1:]
    target = arguments[0] if arguments else ""
    if TARGETS.get(target) != sys.platform or arguments[1:] not in ([], ["--upload"]):
        raise SystemExit(__doc__)
    repo = os.environ.get("CHEMEZ_ENGINE_REPO", "")
    if not repo:
        raise SystemExit("CHEMEZ_ENGINE_REPO is not set (owner/name of the Hugging Face model repo).")
    WORK.mkdir(parents=True, exist_ok=True)
    source, model = fetch_source(), fetch_model()
    program = build(source, target)
    folder = pack(program, model, target)
    check_program(folder, program.name, source / "samples/jfk.wav", target)
    file, remote, entry = archive(folder, target, repo)
    if arguments[1:]:
        # The same retrying upload and public download check as the chemistry engine.
        spec = importlib.util.spec_from_file_location("upload_engine", ROOT / "scripts/upload-engine.py")
        uploader = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(uploader)
        token = os.environ.get("HF_TOKEN", "").strip()
        if not token:
            raise SystemExit("HF_TOKEN is not set. It needs write access to the model repo.")
        os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
        os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
        from huggingface_hub import HfApi
        try:
            uploader.upload(HfApi(token=token), repo, file, remote, entry, "dictation")
            uploader.check_public(entry)
        except uploader.UploadError as error:
            raise SystemExit(f"Dictation upload: {error}") from None
    print("dictation-files entry: " + json.dumps({target: entry}))


if __name__ == "__main__":
    main()
