# Gemini Web to Orca Workers

This repository contains the P1/P2/P3/P4 implementation proof for orchestrating Orca workers from Gemini Web.

## Scope

Gemini Web owns planning and assessment. A local TypeScript bridge validates envelopes and reconciles Orca state. A Luna relay sequences bridge commands. This implementation does not merge, push or deploy.

## Commands

```sh
nvm use
npm install
npm run typecheck
npm test
npm run build
npm run bridge -- status run_RUN_ID
npm run bridge -- reconcile run_RUN_ID
npm run bridge -- pause run_RUN_ID
npm run bridge -- resume run_RUN_ID
printf '%s' 'Inspect this repository read-only and report its architecture.' | \
  npm run bridge -- turn run_RUN_ID \
    --relay-handle orca_session_id:SESSION_ID \
    --page PAGE_ID \
    --conversation-url https://gemini.google.com/app/CONVERSATION_ID \
    --request-id turn-1 \
    --turn-id 1
```

## Gemini Web connector

`src/gemini-browser.ts` includes an Orca embedded-browser adapter. It binds to an active Gemini tab by page ID and exact URL, checks the URL before browser actions, verifies the prompt is present before submitting it, and waits for a stable response newer than the one present before submission. From `/app`, it waits for Orca to confirm the same tab opened a conversation before rebinding. Prompts are sent over stdin rather than exposed in the Orca CLI arguments.

The `turn` command connects that browser adapter to `GeminiOrcaRuntime` and the typed Orca task/worker adapter. It reads the prompt from stdin, validates the response envelope and policy, journals intent before Orca actions, and refuses uncertain request replays. After starting a worker it returns the dispatch ID and suspends, rather than polling; resume with a new turn after Orca reports completion. Worker creation and start are disabled unless `--allow-throwaway-worker-start` is supplied. This flag is only an operator opt-in, not a safety sandbox. See `docs/gemini-web-connector.md` for current scope and limits.

## Safety

Production readiness: blocked.

The approved production scope is this repository only, with worker edits confined to isolated child worktrees and no commit, push, merge or deploy. The bridge now starts workers with `--worktree new-child --setup skip`; this avoids editing the coordinator worktree and skips repository setup hooks.

This does not restrict the worker's shell or the relay's raw `orca` access. The installed Orca `worker-start` command exposes no tool-permission mode, so bridge-only access and the no-push rule are not technically enforced. Do not use `--allow-throwaway-worker-start` outside an explicitly disposable, read-only test run, and do not start production runs until a restricted Orca execution policy exists and is verified. The per-run budget is also unset; provider usage must be measured before any production run.

The earlier P4/P5 live evidence applies only to the accepted read-only, throwaway-worktree scope. It is not approval for production writes.

The bridge:

- rejects malformed or unknown actions
- canonicalizes JSON and computes SHA-256 locally
- records intent before side effects
- reconciles Orca state against the journal
- pauses on unregistered tasks or dispatches
- never retries an uncertain operation with a fresh identity

## Evidence

- `docs/p1-coverage.md`
- `docs/p2-status.md`
- `docs/p4-status.md`
- `docs/feasibility-p05.md`
- `docs/feasibility-p06.md`
- `docs/risk-acceptance.md`
