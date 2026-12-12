"""Run after transport sampling; preserve user drafts and restore the test tab."""
import json
from pathlib import Path
import subprocess
import sys

from p0_browser_probe import ORCA, PAGE, URL, cli, observe

target = Path(__file__).parent / 'fixtures/p0/guards.json'
evidence = {}
before = observe()
if (before['composer'] or '').strip() or before['busy']:
    raise RuntimeError('User draft or response in progress; do not run guard tests')

wrong = subprocess.run([ORCA, 'fill', '--page', PAGE, '--expect-url', 'https://gemini.google.com/app',
                        '--selector', '[role="textbox"][contenteditable]', '--value', 'P0 must not land', '--json'],
                       capture_output=True, text=True, timeout=30)
result = json.loads(wrong.stdout)
evidence['urlMismatch'] = {'exitCode': wrong.returncode, 'error': result.get('error'),
                           'composerUnchanged': observe()['composer'] == before['composer']}
draft = 'P0 simulated user draft; do not submit'
cli('fill', '--page', PAGE, '--expect-url', URL, '--selector', '[role="textbox"][contenteditable]', '--value', draft)
try:
    protected = subprocess.run([sys.executable, str(Path(__file__).with_name('p0_browser_probe.py')), '21'],
                               capture_output=True, text=True, timeout=15)
    after = observe()
    evidence['userDraft'] = {'refused': protected.returncode != 0 and 'user draft' in protected.stderr,
                             'draftPreserved': after['composer'] == draft,
                             'responseCountUnchanged': len(after['responses']) == len(before['responses'])}
finally:
    if observe()['composer'] == draft:
        cli('fill', '--page', PAGE, '--expect-url', URL, '--selector', '[role="textbox"][contenteditable]', '--value', '')
evidence['composerDraftCapacity'] = []
for size in (16384, 32768, 65536):
    payload = 'x' * size
    if (observe()['composer'] or '').strip():
        raise RuntimeError('Unexpected draft; capacity probe paused')
    cli('fill', '--page', PAGE, '--expect-url', URL, '--selector', '[role="textbox"][contenteditable]', '--value', payload)
    actual = observe()['composer']
    evidence['composerDraftCapacity'].append({'bytes': size, 'preserved': actual == payload, 'submitted': False})
    if actual != payload:
        raise RuntimeError('Capacity probe changed input; inspect before clearing')
    cli('fill', '--page', PAGE, '--expect-url', URL, '--selector', '[role="textbox"][contenteditable]', '--value', '')
other = cli('tab', 'create', '--url', 'about:blank', '--focus')['browserPageId']
try:
    visible = json.loads(cli('eval', '--page', PAGE, '--expression', 'JSON.stringify({visibility:document.visibilityState,hidden:document.hidden})')['result'])
    evidence['backgroundTab'] = visible
finally:
    cli('tab', 'switch', '--page', PAGE, '--focus')
    cli('tab', 'close', '--page', other)
target.write_text(json.dumps(evidence, indent=2) + '\n')
print(json.dumps(evidence, indent=2))
