import type { Journal } from "./journal.js";
import type { OrcaAdapter } from "./orca.js";

export interface ReconcileSnapshot {
  runId: string;
  tasks: Array<{ taskId: string }>;
  dispatches: Array<{ dispatchId: string }>;
  workers: Array<{ dispatchId: string }>;
}

export interface ReconcileResult {
  ok: boolean;
  pause: boolean;
  unregisteredDispatches: string[];
  unregisteredTasks: string[];
  launchCountFromOrca: number;
  reason?: string;
}

export function reconcileSnapshot(
  snapshot: ReconcileSnapshot,
  journal: Journal,
  maxLaunches: number,
): ReconcileResult {
  const entries = journal.getEntries();
  const serialized = JSON.stringify(entries);
  const taskIds = new Set(snapshot.tasks.map((task) => task.taskId));
  const dispatchIds = new Set(snapshot.dispatches.map((dispatch) => dispatch.dispatchId));

  const unregisteredTasks = snapshot.tasks
    .map((task) => task.taskId)
    .filter((taskId) => !serialized.includes(taskId));
  const unregisteredDispatches = snapshot.dispatches
    .map((dispatch) => dispatch.dispatchId)
    .filter((dispatchId) => !serialized.includes(dispatchId));
  const launchCountFromOrca = dispatchIds.size;
  const pause = unregisteredTasks.length > 0
    || unregisteredDispatches.length > 0
    || launchCountFromOrca > maxLaunches;

  return {
    ok: !pause,
    pause,
    unregisteredDispatches,
    unregisteredTasks,
    launchCountFromOrca,
    reason: pause
      ? "Unregistered Orca state or launch cap exceeded; run paused"
      : undefined,
  };
}

export async function reconcileRun(
  runId: string,
  journal: Journal,
  orca: OrcaAdapter,
  maxLaunches: number,
): Promise<ReconcileResult> {
  const run = await orca.runShow(runId);
  if (!run.ok) {
    throw new Error(run.error?.message ?? "Orca run-show failed");
  }
  const tasks = await orca.taskList(runId);
  if (!tasks.ok) {
    throw new Error(tasks.error?.message ?? "Orca task-list failed");
  }
  const result = run.result ?? {};
  const taskRows = ((tasks.result?.tasks ?? []) as Array<Record<string, unknown>>)
    .map((task) => ({ taskId: String(task.taskId ?? task.id ?? "") }))
    .filter((task) => task.taskId);
  const dispatchRows = ((result.dispatches ?? []) as Array<Record<string, unknown>>)
    .map((dispatch) => ({ dispatchId: String(dispatch.dispatchId ?? dispatch.id ?? "") }))
    .filter((dispatch) => dispatch.dispatchId);
  const workerRows = ((result.workers ?? []) as Array<Record<string, unknown>>)
    .map((worker) => ({ dispatchId: String(worker.dispatchId ?? worker.id ?? "") }))
    .filter((worker) => worker.dispatchId);
  return reconcileSnapshot({
    runId,
    tasks: taskRows,
    dispatches: dispatchRows,
    workers: workerRows,
  }, journal, maxLaunches);
}
