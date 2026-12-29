"""Real Windows CLIs with blank profiles, dummy credentials and only local test models.
Pass a packaged directory to validate the shipped Node runtime and server modules.
The Kimi check expects an unauthenticated profile. No user credentials are loaded.
"""

import argparse
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

root = Path(__file__).resolve().parents[1]
npm = Path(os.environ["APPDATA"]) / "npm"


class Stub(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        try:
            data = json.loads(body)
        except (ValueError, UnicodeError):
            data = {}
        stream = []
        ans = "测试已完成 TW-42"
        if "/chat/completions" in self.path:
            self.server.calls.append(data)
            msg = {
                "id": "chatcmpl-" + uuid.uuid4().hex,
                "model": data.get("model"),
                "object": "chat.completion.chunk",
                "created": int(time.time()),
            }
            stream = [
                dict(
                    msg,
                    choices=[
                        {
                            "index": 0,
                            "delta": {"role": "assistant", "content": ans},
                            "finish_reason": None,
                        }
                    ],
                ),
                dict(
                    msg,
                    choices=[{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
                ),
            ]
            result = dict(
                msg,
                object="chat.completion",
                choices=[
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": ans},
                        "finish_reason": "stop",
                    }
                ],
                usage={"prompt_tokens": 10, "completion_tokens": 5, "total_tokens": 15},
            )
            if not data.get("stream"):
                stream = []
        elif "countTokens" in self.path:
            result = {"totalTokens": 10}
        elif "GenerateContent" in self.path or "generateContent" in self.path:
            self.server.calls.append(data)
            result = {
                "candidates": [
                    {
                        "content": {"role": "model", "parts": [{"text": ans}]},
                        "finishReason": "STOP",
                        "index": 0,
                    }
                ],
                "usageMetadata": {
                    "promptTokenCount": 15,
                    "candidatesTokenCount": 6,
                    "totalTokenCount": 21,
                },
            }
            if "stream" in self.path:
                stream = [result]
        elif "/responses" in self.path:
            self.server.calls.append(data)
            i = "resp_tandem12"
            part = {"type": "output_text", "text": ans, "annotations": []}
            item = {
                "type": "message",
                "role": "assistant",
                "id": "msg_12345",
                "content": [part],
                "phase": "final_answer",
                "status": "completed",
            }
            resp = {
                "object": "response",
                "id": i,
                "created_at": int(time.time()),
                "model": data.get("model"),
                "status": "in_progress",
                "output": [],
            }
            stream = [
                {"type": "response.created", "response": resp},
                {
                    "type": "response.output_item.added",
                    "output_index": 0,
                    "item": dict(item, content=[], status="in_progress"),
                },
                {
                    "type": "response.content_part.added",
                    "output_index": 0,
                    "content_index": 0,
                    "item_id": item["id"],
                    "part": dict(part, text=""),
                },
                {
                    "type": "response.output_text.delta",
                    "output_index": 0,
                    "content_index": 0,
                    "item_id": item["id"],
                    "delta": ans,
                },
                {
                    "type": "response.output_text.done",
                    "output_index": 0,
                    "content_index": 0,
                    "item_id": item["id"],
                    "text": ans,
                },
                {
                    "type": "response.content_part.done",
                    "output_index": 0,
                    "content_index": 0,
                    "item_id": item["id"],
                    "part": part,
                },
                {"type": "response.output_item.done", "output_index": 0, "item": item},
                {
                    "type": "response.completed",
                    "response": dict(
                        resp,
                        status="completed",
                        output=[item],
                        usage={"input_tokens": 7, "output_tokens": 3, "total_tokens": 10},
                    ),
                },
            ]
        elif "count_tokens" in self.path:
            result = {"input_tokens": 10}
        elif "/messages" in self.path:
            self.server.calls.append(data)
            if getattr(self.server, "reject_claude", False):
                raw = json.dumps(
                    {
                        "type": "error",
                        "error": {
                            "type": "authentication_error",
                            "message": "Invalid API key PRIVATE-FIXTURE-KEY",
                        },
                    }
                ).encode()
                self.send_response(401)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            msg = {
                "type": "message",
                "id": "msg_" + uuid.uuid4().hex,
                "model": data.get("model"),
                "role": "assistant",
                "content": [],
                "stop_reason": None,
                "stop_sequence": None,
                "usage": {
                    "input_tokens": 22,
                    "output_tokens": 1,
                    "cache_creation_input_tokens": 0,
                    "cache_read_input_tokens": 0,
                },
            }
            stream = [
                {"type": "message_start", "message": msg},
                {
                    "type": "content_block_start",
                    "index": 0,
                    "content_block": {"type": "text", "text": ""},
                },
                {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": ans}},
                {"type": "content_block_stop", "index": 0},
                {
                    "type": "message_delta",
                    "delta": {"stop_reason": "end_turn", "stop_sequence": None},
                    "usage": {"output_tokens": 3},
                },
                {"type": "message_stop"},
            ]
            result = dict(msg, stop_reason="end_turn", content=[{"type": "text", "text": ans}])
            if not data.get("stream"):
                stream = []
        else:
            self.send_error(404)
            return
        raw = (
            "".join(
                ("event: " + x["type"] + "\n" if x.get("type") else "")
                + "data: "
                + json.dumps(x, ensure_ascii=False)
                + "\n\n"
                for x in stream
            ).encode()
            if stream
            else json.dumps(result, ensure_ascii=False).encode()
        )
        if stream and "/chat/completions" in self.path:
            raw += b"data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream" if stream else "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def new(home, node):
    http = ThreadingHTTPServer(("127.0.0.1", 0), Stub)
    http.calls = []
    threading.Thread(target=http.serve_forever, daemon=True).start()
    addr = "http://127.0.0.1:" + str(http.server_port)
    git = Path(os.environ["ProgramFiles"]) / "Git"
    env = {
        k: os.environ[k]
        for k in [
            "SystemRoot",
            "COMSPEC",
            "WINDIR",
            "PATHEXT",
            "PROCESSOR_ARCHITECTURE",
            "ProgramFiles",
            "ProgramFiles(x86)",
            "ProgramW6432",
            "NUMBER_OF_PROCESSORS",
        ]
        if k in os.environ
    }
    env.update(
        USERPROFILE=str(home),
        HOME=str(home),
        TEMP=str(home / "tmp"),
        TMP=str(home / "tmp"),
        APPDATA=str(home / "AppData/Roaming"),
        LOCALAPPDATA=str(home / "AppData/Local"),
        PATH=";".join(
            map(
                str,
                [
                    node.parent,
                    npm,
                    git / "cmd",
                    Path(env["SystemRoot"]) / "System32",
                    Path(env["SystemRoot"]) / "System32/WindowsPowerShell/v1.0",
                ],
            )
        ),
        TANDEM_ROOT=str(home / "project 测试"),
        TANDEM_PORT="0",
        TANDEM_WINDOW_CHILD="1",
        TANDEM_AGENT_HOME=str(home),
        CODEX_HOME=str(home / ".codex"),
        CLAUDE_CONFIG_DIR=str(home / ".claude"),
        HTTP_PROXY="http://127.0.0.1:1",
        HTTPS_PROXY="http://127.0.0.1:1",
        NO_PROXY="127.0.0.1,localhost",
        ANTHROPIC_API_KEY="sk-ant-synthetic-for-tests",
        ANTHROPIC_BASE_URL=addr,
        DISABLE_AUTOUPDATER="1",
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
        DISABLE_TELEMETRY="1",
        TANDEM_TEST_KEY="SYNTHETIC",
    )
    for d in ["APPDATA", "LOCALAPPDATA", "TEMP", "TANDEM_ROOT", "CODEX_HOME", "CLAUDE_CONFIG_DIR"]:
        Path(env[d]).mkdir(exist_ok=True, parents=True)
    (home / ".codex/config.toml").write_text(
        f'''model_provider = "fixture"
model = "gpt-6.3-astra"
model_reasoning_effort = "ultra"
[model_providers.fixture]
name = "Fixture"
base_url = "{addr}/v1"
wire_api = "responses"
env_key = "TANDEM_TEST_KEY"
request_max_retries = 0
stream_max_retries = 0
supports_websockets = false
''',
        encoding="utf-8",
    )
    return http, env


def settings(home, http, env):
    addr = "http://127.0.0.1:" + str(http.server_port)
    env["PATH"] += ";" + str(Path(os.environ["USERPROFILE"]) / ".kimi-code" / "bin")
    env.update(
        KIMI_HOME=str(home / ".kimi"),
        KIMI_SHARE_DIR=str(home / ".kimi"),
        XDG_CONFIG_HOME=str(home / ".config"),
        XDG_DATA_HOME=str(home / ".local/share"),
        XDG_STATE_HOME=str(home / ".local/state"),
        XDG_CACHE_HOME=str(home / ".cache"),
        OPENCODE_DISABLE_AUTOUPDATE="1",
        OPENCODE_DISABLE_MODELS_FETCH="1",
        OPENCODE_DISABLE_DEFAULT_PLUGINS="1",
        OPENCODE_DISABLE_SHARE="1",
        OPENCODE_DISABLE_LSP_DOWNLOAD="1",
        GEMINI_CLI_NO_RELAUNCH="1",
        GEMINI_CLI_NO_AUTO_UPDATE="1",
        NO_COLOR="1",
        CI="true",
        DSH_HOME=str(home / ".dsh"),
        DEEPSEEK_API_KEY="sk-" + "0" * 32,
        DEEPSEEK_BASE_URL=addr,
        DEEPSEEK_API_BASE=addr + "/v1",
    )
    env.update(
        GEMINI_API_KEY="TANDEM-TEST-KEY-DUMMY",
        GEMINI_API_BASE_URL=addr,
        GOOGLE_GEMINI_BASE_URL=addr,
        GEMINI_API_ENDPOINT=addr,
        GOOGLE_API_BASE_URL=addr,
        GOOGLE_GENAI_USE_VERTEXAI="false",
        GEMINI_MODEL="gemini-2.5-flash",
        OPENCODE_CONFIG_CONTENT=json.dumps(
            {
                "provider": {
                    "tandemtest": {
                        "npm": "@ai-sdk/openai-compatible",
                        "name": "TandemFixture",
                        "options": {"baseURL": addr + "/v1", "apiKey": "sk-test-loopback-only"},
                        "models": {
                            "tandem-mock": {
                                "name": "Tandem Mock",
                                "limit": {"context": 128000, "output": 4096},
                            }
                        },
                    }
                },
                "model": "tandemtest/tandem-mock",
                "small_model": "tandemtest/tandem-mock",
                "enabled_providers": ["tandemtest"],
                "share": "disabled",
                "autoupdate": False,
            }
        ),
    )
    (home / ".gemini").mkdir()
    (home / ".gemini/settings.json").write_text(
        json.dumps(
            {
                "security": {"auth": {"selectedType": "gemini-api-key"}},
                "general": {"enableAutoUpdate": False},
                "telemetry": {"enabled": False},
            }
        ),
        encoding="utf-8",
    )
    (home / ".kimi-code").mkdir()
    (home / ".kimi-code/config.toml").write_text(
        f'''default_model = "fixture"
[models.fixture]
provider = "loopback"
model = "tandem-kimi"
max_context_size = 128000
[providers.loopback]
type = "openai"
base_url = "{addr}/v1"
api_key = "sk-test-loopback-only"
''',
        encoding="utf-8",
    )


def exercise(package, node, agent):
    with tempfile.TemporaryDirectory(dir=root / ".tmp", prefix="test-" + agent + "-") as temp:
        home = Path(temp)
        http, env = new(home, node)
        try:
            settings(home, http, env)
            cmd = [str(node), str(root / "tests" / "installed_agents.mjs"), agent]
            proc = subprocess.run(
                cmd,
                check=False,
                cwd=package,
                env=env,
                capture_output=True,
                encoding="utf-8",
                errors="replace",
                timeout=255,
                creationflags=subprocess.CREATE_NO_WINDOW,
            )
            if proc.returncode:
                print("FAILED", agent, proc.stderr[:900], flush=True)
                raise AssertionError("Integration failed for " + agent)
            calls = [json.dumps(item, ensure_ascii=False) for item in http.calls]
            assert not any("NEVER_SEND_THIS" in s for s in calls)
            if agent == "kimi":
                assert not calls
            else:
                assert any(agent + "-首轮" in s for s in calls)
                assert any(agent + "-续聊" in s for s in calls)
                if agent in ("codex", "claude", "dsh"):
                    assert len(calls) == 2, len(calls)
            print(proc.stdout.strip(), flush=True)
        finally:
            http.shutdown()
            http.server_close()


if __name__ == "__main__":
    (root / ".tmp").mkdir(exist_ok=True)
    all_agents = ["codex", "claude", "gemini", "opencode", "kimi", "dsh"]
    parser = argparse.ArgumentParser()
    parser.add_argument("directory", type=Path, default=root, nargs="?")
    parser.add_argument("--agents", choices=all_agents, nargs="+", default=all_agents)
    args = parser.parse_args()
    package = args.directory.resolve()
    node = Path(shutil.which("node.exe")) if package == root else package / "node.exe"
    assert node.is_file()
    with ThreadPoolExecutor(max_workers=2) as pool:
        jobs = [pool.submit(exercise, package, node, agent) for agent in args.agents]
        for job in jobs:
            job.result()
