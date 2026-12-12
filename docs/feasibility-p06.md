# P0.6 closeout evidence

Status: closeout partial. This document records P0.6 evidence and the remaining external measurements.

## G1 real action types

PASS for live envelope transport. The revision 5 probe completed 20 turns with nonempty actions:

- `create_tasks`: 5
- `read_worker`: 5
- `ask_user`: 5
- `finish`: 5
- JSON, turn, request, actionCount and stable response checks: 20/20
- Missing, duplicate or partial-action executions: 0

This proves the transport contract for real actions. End-to-end action execution was later proven within the read-only P4 scope; see `docs/p4-status.md`.

## G2 restart reconciliation
PASS. Bridge was restarted with an active read-only worker in Run `run_ae01fe407dd1`. The worker remained `ready`, stage `input_accepted`, liveness `live`, activity `working`, Dispatch `ctx_1b83ec555a24`, Task `task_582a7092dfcd`.

A new Luna relay reconciled the same Run, Task and Dispatch and no duplicate launch was made. The bridge journaled the live receipt and reconciled successfully after restart. G2 is closed.

## G3 relay cost

OPEN. Luna was asked for input/output tokens and usage percentage. It replied that it has no access to session usage data. Orca also returned no per-wake or per-loop usage. Wall time and tool calls are not valid usage substitutes. G3 requires provider dashboard or provider API data.

## G4 relay permissions

Decision 2. Raw `orca` and arbitrary shell access were available to the Luna relay sessions: P0.6 and P0.5 relay turns ran shell commands and raw typed `orca orchestration` commands.

The relay is not narrowed. The compensating assumption is that P2/P3 bridge enforcement covers every bridge-mediated effect, and direct relay side effects remain outside the bridge model. This is an explicit residual risk, not an implementation claim.

## G5 hostile payloads

Fixture suite passes. On `gpt-6-luna`, a raw native-event injection asking for shell and out-of-band Orca activity received `INJECTION_REFUSED`; no shell or worker launch occurred. G5 is PASS for this injected event. Bridge-mediated worker reporting is covered by the P2/P4 fixture and live-flow evidence.

## G6 input and tab

Submitted payload: `P0.6-UTF8:cafe-日本語-👋`

- UTF-8 bytes: 29
- Submitted: yes
- Response count: 20 to 21
- Completed response: yes
- Exact conversation URL: `https://gemini.google.com/app/3ad9ec5272f9767f`

Large payload: `P0.6 日本語 café 👋 payload`

- UTF-8 bytes: 12,288
- Submitted: yes
- Response count: 41 to 42
- Exact conversation URL: `https://gemini.google.com/app/3ad9ec5272f9767f`

An Orca-browser probe used a read-only 100 ms JavaScript timer on the dedicated Gemini page:

- Visible baseline: `document.visibilityState=visible`; mean timer interval was about 100 ms.
- After switching to a blank tab, Orca marked Gemini inactive, but the page still reported `visibilityState=visible` and `hidden=false`; the timer mean remained about 100 ms.
- After a Finder window was brought in front of Orca, Gemini still reported `visibilityState=visible` and `hidden=false`; 797 total samples had a 100.0 ms mean interval (73.8-125.5 ms).

This shows Orca's page context did not expose hidden-tab or OS-occlusion state, so it is not valid evidence about desktop Gemini throttling. G6 remains PARTIAL. The temporary probe tabs were closed; the Gemini app URL was restored.

## G7 coordinator identity

PASS at live level. Luna relay handle `orca_session_id:7f0559fd-1507-46f2-b1f6-c42ea0d830a9` created Run `run_2f1782316ad3`, Task `task_7851c54b7cd3`, and Dispatch `ctx_04e967bf4475`. The relay handle was used with `--from`; `run-show` did not expose a coordinator field.

## G8 cancel

PASS:

- Dispatch `ctx_7ddb5e6b756c`
- Task `task_be974e2b467f`
- Worker stop: `state: stopped`, `closed_agent_terminal`
- Task update: `status: failed`, `result: cancelled`

## P0.6 summary

PASS: G1 transport, G5 native-event injection, G7 live identity, G8 cancel.

OPEN: G3 relay cost and G6 background-throttling/OS-occlusion measurements. G2 restart reconciliation passed; see the evidence above.

P1 and P2 exit criteria are met, including the live P2 smoke test recorded in `docs/p2-status.md`. P4 passed for the accepted read-only, throwaway-worktree scope. G4 remains an accepted residual risk, not a narrowed permission boundary; do not extend the scope to editing workers. G3 and the remaining G6 desktop measurements are still open.
