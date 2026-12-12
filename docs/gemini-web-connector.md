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

The CLI `turn` command accepts a prompt on stdin and requires an active Gemini page ID and URL (the home URL is accepted), Orca coordinator handle, Run ID, turn number, and request ID. Task creation and worker start are disabled by default; `--allow-throwaway-worker-start` enables them only as an explicit operator opt-in. The opt-in does not enforce read-only shell access, filesystem limits, or no-push behavior. `allowedFiles` is included as task guidance, not an execution sandbox.

## Verification

Local tests use a fake browser port and a fake Orca executable. They cover inactive-tab refusal, URL changes during prompt entry, home-page conversation rebinding, paragraph formatting in the composer, exact URL guards, stdin transport, and Orca's nested evaluation result format.

A live finish-only smoke test submitted a prompt from the active Gemini home tab, rebound to the new conversation, parsed Gemini's envelope, and completed the turn. The first generated action used an invalid `op` key and was rejected before Orca calls; after tightening the prompt schema, the next envelope passed. The dedicated proof Run had zero Tasks and zero active workers afterward.

## Limits

This is a browser transport adapter, not an official Google connector or Gemini API integration. Each CLI invocation handles one bounded user request; it is not a persistent desktop service. Page selectors and response markup may change; a passing live read proves only the current read path.

Production remains blocked by the controls in `README.md`: relay access is not bridge-only, push restrictions are not enforced, and the per-run cost budget has not been measured.
