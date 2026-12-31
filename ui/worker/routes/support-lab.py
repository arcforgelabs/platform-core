"""Synthetic local tests only. One disposable OpenClaw agent per invocation."""
import http.client
import http.server
import json
import os
from pathlib import Path
import re
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading

MODEL = "muse-glimmer-1.5:30b-q4_K"
AGENT = "support-lab"
CONFIG = {
    "agents": {
        "defaults": {"systemAgent": {"agentId": AGENT}, "skipBootstrap": True},
        "ownership": "explicit",
        "entries": {AGENT: {"name": "Support Lab"}},
    },
    "tools": {"deny": ["*"]},
    "plugins": {"slots": {"memory": "none"}},
}


class Model(http.server.BaseHTTPRequestHandler):
    """Only forward the local model API. Retain prompts in RAM for test assertions."""
    def log_message(self, *args):
        pass

    def do_GET(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        data = json.loads(body or b"{}")
        if (self.path not in ("/api/tags", "/api/show", "/api/chat", "/api/version")
                or data.get("model", MODEL) != MODEL
                or self.headers.get("Transfer-Encoding")):
            self.send_error(403)
            return
        if self.path == "/api/chat":
            # OpenClaw can still advertise dispatcher controls under deny-all.
            if (self.server.prompts or re.findall(r"LAB-[0-9]{6}", json.dumps(data)) != self.server.codes):
                self.send_error(403)
                return
            data.pop("tools", None)
            body = json.dumps(data).encode()
            self.server.prompts.append(data["messages"])
        conn = http.client.HTTPConnection("127.0.0.1", 11434, timeout=85)
        try:
            conn.request(self.command, self.path, body, {"Content-Type": "application/json"})
            response = conn.getresponse()
            result = response.read()
            self.send_response(response.status)
            self.send_header("Content-Type", response.getheader("Content-Type"))
            self.send_header("Content-Length", str(len(result)))
            self.end_headers()
            self.wfile.write(result)
        finally:
            conn.close()

    do_POST = do_GET


class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.socket(socket.AF_UNIX) as upstream:
            upstream.connect("/model.sock")
            def send():
                try:
                    while data := self.request.recv(65536):
                        upstream.sendall(data)
                except OSError:
                    pass
            threading.Thread(target=send, daemon=True).start()
            while data := upstream.recv(65536):
                self.request.sendall(data)


def inside():
    with socketserver.ThreadingTCPServer(("127.0.0.1", 11434), Relay) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return subprocess.call([
            "/bun", "/node_modules/openclaw/openclaw.mjs", "agent", "exec",
            "--isolated", "--code-mode", "direct", "--config-override", json.dumps(CONFIG),
            "--cwd", "/work", "--model", "ollama/" + MODEL, "--thinking", "off",
            "--timeout", "80", "--json", "--message-file", "-"
        ])


def run():
    package = Path.home() / ".local"
    modules = package / "share/arcforge-openclaw/package/node_modules"
    bun = package / "bin/bun"
    if os.environ.get("SUPPORT_LAB_PACKAGED") == "1":
        modules = Path.home() / ".cache/arc-support-deps/node_modules"
        bun = modules / "@oven/bun-linux-x64/bin/bun"
    with tempfile.TemporaryDirectory() as tmp:
        endpoint = tmp + "/model.sock"
        with socketserver.ThreadingUnixStreamServer(endpoint, Model) as server:
            articles = sys.argv[1:] == ["articles"] and os.environ.get("SUPPORT_LAB_PACKAGED") == "1"
            prompt = sys.stdin.buffer.read(150000 if articles else 1024)
            server.codes = re.findall(r"LAB-[0-9]{6}", prompt.decode())
            if not articles and len(server.codes) != 1:
                return 1
            server.prompts = []
            threading.Thread(target=server.serve_forever, daemon=True).start()
            result = subprocess.run([
                "bwrap", "--unshare-all", "--hostname", "support-lab", "--die-with-parent", "--new-session",
                "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib",
                "--symlink", "usr/lib64", "/lib64", "--proc", "/proc", "--dev", "/dev",
                "--ro-bind", str(bun), "/bun",
                "--ro-bind", str(modules), "/node_modules",
                "--ro-bind", endpoint, "/model.sock", "--ro-bind", os.path.abspath(__file__), "/lab.py",
                "--tmpfs", "/tmp", "--dir", "/work", "--chdir", "/work",
                "--clearenv", "--setenv", "HOME", "/work", "--setenv", "PATH", "/usr/bin:/bin",
                "--setenv", "OLLAMA_API_KEY", "local", "/usr/bin/python3", "-I", "/lab.py", "inside"
            ], input=prompt, capture_output=True, timeout=100)
            if result.returncode:
                print("Isolated Support Lab execution failed", file=sys.stderr)
                return 1
            print(json.dumps({"result": json.loads(result.stdout), "prompts": server.prompts}))
    return 0


if __name__ == "__main__":
    sys.exit(inside() if sys.argv[1:] == ["inside"] else run())
