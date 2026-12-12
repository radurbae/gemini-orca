# Recovery

## Browser reload

Do not resend an outbound prompt after a reload until the bound conversation, response count and submission receipt are reconciled. If a response is ambiguous, pause.

## Bridge restart

Load the journal and atomic checkpoint, then reconcile the Run, Tasks and Dispatches against Orca. Journaled IDs are reused. Unregistered state pauses the run.

## Relay restart

Use the original Run and relay handle. Reconcile before issuing `bridge next` or any mutation. A relay session with a different handle is not automatically bound to an existing Run.

## Worker crash or timeout

Use the dispatch receipt and Orca recovery guidance. Record the operation as uncertain. Never retry with a fresh identity.

## Gemini interruption

Pause on login wall, quota message, changed conversation URL, inactive tab or ambiguity. No blind retry.

## Cancellation

Stop the Dispatch first, verify confirmed or `stop_unknown`, then update the Task to `failed` with `result: cancelled` using the Run-bound relay identity.

## Replay

A repeated identical response ID and hash is replayed from the prior result. An identical request ID with a changed hash is rejected.
