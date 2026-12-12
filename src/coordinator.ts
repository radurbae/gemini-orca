import type { Journal } from "./journal.js";
import type { OrcaAdapter, OrcaReceipt } from "./orca.js";
import type { PolicyScope } from "./policy.js";
import { reconcileRun } from "./reconcile.js";

export type CoordinatorState =
  | "awaiting-gemini"
  | "validating"
  | "dispatching"
  | "waiting-for-workers"
  | "auditing"
  | "awaiting-user"
  | "paused"
  | "completed"
  | "failed";

export interface CoordinatorStatus {
  state: CoordinatorState;
  runId: string;
  turn: number;
  launches: number;
  wakeups: number;
  pendingUserQuestion?: string;
  reason?: string;
}

export class Coordinator {
  private state: CoordinatorState;
  private turn: number;
  private launches: number;
  private wakeups: number;

  constructor(
    private readonly runId: string,
    private readonly journal: Journal,
    private readonly orca: OrcaAdapter,
    private readonly scope: PolicyScope,
  ) {
    const saved = journal.getRunSnapshot(runId);
    this.state = coordinatorState(saved.state);
    this.turn = saved.turn;
    this.launches = saved.launches;
    this.wakeups = saved.wakeups;
  }

  status(): CoordinatorStatus {
    const saved = this.journal.getRunSnapshot(this.runId);
    return {
      state: saved.paused ? "paused" : coordinatorState(saved.state),
      runId: this.runId,
      turn: saved.turn,
      launches: saved.launches,
      wakeups: saved.wakeups,
    };
  }

  async pause(reason: string): Promise<void> {
    await this.journal.setRunPaused(this.runId, true, reason);
    this.state = "paused";
  }

  async resume(): Promise<void> {
    if (!this.journal.getRunSnapshot(this.runId).paused) return;
    await this.journal.setRunPaused(this.runId, false);
    const saved = this.journal.getRunSnapshot(this.runId);
    this.state = coordinatorState(saved.state);
  }

  async reconcile(): Promise<{ ok: boolean; reason?: string }> {
    const result = await reconcileRun(this.runId, this.journal, this.orca, this.scope.maxWorkerLaunches);
    if (!result.ok) {
      await this.pause(result.reason ?? "Reconciliation failed");
      return { ok: false, reason: result.reason };
    }
    return { ok: true };
  }

  async recordGeminiEnvelope(actions: unknown[], requestId: string, hash: string): Promise<void> {
    this.state = "validating";
    this.turn += 1;
    await this.journal.append({
      type: "intent",
      requestId,
      hash,
      payload: { turn: this.turn, actions },
    });
    await this.journal.recordRunProgress(this.runId, this.state, this.turn, this.wakeups);
  }

  async dispatch(taskId: string, relayHandle: string): Promise<OrcaReceipt> {
    if (this.state === "paused") throw new Error("Coordinator is paused");
    const agent = this.scope.allowedAgents[0];
    if (!agent) throw new Error("No worker agent is allowed by policy");
    this.state = "dispatching";
    const receipt = await this.orca.startTask(taskId, this.runId, relayHandle, agent);
    if (receipt.ok) {
      this.launches += 1;
      await this.journal.append({
        type: "receipt",
        requestId: this.runId,
        payload: receipt.result,
      });
      this.state = "waiting-for-workers";
    } else {
      this.state = "failed";
    }
    await this.journal.recordRunProgress(this.runId, this.state, this.turn, this.wakeups);
    return receipt;
  }

  async reportWake(): Promise<void> {
    this.wakeups += 1;
    await this.journal.recordRunProgress(this.runId, this.state, this.turn, this.wakeups);
    if (this.wakeups > 40) {
      await this.pause("Relay wake-up cap exceeded");
      throw new Error("Relay wake-up cap exceeded");
    }
  }

  complete(): void {
    this.state = "completed";
  }
}

function coordinatorState(state: string): CoordinatorState {
  if (state === "awaiting-worker") return "waiting-for-workers";
  const states: CoordinatorState[] = [
    "awaiting-gemini",
    "validating",
    "dispatching",
    "waiting-for-workers",
    "auditing",
    "awaiting-user",
    "paused",
    "completed",
    "failed",
  ];
  return states.includes(state as CoordinatorState)
    ? state as CoordinatorState
    : "awaiting-gemini";
}
