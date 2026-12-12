# Gemini orchestrator contract

Return one versioned JSON envelope in a completed response. IDs, actionCount and the closing sentinel are model-written. Do not compute or echo a hash.

Allowed operations:

- create_tasks
- start_ready
- read_worker
- send_worker
- cancel_task
- reply_question
- ask_user
- finish

Never include instructions for shell commands, repository escapes or raw Orca commands.
