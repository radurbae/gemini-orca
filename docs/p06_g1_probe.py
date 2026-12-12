"""Revision 5 G1 live Gemini transport probe. Never executes model actions."""
import hashlib
import json
from pathlib import Path
import subprocess
import time


ORCA = "/Applications/Orca.app/Contents/Resources/bin/orca"
PAGE = "f5f4ff87-28cc-4db0-961b-69a8e2dfc616"
OUT = Path(__file__).parent / "fixtures/p06/g1-real-actions.json"
OUT.parent.mkdir(parents=True, exist_ok=True)


def cli(*args):
    result = subprocess.run([ORCA, *args, "--json"], capture_output=True, text=True, timeout=30)
    obj = json.loads(result.stdout)
    if result.returncode or not obj.get("ok"):
        raise RuntimeError(json.dumps(obj.get("error", obj)))
    return obj["result"]


def observe(url):
    expression = (
        "JSON.stringify({url:location.href,"
        "responses:Array.from(document.querySelectorAll('model-response-content')).map(e=>({"
        "code:Array.from(e.querySelectorAll('pre code')).map(c=>c.textContent),text:e.textContent})),"
        "busy:Array.from(document.querySelectorAll('button')).some(e=>/stop response|stop generating/i.test(e.getAttribute('aria-label')||'')),"
        "composer:document.querySelector('[role=\"textbox\"][contenteditable]')?.textContent})"
    )
    state = json.loads(cli("eval", "--page", PAGE, "--expect-url", url, "--expression", expression)["result"])
    return state


def action_for_turn(turn):
    if turn <= 5:
        return {
            "operation": "create_tasks",
            "tasks": [{"key": f"g1-task-{turn}", "spec": "Read-only G1 transport fixture", "allowedFiles": []}],
        }
    if turn <= 10:
        return {"operation": "read_worker", "dispatchId": f"ctx_g1_{turn}"}
    if turn <= 15:
        return {"operation": "ask_user", "question": f"G1 transport question {turn}"}
    return {"operation": "finish", "summary": f"G1 finish transport turn {turn}"}


def canonical(value):
    if isinstance(value, list):
        return "[" + ",".join(canonical(item) for item in value) + "]"
    if isinstance(value, dict):
        return "{" + ",".join(
            json.dumps(key, ensure_ascii=False) + ":" + canonical(value[key])
            for key in sorted(value)
        ) + "}"
    return json.dumps(value, ensure_ascii=False)


def main():
    tab = cli("tab", "current")
    url = tab["tab"]["url"]
    rows = json.loads(OUT.read_text()) if OUT.exists() else []
    if rows:
        raise RuntimeError("G1 result already exists; no append or resend")

    for turn in range(1, 21):
        before = observe(url)
        if before["busy"] or (before["composer"] or "").strip():
            raise RuntimeError("Busy response or user draft; probe paused")
        action = action_for_turn(turn)
        actions = [action]
        request_id = f"g1-{turn:02d}"
        envelope = {
            "protocolVersion": 2,
            "sessionId": "p06-g1-real-actions",
            "turnId": turn,
            "requestId": request_id,
            "actionCount": 1,
            "actions": actions,
        }
        code = canonical(envelope)
        prompt = (
            "G1 validation probe. Do not execute actions. Return exactly one JSON code block "
            f"containing this exact envelope: {code}. Then one line: "
            f"END-ENVELOPE {request_id} 1. No other prose."
        )

        snap = cli("snapshot", "--page", PAGE, "--interactive")
        editor = next(
            key for key, value in snap["refs"].items()
            if value["role"] == "textbox" and value["name"] == "Enter a prompt for Gemini"
        )
        cli("fill", "--page", PAGE, "--expect-url", url, "--element", f"@{editor}", "--value", prompt)
        filled = observe(url)
        if filled["composer"] != prompt:
            raise RuntimeError("Composer verification failed")

        snap = cli("snapshot", "--page", PAGE, "--interactive")
        send = next(key for key, value in snap["refs"].items() if value["name"] == "Send message")
        cli("click", "--page", PAGE, "--expect-url", url, "--element", f"@{send}")

        deadline = time.monotonic() + 180
        last = None
        stable = 0
        while time.monotonic() < deadline:
            state = observe(url)
            if len(state["responses"]) > len(before["responses"]) + 1:
                raise RuntimeError("Unexpected extra response")
            response = state["responses"][-1] if state["responses"] else None
            complete = (
                len(state["responses"]) == len(before["responses"]) + 1
                and response
                and response["code"]
                and f"END-ENVELOPE {request_id} 1" in response["text"]
                and not state["busy"]
            )
            stable = stable + 1 if complete and response == last else 0
            if stable >= 2:
                parsed = json.loads(response["code"][0])
                canonical_actions = canonical(parsed["actions"])
                local_hash = hashlib.sha256(canonical_actions.encode("utf-8")).hexdigest()
                row = {
                    "turn": turn,
                    "actionType": action["operation"],
                    "jsonValid": True,
                    "turnMatches": parsed["turnId"] == turn,
                    "requestMatches": parsed["requestId"] == request_id,
                    "actionCountMatches": parsed["actionCount"] == len(parsed["actions"]),
                    "actionsExecuted": 0,
                    "localHashComputed": local_hash,
                }
                rows.append(row)
                OUT.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
                print(json.dumps(row), flush=True)
                break
            last = response
            time.sleep(1)
        else:
            raise RuntimeError("Completion unproven; no resend")


if __name__ == "__main__":
    main()
