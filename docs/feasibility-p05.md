# P0.5 feasibility evidence

Status: in progress. P0 revised gates are being tested against the live local Orca runtime and Gemini Web session.

## Live relay registration

P0.5 uses an explicit native Codex chat relay.

- Relay session: `orca_session_id:133a1082-b05b-409c-9617-6682c8f0a9db`
- Relay Run: `run_a7868824cdce`
- Read-only worker dispatch: `ctx_30ddd753fc2a`
- Read-only worker Task: `task_cdfcd2f8b8ea`
- Worker result: `succeeded`
- Repository check: readable at `/Users/rads/orca/workspaces/gemini-orca/p05-readonly-worker`
- Diff state: clean
- File edits: none

The relay received a native worker question and then a native `worker_done` completion event. This proves relay wake delivery for the P0.5 round trip. The relay receipt did not expose coordinator information in `run-show`; P1 must record coordinator identity through the supported relay handle rather than infer it from Run creation.

The Luna relay also completed a separate read-only worker round trip:

- Luna relay: `orca_session_id:080a5a64-66c2-47e6-a124-7a5a9c74832c`
- Luna Run: `run_21e21f5fc156`
- Luna worker dispatch: `ctx_27ac444c4331`
- Luna worker Task: `task_d31c35a17b45`
- Worker result: `succeeded`
- Worker worktree: `/Users/rads/orca/workspaces/gemini-orca/p05-luna-worker`
- Diff state: clean
- File edits: none

## Model cost decision

The user selected `gpt-6-luna` for new relay and worker sessions. A second relay session was launched with:

- Agent: Codex
- Model: `gpt-6-luna`
- Session: `orca_session_id:080a5a64-66c2-47e6-a124-7a5a9c74832c`

The Luna relay is the active P0.5 relay for subsequent work.

## Revised Gemini contract

The P0.5 browser probe uses the revision 3 contract:

- The model writes the JSON IDs, `actionCount`, and closing sentinel.
- The bridge canonicalizes compact JSON with sorted object keys.
- The bridge computes SHA-256 locally.
- The model must not compute or echo the hash.
- Completion requires a new response, matching request sentinel and action count, stable matching reads, and no Stop control.

The probe covers empty and nonempty `create_tasks`, `read_worker`, `ask_user`, and `finish` actions. It does not execute actions.

Live P0.5 result:

- 20/20 turns completed.
- 20/20 JSON parses passed.
- 20/20 turn IDs passed.
- 20/20 action counts passed.
- 20/20 locally computed SHA-256 hashes passed.
- 20/20 closing sentinels passed.
- Zero model actions were executed.
- The probe used one exact Gemini conversation URL and made no duplicate response observations.

## Input and tab guards

P0 evidence remains preserved in `fixtures/p0/`.

- Exact-URL mismatch blocks a mismatched fill.
- User drafts and in-progress responses block probe submission.
- 12,288 UTF-8 bytes were submitted successfully in P0.
- 16,384, 32,768, and 65,536 ASCII bytes were preserved as drafts in P0, without submission.
- Non-ASCII bytes remain unmeasured.
- Orca tab activity is the foreground guard. Gemini Page Visibility alone was not sufficient.
- Background throttling and OS occlusion remain unproven.

## Cancel path

P0.5 keeps cancellation separate from physical exit evidence.

- Use `worker-stop --dispatch <id>`.
- Record either confirmed exit or `stop_unknown`.
- Never report `stop_unknown` as stopped.

Live P0.5 cancel result:

- Dispatch: `ctx_7ddb5e6b756c`
- Task: `task_be974e2b467f`
- Receipt state: `stopped`
- Process action: `closed_agent_terminal`
- Settled already: false
- Exit result: confirmed terminal closure, not `stop_unknown`

## Safety

The relay must only sequence bridge commands. It must not inspect or edit the Gemini payload, call raw Orca operations, or bypass bridge allowlists.

## Input result

The exact pinned Gemini conversation remained at `https://gemini.google.com/app/3ad9ec5272f9767f`.

A 30-byte UTF-8 non-ASCII draft was preserved exactly in the composer and then cleared. Submission of a non-ASCII payload remains unmeasured. This run therefore does not claim the full input boundary from P0.5 item 6.

## Go/no-go

Conditional P0.5 result:

1. PASS: 20 revised Gemini turns record local-hash and action-count matches.
2. PASS: Luna relay registration and worker round trip are recorded.
3. OPEN: active-worker and relay restart reconciliation.
4. OPEN: relay usage per wake-up and full loop.
5. OPEN: hostile Gemini and worker payload rejection by a bridge implementation.
6. PARTIAL: exact tab guard and non-ASCII draft pass. Non-ASCII submission, background throttling, and OS occlusion remain unmeasured.
7. PASS: cancel exit evidence records confirmed terminal closure.

The P0.5 exit is not fully closed. It provides enough evidence for P1 to proceed on the TypeScript scaffold and validation/journal boundaries, but P1 must not claim a fully autonomous live relay or browser loop. P2/P3/P4 remain gated on the open restart, cost, safety, and input measurements.

