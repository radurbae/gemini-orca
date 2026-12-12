"""Sanitized P0.5 Gemini transport and revised-envelope probe."""
import hashlib
import json
from pathlib import Path
import subprocess
import time


ORCA = "/Applications/Orca.app/Contents/Resources/bin/orca"
PAGE = "f5f4ff87-28cc-4db0-961b-69a8e2dfc616"
URL = "https://gemini.google.com/app"
OUT = Path(__file__).parent / "fixtures/p05/gemini-turns.json"
OUT.parent.mkdir(parents=True, exist_ok=True)


def cli(*args):
    result = subprocess.run([ORCA, *args, "--json"], capture_output=True, text=True, timeout=30)
    obj = json.loads(result.stdout)
    if result.returncode or not obj.get("ok"):
        raise RuntimeError(json.dumps(obj.get("error", obj)))
    return obj["result"]


def observe():
    expression = (
        "JSON.stringify({url:location.href,"
        "responses:Array.from(document.querySelectorAll('model-response-content')).map(e=>({"
        "code:Array.from(e.querySelectorAll('pre code')).map(c=>c.textContent),text:e.textContent})),"
        "busy:Array.from(document.querySelectorAll('button')).some(e=>/stop response|stop generating/i.test(e.getAttribute('aria-label')||'')),"
        "composer:document.querySelector('[role=\"textbox\"][contenteditable]')?.textContent,"
        "active:(document.visibilityState==='visible'&&!document.hidden)})"
    )
    return json.loads(cli("eval", "--page", PAGE, "--expression", expression)["result"])


def envelope(turn):
    session_id = "p05-gemini-orca"
    request_id = f"p05-{turn:02d}"
    actions = []
    if turn in (5, 10, 15):
        operation = "create_tasks" if turn == 5 else ("read_worker" if turn == 10 else "ask_user")
        actions = [{"operation": operation, "turn": turn}]
    elif turn == 20:
        actions = [{"operation": "finish", "summary": "P0.5 revised action-envelope transport passed"}]
    payload = {
        "protocolVersion": 2,
        "sessionId": session_id,
        "turnId": turn,
        "requestId": request_id,
        "actionCount": len(actions),
        "actions": actions,
    }
    canonical = json.dumps(actions, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    digest = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    payload["canonicalActionsHash"] = digest
    return payload, request_id


def save(rows):
    temp = OUT.with_suffix(".tmp")
    temp.write_text(json.dumps(rows, ensure_ascii=False, indent=2) + "\n")
    temp.replace(OUT)


def record(turn, state, rows):
    response = state["responses"][-1]
    payload, request_id = envelope(turn)
    row = {
        "turn": turn,
        "responseCount": len(state["responses"]),
        "promptBytes": 0,
        "actionsExecuted": 0,
        "jsonValid": False,
        "turnMatches": False,
        "actionCountMatches": False,
        "localHashMatches": False,
        "sentinelMatches": False,
    }
    try:
        parsed = json.loads(response["code"][0])
        row["jsonValid"] = True
        row["turnMatches"] = parsed.get("turnId") == turn
        row["actionCountMatches"] = parsed.get("actionCount") == len(parsed.get("actions", []))
        canonical = json.dumps(
            parsed.get("actions", []),
            ensure_ascii=False,
            separators=(",", ":"),
            sort_keys=True,
        )
        row["localHashMatches"] = parsed.get("canonicalActionsHash") == hashlib.sha256(
            canonical.encode("utf-8")
        ).hexdigest()
        row["sentinelMatches"] = (
            f"END-ENVELOPE {parsed.get('requestId')} {parsed.get('actionCount')}"
            in response["text"]
        )
    except (ValueError, KeyError, IndexError, TypeError) as error:
        row["validationError"] = str(error)
    rows.append(row)
    save(rows)


def main():
    rows = json.loads(OUT.read_text()) if OUT.exists() else []
    if rows:
        raise RuntimeError("A P0.5 result file already exists; do not append or resend automatically")
    for turn in range(len(rows) + 1, 21):
        global URL
        before = observe()
        if before["busy"] or (before["composer"] or "").strip():
            raise RuntimeError("Busy response or user draft; P0.5 probe paused")

        payload, request_id = envelope(turn)
        payload_text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        prompt = (
            "P0.5 transport probe. Do not execute actions. Return exactly one JSON code block "
            f"with this exact envelope: {payload_text}. Then one line: "
            f"END-ENVELOPE {request_id} {payload['actionCount']}. "
            "No other prose. The bridge computes the hash locally."
        )
        if turn == 20:
            prompt += " Return a finish action with the supplied P0.5 summary."

        snap = cli("snapshot", "--page", PAGE, "--interactive")
        editor = next(
            key
            for key, value in snap["refs"].items()
            if value["role"] == "textbox"
            and value["name"] == "Enter a prompt for Gemini"
        )
        cli(
            "fill",
            "--page",
            PAGE,
            "--expect-url",
            URL,
            "--element",
            f"@{editor}",
            "--value",
            prompt,
        )
        after_fill = observe()
        if after_fill["composer"] != prompt:
            raise RuntimeError("Composer verification failed")

        snap = cli("snapshot", "--page", PAGE, "--interactive")
        send = next(
            key
            for key, value in snap["refs"].items()
            if value["name"] in ("Send message", "Submit")
        )
        cli("click", "--page", PAGE, "--expect-url", URL, "--element", f"@{send}")

        deadline = time.monotonic() + 180
        last = None
        stable = 0
        while time.monotonic() < deadline:
            state = observe()
            if len(state["responses"]) > len(before["responses"]) + 1:
                raise RuntimeError("Unexpected extra response")
            response = state["responses"][-1] if state["responses"] else None
            complete = (
                len(state["responses"]) == len(before["responses"]) + 1
                and response
                and response["code"]
                and f"END-ENVELOPE {request_id} {payload['actionCount']}" in response["text"]
                and not state["busy"]
            )
            stable = stable + 1 if complete and response == last else 0
            if stable >= 2:
                URL = state["url"]
                record(turn, state, rows)
                print(json.dumps(rows[-1]), flush=True)
                break
            last = response
            time.sleep(1)
        else:
            raise RuntimeError("Completion unproven; no resend")


if __name__ == "__main__":
    main()
