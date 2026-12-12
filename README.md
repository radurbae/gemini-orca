# Gemini Web to Orca bridge

This repository contains a local TypeScript CLI that lets Gemini Web coordinate tasks and workers in Orca. It connects an active Gemini browser tab to an existing Orca Run, checks Gemini's structured response before acting, and keeps a journal so the bridge can track progress and reject uncertain retries.

The bridge is for controlled local use and disposable test repositories. It is not production-ready and does not provide a sandbox for workers.

## What it does

The `gemini-orca-bridge` CLI:

1. Connects to an active Gemini Web tab in Orca's embedded browser. It checks the page ID and exact URL, confirms the submitted prompt is present, and waits for a stable response.
2. Parses Gemini's protocol-v2 JSON envelope and checks the session, Run, request, turn, sentinel, and allowed operations.
3. Writes an intent to the local journal before a side effect, then records receipts. It refuses to replay requests with uncertain outcomes.
4. Uses Orca's orchestration CLI to create tasks, start ready workers when explicitly enabled, read owned worker results, and reconcile Run state.
5. Pauses new turns when the Run is paused. A pause does not stop an active worker or interrupt a turn already in progress.

The runtime currently supports `create_tasks`, `start_ready`, `read_worker`, `ask_user`, and `finish`. Other operations defined by the protocol are rejected by this runtime.

## Requirements

- Node.js 22.12 or later
- Orca CLI available in `PATH`, or set `ORCA_CLI_COMMAND` to its executable
- Access to the selected Orca environment, including an existing Run and coordinator handle
- An active Gemini Web tab in Orca's embedded browser
- A target Git repository registered in the same Orca environment

The CLI uses the `local` Orca environment by default. Set `ORCA_ENVIRONMENT` to select another environment.

## Install and check locally

```sh
nvm use
npm install
npm run typecheck
npm test
npm run build
npm run bridge -- --help
```

`npm test` builds the TypeScript files before running the tests. The browser and Orca CLI tests use fakes; they do not start a live worker.

## Use the local web interface

Start the local console from the Orca worktree you want to use. From this checkout:

```sh
npm run ui
```

For a linked installation, run `gemini-orca-ui` from the target worktree.

Open the `http://127.0.0.1:4173` address printed by the command. The UI binds to loopback only. Set `ORCA_BRIDGE_UI_PORT` to choose another port, and use `ORCA_CLI_COMMAND` or `ORCA_ENVIRONMENT` as with the CLI.

Open Gemini Web in Orca, then choose **Deteksi konteks Orca**. The UI reads the current worktree, finds its registered repository through Git's common directory, checks the Run bound to the current Orca context, and lists active Gemini tabs. It only reads state; it does not create or bind a Run. Review the project and Run objective before choosing **Muat status kandidat Run**. If Orca cannot identify a current Run or registered repository, expand **Atur koneksi secara manual** and enter an existing Run ID or absolute repository path. The default journal directory is `.orca-bridge` under the worktree where the UI was started.

If `ORCA_COORDINATOR_HANDLE` contains a valid coordinator handle when the server starts, the UI uses it without showing or storing it in the page. Otherwise enter the handle under **Atur koneksi secara manual**. Then write the instruction in the UI and send it to Gemini Web. The UI can also reconcile status and pause or resume the Run. Request IDs and the next turn number are generated from the local journal.

When entered manually, the coordinator handle is held only in the open page and is not written to server-side files or browser storage. Other connection fields are kept in browser local storage on this machine. Task creation and worker start remain disabled unless explicitly enabled in the form. That option is only for disposable test Runs and does not sandbox workers; production use remains blocked by the Orca permission limits described below.

The UI is a local operator surface, not an authentication boundary. Keep it on the machine that runs Orca and do not proxy or expose the port to a network.

Visual direction: utilitarian light, ENERGY 1 / RHYTHM 1 / MOTION 1. The setup and Run panels separate configuration from the active decision, then stack on narrow screens. A restrained green accent marks actions, system typography avoids external font loading, and motion stays in brief interaction feedback.

## Send a turn

Run the command from the Orca worktree that can access the Gemini tab. Provide a prompt on standard input, the existing Run ID, coordinator handle, Gemini page ID and exact URL, a unique request ID, and a positive turn number. `--session-id` is optional when the coordinator handle already identifies the session.

```sh
printf '%s' 'Inspect README.md only. Report what the project does; do not edit files.' | \
  npm run bridge -- turn "$RUN_ID" \
    --relay-handle "$ORCA_COORDINATOR_HANDLE" \
    --page "$GEMINI_PAGE_ID" \
    --conversation-url "$GEMINI_CONVERSATION_URL" \
    --request-id "request-001" \
    --turn-id 1 \
    --repository "/absolute/path/to/registered-project" \
    --journal-dir "/absolute/path/to/bridge-state"
```

Task creation and worker start are disabled unless you add `--allow-throwaway-worker-start`. Use that flag only for an explicitly disposable test Run. It is an operator opt-in, not a read-only setting or a sandbox.

When a worker starts, the command returns its dispatch ID and reports `awaiting-worker`; it does not poll. After Orca reports the worker has finished, send a later turn with a new request ID and the next turn number to continue the conversation. Use the returned dispatch ID when asking Gemini to read the worker result.

The journal defaults to `.orca-bridge` in the current directory. If you invoke turns or management commands from different directories, pass the same absolute `--journal-dir` every time. The selected project path must also be absolute when passed to `--repository`.

## Inspect and control a Run

Use the same Run ID, repository, and journal directory used for turns:

```sh
npm run bridge -- status "$RUN_ID" \
  --repository "/absolute/path/to/registered-project" \
  --journal-dir "/absolute/path/to/bridge-state"

npm run bridge -- reconcile "$RUN_ID" \
  --repository "/absolute/path/to/registered-project" \
  --journal-dir "/absolute/path/to/bridge-state"

npm run bridge -- pause "$RUN_ID" \
  --repository "/absolute/path/to/registered-project" \
  --journal-dir "/absolute/path/to/bridge-state"

npm run bridge -- resume "$RUN_ID" \
  --repository "/absolute/path/to/registered-project" \
  --journal-dir "/absolute/path/to/bridge-state"
```

`status` reads the persisted snapshot, `reconcile` compares it with Orca state, `pause` blocks later turns, and `resume` allows new turns again. Run `npm run bridge -- --help` for the supported command forms.

## Use from another project

The package is private and is not published. To link this checkout locally:

```sh
# In this repository
npm run build
npm link

# In a registered target repository
npm link gemini-orca-workers
gemini-orca-bridge --help
gemini-orca-ui
```

Run the UI from the target worktree to detect its registered repository automatically. Run the bridge from the worktree that owns the Gemini tab. Pass the target repository using its absolute path and use one shared absolute journal path for every turn and management command. The target must already be registered in the same Orca environment. Local linking does not install or configure Orca for another machine.

## Safety and current limits

Production use is blocked. Orca's installed `worker-start` command does not expose a tool-permission mode, so this bridge cannot enforce read-only shell access, filesystem limits, bridge-only relay access, or a no-push rule. `allowedFiles` is task guidance only. A worker can act beyond the bridge's validated operations if its Orca execution environment permits it.

Do not enable worker starts for a production repository. The live end-to-end evidence recorded in `docs/gemini-web-connector.md` covers a read-only run in a disposable fixture only. It does not approve edits, commits, pushes, merges, deployments, or production use. A per-Run cost budget has not been measured or configured.

This is a browser transport adapter, not an official Google connector or Gemini API integration. It runs one bounded request per CLI invocation, not as a persistent desktop service. Gemini page selectors can change; when the bridge cannot verify the page or response, it fails rather than treating an incomplete response as valid.

## More detail

- [`docs/gemini-web-connector.md`](docs/gemini-web-connector.md): browser flow, protocol, runtime behavior, and live evidence
- [`docs/risk-acceptance.md`](docs/risk-acceptance.md): accepted test scope and production blockers
- [`docs/recovery.md`](docs/recovery.md): recovery and reconciliation behavior
- [`docs/p1-coverage.md`](docs/p1-coverage.md), [`docs/p2-status.md`](docs/p2-status.md), [`docs/p4-status.md`](docs/p4-status.md), [`docs/p5-status.md`](docs/p5-status.md): implementation and test evidence
- [`docs/feasibility-p05.md`](docs/feasibility-p05.md), [`docs/feasibility-p06.md`](docs/feasibility-p06.md): feasibility notes
