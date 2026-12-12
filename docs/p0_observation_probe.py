"""Compare scoped mailbox projections around read-only observations."""
import json
import os
from pathlib import Path
import subprocess

ORCA = '/Applications/Orca.app/Contents/Resources/bin/orca'
RUN = 'run_511c811bc31f'
DISPATCH = 'ctx_fd972e7bc35a'
env = dict(os.environ)
for key in ('ORCA_AGENT_SESSION_ID', 'ORCA_AGENT_SESSION_SPAWN_TOKEN', 'ORCA_STRUCTURED_SESSION'):
    env.pop(key, None)


def call(*args):
    result = subprocess.run([ORCA, 'orchestration', *args, '--environment', 'local', '--json'],
                            env=env, capture_output=True, text=True, timeout=30)
    obj = json.loads(result.stdout)
    if result.returncode or not obj.get('ok'):
        raise RuntimeError(str(obj.get('error', 'Command failed')))
    return obj['result']


def mailbox():
    return [{key: row.get(key) for key in ('id', 'type', 'handled')}
            for row in call('inbox', '--terminal', 'run:' + RUN)['messages']]


before = mailbox()
tasks = call('task-list', '--run', RUN)
worker = call('worker-show', '--dispatch', DISPATCH)
read = call('worker-read', '--dispatch', DISPATCH, '--limit', '1')
after = mailbox()
evidence = {'identityEnvironmentRemoved': True, 'runId': RUN, 'dispatchId': DISPATCH,
            'before': before, 'after': after, 'unchanged': before == after,
            'tasks': tasks, 'workerState': worker.get('state'), 'readSource': read.get('source'),
            'unhandledMailPresent': any(not row['handled'] for row in before),
            'limitation': 'An unchanged already-handled mailbox does not prove unread delivery safety.'}
target = Path(__file__).parent / 'fixtures/p0/observation.json'
target.write_text(json.dumps(evidence, indent=2) + '\n')
print(json.dumps(evidence, indent=2))
