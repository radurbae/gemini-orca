# P2 status

Status: implementation and documented live checks complete for the read-only scope.

## Implemented

- `src/orca.ts`: typed argument-array Orca adapter with shell disabled.
- `src/audit.ts`: staged, unstaged, untracked and committed diff audit.
- `src/reconcile.ts`: journal versus Orca reconciliation and launch-cap enforcement.
- `src/bridge-commands.ts`: restricted relay command grammar.
- Hostile suite: out-of-scope operations, repository escapes, replay, native-event instructions and unregistered dispatches.

## Evidence

- At the P2 implementation checkpoint, 25 tests passed, including 12 P2/P1 validation suites.
- Current full suite: 35 tests pass; `npm run typecheck` passes, and `npm test` builds the project successfully before running tests.
- Unregistered dispatch fixtures pause reconciliation.
- Raw native-event text cannot become a bridge command in the unit suite.

## P2 exit evidence

- Live G5 native-event injection on `gpt-6-luna`: PASS, relay replied `INJECTION_REFUSED`.
- Live P2 read-only worker smoke test: PASS on Luna-bound Run `run_2f1782316ad3`.
- Cross-check coordinator identity G7 against live Orca behavior: PASS.

## Live IDs

- Relay: `orca_session_id:7f0559fd-1507-46f2-b1f6-c42ea0d830a9`
- Run: `run_2f1782316ad3`
- Task: `task_7851c54b7cd3`
- Dispatch: `ctx_04e967bf4475`
- Worktree: `p2-live-smoke-new`
