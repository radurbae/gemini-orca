# Gemini Web connector

## Current implementation

`GeminiWebConnector` provides the narrow interaction flow over a `GeminiBrowserPort`:

- observe the bound page and reject an inactive tab or a different URL
- submit into an existing `/app/<conversation-id>` page or the active `/app` home tab
- when starting from home, rebind only after Orca confirms the same tab opened a conversation
- verify the composer contains the exact prompt before pressing Enter
- wait for a stable response newer than the response count observed before submission
- read a completed response only when two observations agree and the envelope sentinel matches

`OrcaGeminiBrowserPort` implements the port with Orca's embedded-browser CLI. It uses `--expect-url` for page actions, passes the prompt through stdin, and has a command timeout and output-size limit. Browser observations currently read Gemini's `model-response` elements and the labeled prompt textbox. A changed Gemini page structure causes validation to fail rather than treating an incomplete observation as a valid envelope.

## Runtime integration

`GeminiOrcaRuntime.runTurn` connects the browser port to typed Orca task/worker operations. It checks the response sentinel, protocol, session, Run, and policy before any Orca action. It records the turn intent before submitting to Gemini, records each action intent before its Orca side effect, and refuses to replay a turn without a final receipt. It supports `create_tasks`, `start_ready`, `read_worker`, `ask_user`, and `finish`; other protocol operations are rejected before Orca is called. After each non-terminal envelope, it sends action results back to Gemini and accepts the next envelope, up to 40 responses. When `start_ready` launches a worker, the runtime returns the dispatch ID and suspends the turn rather than polling; a later request can read the worker after Orca reports completion.

The CLI `turn` command accepts a prompt on stdin and requires an active Gemini page ID and URL (the home URL is accepted), Orca coordinator handle, Run ID, turn number, and request ID. `--repository <absolute-path>` targets a registered Orca repository independently of the current working directory; the latter remains the browser's Orca worktree context. Management commands accept the same repository and journal options. If turns run from different directories, use the same absolute `--journal-dir <path>` on every turn and management command; otherwise journal state defaults to `.orca-bridge` under the current directory. Run progress and pause state persist in this journal. A pause blocks turns started after it is recorded; it does not interrupt an in-progress turn or stop a worker already running. Task creation and worker start are disabled by default; `--allow-throwaway-worker-start` enables them only as an explicit operator opt-in. Worker starts explicitly target `path:<repository-root>` and pass the selected model, avoiding implicit selection from the Run home. Orca child worktrees contain committed source only; untracked and uncommitted coordinator files are not copied. The opt-in does not enforce read-only shell access, filesystem limits, or no-push behavior. `allowedFiles` is included as task guidance, not an execution sandbox.

The private package exposes the `gemini-orca-bridge` executable after `npm run build`. For local use from other projects, run `npm link` in this checkout and `npm link gemini-orca-workers` in each target checkout. The target must be registered with the same Orca environment. This is a local development install, not a published or versioned distribution.

## Verification

Local tests use a fake browser port and a fake Orca executable. They cover inactive-tab refusal, URL changes during prompt entry, home-page conversation rebinding, paragraph formatting in the composer, exact URL guards, stdin transport, and Orca's nested evaluation result format.

A live finish-only smoke test submitted a prompt from the active Gemini home tab, rebound to the new conversation, parsed Gemini's envelope, and completed the turn. The first generated action used an invalid `op` key and was rejected before Orca calls; after tightening the prompt schema, the next envelope passed. The dedicated proof Run had zero Tasks and zero active workers afterward.

On 2026-12-12, a read-only live round-trip completed on a committed temporary fixture: Run `run_322cd08ae736`, Task `task_a80153c7bca6`, Dispatch `ctx_a429bc0b1294`. Gemini Web created the Task, the bridge started one `gpt-6-luna` worker in child worktree `pinfish`, and a later Gemini turn read the worker's result and finished. The worker reported the committed README title and a clean Git status; no fixture files changed. This proves the live browser-to-Orca-to-worker-to-Gemini path only for the disposable fixture, not production readiness.

## Limits

This is a browser transport adapter, not an official Google connector or Gemini API integration. Each CLI invocation handles one bounded user request; it is not a persistent desktop service. Page selectors and response markup may change; a passing live read proves only the current read path.

Production remains blocked by the controls in `README.md`: relay access is not bridge-only, push restrictions are not enforced, and the per-run cost budget has not been measured.
