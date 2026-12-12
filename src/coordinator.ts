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
  private state: CoordinatorState = "awaiting-gemini";
  private turn = 0;
  private launches = 0;
  private wakeups = 0;

  constructor(
    private readonly runId: string,
    private readonly journal: Journal,
    private readonly orca: OrcaAdapter,
    private readonly scope: PolicyScope,
  ) {}

  status(): CoordinatorStatus {
    return {
      state: this.state,
      runId: this.runId,
      turn: this.turn,
      launches: this.launches,
      wakeups: this.wakeups,
    };
  }

  pause(reason: string): void {
    this.state = "paused";
  }

  resume(): void {
    if (this.state === "paused") this.state = "awaiting-gemini";
  }

  async reconcile(): Promise<{ ok: boolean; reason?: string }> {
    const result = await reconcileRun(this.runId, this.journal, this.orca, this.scope.maxWorkerLaunches);
    if (!result.ok) {
      this.state = "paused";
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
    return receipt;
  }

  async reportWake(): Promise<void> {
    this.wakeups += 1;
    if (this.wakeups > 40) {
      this.state = "paused";
      throw new Error("Relay wake-up cap exceeded");
    }
  }

  complete(): void {
    this.state = "completed";
  }
}
