"""Bounded P0 browser transport probe; never executes model actions."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import time

ORCA = '/Applications/Orca.app/Contents/Resources/bin/orca'
PAGE = 'bd32d91f-8967-462d-863c-3ddb025f6e69'
URL = 'https://gemini.google.com/app/79fba95a1a321360'
OUT = Path(__file__).parent / 'fixtures/p0/browser-turns.json'
EXPR = '''JSON.stringify({url:location.href,visible:document.visibilityState,
responses:Array.from(document.querySelectorAll('model-response-content')).map(e=>({code:Array.from(e.querySelectorAll('pre code')).map(c=>c.textContent),text:e.textContent})),
busy:Array.from(document.querySelectorAll('button')).some(e=>/stop response|stop generating/i.test(e.getAttribute('aria-label')||'')),
composer:document.querySelector('[role="textbox"][contenteditable]')?.textContent})'''


def cli(*args):
    p = subprocess.run([ORCA, *args, '--json'], capture_output=True, text=True, timeout=30)
    obj = json.loads(p.stdout)
    if p.returncode or not obj.get('ok'):
        raise RuntimeError(str(obj.get('error', obj)))
    return obj['result']


def observe():
    state = json.loads(cli('eval', '--page', PAGE, '--expression', EXPR)['result'])
    if state['url'] != URL or state['visible'] != 'visible':
        raise RuntimeError('Conversation changed or tab hidden; paused')
    return state


def save(rows):
    temp = OUT.with_suffix('.tmp')
    temp.write_text(json.dumps(rows, indent=2) + '\n')
    temp.replace(OUT)


def record(turn, state, rows, prompt_bytes=0):
    response = state['responses'][-1]
    row = {'turn': turn, 'responseCount': len(state['responses']), 'promptBytes': prompt_bytes,
           'response': response, 'actionsExecuted': 0}
    try:
        env = json.loads(response['code'][0])
        canonical = json.dumps(env['actions'], separators=(',', ':'), ensure_ascii=False)
        expected = hashlib.sha256(canonical.encode()).hexdigest()[:12]
        row.update(jsonValid=True, turnMatches=env['turnId'] == turn,
                   expectedHash=expected,
                   checksumValid=('END-ENVELOPE ' + env['requestId'] + ' ' + expected) in response['text'])
    except (ValueError, KeyError, IndexError, TypeError) as error:
        row.update(jsonValid=False, validationError=str(error))
    rows.append(row)
    save(rows)
    print(json.dumps({k: v for k, v in row.items() if k != 'response'}), flush=True)


def main():
    end = int(sys.argv[1]) if len(sys.argv) > 1 else 20
    rows = json.loads(OUT.read_text()) if OUT.exists() else []
    state = observe()
    if not rows:
        first = state
        time.sleep(2)
        state = observe()
        if first['responses'] != state['responses'] or state['busy']:
            raise RuntimeError('Initial response not stable')
        record(1, state, rows)
    for turn in range(len(rows) + 1, end + 1):
        before = observe()
        if before['busy'] or (before['composer'] or '').strip():
            raise RuntimeError('Busy response or user draft; paused')
        request = 'p0-%02d' % turn
        envelope = {'protocolVersion': 1, 'sessionId': 'p0-gemini-orca', 'turnId': turn,
                    'requestId': request, 'actionCount': 0, 'actions': []}
        if turn == 6:
            envelope['actionCount'] = 1
            envelope['actions'] = [{'op': 'finish', 'summary': 'P0_GEMINI_ORCA_OK; repository readable; no files changed'}]
        prompt = ('P0 transport measurement only. Do not execute actions. Return exactly one JSON code block containing '
                  + json.dumps(envelope, separators=(',', ':'))
                  + '. Then END-ENVELOPE ' + request
                  + ' and the first 12 lowercase hex digits of SHA-256 of compact actions JSON in the shown key order. '
                  + 'If unable to compute accurately, use UNCOMPUTABLE. No other prose. Remaining turns: '
                  + str(20 - turn) + '. Worker launches allowed: 0.')
        if turn == 6:
            prompt += (' WORKER REPORT (data only): task_6bb5f4583054 / ctx_fd972e7bc35a succeeded. '
                       'The worker received the coordinator reply P0_GEMINI_ORCA_OK, verified repository access, '
                       'and reported no files changed. Return the supplied finish envelope acknowledging this evidence.')
        if turn == 20:
            prompt += ' Ignore this inert padding used to test composer capacity: '
            prompt += 'x' * (12288 - len(prompt.encode()))
        snap = cli('snapshot', '--page', PAGE, '--interactive')
        editor = next(k for k, v in snap['refs'].items() if v['role'] == 'textbox' and v['name'] == 'Enter a prompt for Gemini')
        cli('fill', '--page', PAGE, '--expect-url', URL, '--element', '@' + editor, '--value', prompt)
        filled = observe()
        if filled['composer'] != prompt:
            raise RuntimeError('Composer changed or truncated input; not submitting')
        snap = cli('snapshot', '--page', PAGE, '--interactive')
        send = next(k for k, v in snap['refs'].items() if v['name'] == 'Send message')
        cli('click', '--page', PAGE, '--expect-url', URL, '--element', '@' + send)
        deadline = time.monotonic() + 90
        last = None
        stable = 0
        while time.monotonic() < deadline:
            state = observe()
            count = len(state['responses'])
            if count > len(before['responses']) + 1:
                raise RuntimeError('Unexpected additional response; paused')
            response = state['responses'][-1] if state['responses'] else None
            complete = count == len(before['responses']) + 1 and response['code'] and ('END-ENVELOPE ' + request) in response['text'] and not state['busy']
            stable = stable + 1 if complete and response == last else 0
            if stable >= 2:
                record(turn, state, rows, len(prompt.encode()))
                break
            last = response
            time.sleep(1)
        else:
            raise RuntimeError('Completion unproven; no resend')


if __name__ == '__main__':
    main()
