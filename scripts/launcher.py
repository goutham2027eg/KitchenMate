import argparse
import os
import shutil
import signal
import socket
import subprocess
import sys
import urllib.parse
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = ROOT_DIR / "food project" if (ROOT_DIR / "food project").is_dir() else ROOT_DIR


def _is_ollama_running(url: str = "http://127.0.0.1:11434/api/tags") -> bool:
    try:
        with urllib.request.urlopen(url, timeout=0.8) as resp:
            return resp.status == 200
    except Exception:
        return False


def _read_env_flag(env_path: Path, key: str, default: str = "") -> str:
    if not env_path.exists():
        return default
    try:
        for raw_line in env_path.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() == key:
                return v.strip().strip('"').strip("'")
    except Exception:
        pass
    return default


def _maybe_start_ollama(env_path: Path):
    enabled = _read_env_flag(env_path, "LOCAL_LLM_ENABLED", "true").lower()
    if enabled == "false":
        return None
    if _is_ollama_running():
        return None
    ollama_bin = shutil.which("ollama")
    if not ollama_bin:
        return None
    try:
        proc = subprocess.Popen(
            [ollama_bin, "serve"],
            cwd=str(PROJECT_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print("[Launcher] Started local Ollama runtime (port 11434).")
        return proc
    except Exception:
        return None


def _is_port_open(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), timeout=0.6):
            return True
    except OSError:
        return False


def _find_mailpit_binary() -> str | None:
    found = shutil.which("mailpit")
    if found:
        return found
    if os.name == "nt":
        local_app = Path(os.environ.get("LOCALAPPDATA", ""))
        link_bin = local_app / "Microsoft" / "WinGet" / "Links" / "mailpit.exe"
        if link_bin.exists():
            return str(link_bin)
        pkg_root = local_app / "Microsoft" / "WinGet" / "Packages"
        if pkg_root.is_dir():
            for match in pkg_root.glob("axllent.mailpit*/mailpit.exe"):
                if match.is_file():
                    return str(match)
    return None


def _maybe_start_mailpit(env_path: Path):
    provider = _read_env_flag(env_path, "EMAIL_PROVIDER", "").lower()
    if provider not in ("mailpit", "smtp"):
        return None
    if provider == "smtp" and _read_env_flag(env_path, "SMTP_PORT", "587") != "1025":
        return None
    smtp_host = _read_env_flag(env_path, "SMTP_HOST", "127.0.0.1") or "127.0.0.1"
    smtp_port = int(_read_env_flag(env_path, "SMTP_PORT", "1025") or 1025)
    if smtp_host not in ("127.0.0.1", "localhost"):
        return None
    if _is_port_open(smtp_host, smtp_port):
        print(f"[Launcher] Mailpit SMTP already listening at {smtp_host}:{smtp_port}.")
        return None
    mailpit_bin = _find_mailpit_binary()
    if not mailpit_bin:
        print("[Launcher] Note: EMAIL_PROVIDER=mailpit configured but mailpit binary was not found in PATH.")
        return None
    try:
        proc = subprocess.Popen(
            [mailpit_bin, "--smtp", f"{smtp_host}:{smtp_port}", "--listen", f"{smtp_host}:8025"],
            cwd=str(PROJECT_DIR),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print(f"[Launcher] Started local Mailpit SMTP ({smtp_host}:{smtp_port}) + Web UI (http://{smtp_host}:8025).")
        return proc
    except Exception as exc:
        print(f"[Launcher] Could not start Mailpit: {exc}")
        return None


def _maybe_start_omnivoice(env_path: Path, preload: bool = False):
    raw_url = _read_env_flag(env_path, "OMNIVOICE_API_URL", "")
    if not raw_url:
        return None
    parsed = urllib.parse.urlparse(raw_url)
    host = (parsed.hostname or "").lower()
    if host not in ("127.0.0.1", "localhost"):
        return None
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    if _is_port_open(host, port):
        print(f"[Launcher] OmniVoice API already listening at {host}:{port}.")
        return None

    omni_dir = Path(_read_env_flag(env_path, "OMNIVOICE_DIR", r"D:\OmniVoice"))
    omni_py = omni_dir / ".venv" / ("Scripts" if os.name == "nt" else "bin") / ("python.exe" if os.name == "nt" else "python")
    omni_server = omni_dir / "api_server.py"
    if not omni_py.is_file() or not omni_server.is_file():
        print(f"[Launcher] Note: OmniVoice not found at {omni_dir}; Maya will fall back to browser speech.")
        return None

    child_env = os.environ.copy()
    child_env.setdefault("HF_HOME", str(omni_dir / ".hf-cache"))
    child_env["OMNIVOICE_HOST"] = "127.0.0.1"
    child_env["OMNIVOICE_PORT"] = str(port)
    child_env.setdefault("OMNIVOICE_NUM_STEP", "16")
    if preload:
        child_env["OMNIVOICE_PRELOAD"] = "1"
    try:
        proc = subprocess.Popen(
            [str(omni_py), str(omni_server)],
            cwd=str(omni_dir),
            env=child_env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        print(f"[Launcher] Started local OmniVoice API server (http://127.0.0.1:{port}).")
        return proc
    except Exception as exc:
        print(f"[Launcher] Could not start OmniVoice: {exc}")
        return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Kitchen Mate v2 Unified Launcher")
    parser.add_argument("--dev", action="store_true", help="Run TypeScript entry directly via tsx")
    parser.add_argument("--build", action="store_true", help="Force rebuild before starting dist/server.js")
    parser.add_argument("--no-ollama", action="store_true", help="Skip auto-starting local Ollama daemon")
    parser.add_argument("--no-omnivoice", action="store_true", help="Skip auto-starting local OmniVoice API server")
    parser.add_argument("--preload-omnivoice", action="store_true", help="Download and load OmniVoice weights on startup")
    args = parser.parse_args()

    if not PROJECT_DIR.is_dir():
        print(f"[Launcher] Error: application directory not found: {PROJECT_DIR}", file=sys.stderr)
        return 1

    node_bin = shutil.which("node")
    npm_bin = shutil.which("npm.cmd") or shutil.which("npm")
    if not node_bin:
        print("[Launcher] Error: Node.js executable not found in PATH.", file=sys.stderr)
        return 1

    env_path = PROJECT_DIR / ".env"
    dist_entry = PROJECT_DIR / "dist" / "server.js"
    ts_entry = PROJECT_DIR / "server.ts"

    if not ts_entry.exists():
        print(f"[Launcher] Error: server.ts not found in {PROJECT_DIR}", file=sys.stderr)
        return 1

    ollama_proc = None if args.no_ollama else _maybe_start_ollama(env_path)
    mailpit_proc = _maybe_start_mailpit(env_path)
    omnivoice_proc = None if args.no_omnivoice else _maybe_start_omnivoice(env_path, preload=args.preload_omnivoice)

    if args.build or (not args.dev and not dist_entry.exists()):
        if not npm_bin:
            print("[Launcher] Error: npm executable not found in PATH for build.", file=sys.stderr)
            return 1
        print("[Launcher] Building Kitchen Mate (npm run build)...")
        build_res = subprocess.run([npm_bin, "run", "build"], cwd=str(PROJECT_DIR))
        if build_res.returncode != 0:
            if ollama_proc is not None:
                ollama_proc.terminate()
            if mailpit_proc is not None:
                mailpit_proc.terminate()
            if omnivoice_proc is not None:
                omnivoice_proc.terminate()
            return build_res.returncode

    env_args = [f"--env-file={env_path}"] if env_path.exists() else []
    if args.dev or not dist_entry.exists():
        tsx_local = PROJECT_DIR / "node_modules" / ".bin" / ("tsx.cmd" if os.name == "nt" else "tsx")
        if tsx_local.exists():
            cmd = [str(tsx_local), *env_args, str(ts_entry)]
        else:
            cmd = [node_bin, *env_args, "--import", "tsx", str(ts_entry)]
    else:
        cmd = [node_bin, *env_args, str(dist_entry)]

    print(f"[Launcher] Starting Kitchen Mate from {PROJECT_DIR}...")
    server_proc = subprocess.Popen(cmd, cwd=str(PROJECT_DIR))

    def _shutdown(_signum=None, _frame=None):
        if server_proc.poll() is None:
            server_proc.terminate()
        if ollama_proc is not None and ollama_proc.poll() is None:
            ollama_proc.terminate()
        if mailpit_proc is not None and mailpit_proc.poll() is None:
            mailpit_proc.terminate()
        if omnivoice_proc is not None and omnivoice_proc.poll() is None:
            omnivoice_proc.terminate()

    signal.signal(signal.SIGINT, _shutdown)
    signal.signal(signal.SIGTERM, _shutdown)

    try:
        return server_proc.wait()
    except KeyboardInterrupt:
        _shutdown()
        return 0
    finally:
        if ollama_proc is not None and ollama_proc.poll() is None:
            ollama_proc.terminate()
        if mailpit_proc is not None and mailpit_proc.poll() is None:
            mailpit_proc.terminate()
        if omnivoice_proc is not None and omnivoice_proc.poll() is None:
            omnivoice_proc.terminate()


if __name__ == "__main__":
    raise SystemExit(main())
