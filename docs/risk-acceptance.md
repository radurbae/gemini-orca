# P4 residual risk acceptance

Status: accepted. P4 live runs are limited to read-only workers and the throwaway worktree.

- [x] I accept that the Luna relay has raw `orca` and arbitrary shell access.
- [x] I accept that bridge enforcement covers only bridge-mediated actions.
- [x] I accept reconciliation and unregistered-dispatch detection as compensating controls, not prevention.
- [x] I limit live P4 workers to read-only work.
- [x] I limit live P4 work to a throwaway repository/worktree.
- [x] I accept launch, wake-up and deadline caps from the bridge.

Accepted by: user in session
Date: 2026-12-12
Conditions: read-only workers, throwaway worktree, no edit, merge, push or deploy

## Production policy

Requested scope: this repository only; workers may edit isolated child worktrees; no commit, push, merge or deploy. The relay must be bridge-only and fail closed if Orca cannot enforce that policy.

Status: blocked, not accepted for production. The installed Orca `worker-start` command exposes no tool-permission mode, so raw shell/Orca access cannot be removed by this bridge. Worker shell access also leaves commit/push behavior unenforced. No per-run cost budget was supplied, and provider usage has not been measured. Do not run production tasks until those controls are enforced and G3 establishes a budget.

The local CLI now supports selecting any Git repository registered in the same Orca environment. This does not expand the accepted live-test scope or approve write-capable runs in other projects.
