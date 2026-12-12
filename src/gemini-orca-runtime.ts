import { createHash } from "node:crypto";
import type { GeminiStableResponse } from "./gemini-browser.js";
import type { Journal } from "./journal.js";
import { parseResponseWithSentinel, type ProtocolLimits } from "./protocol.js";
import { validateActions, type PolicyScope, type TaskSpec } from "./policy.js";
import type { OrcaReceipt } from "./orca.js";

export interface GeminiTurnPort {
  submitPrompt(prompt: string): Promise<void>;
  waitForStableResponse(): Promise<GeminiStableResponse>;
}

export interface OrcaRuntimePort {
  createTask(runId: string, task: TaskSpec, dependencies: string[]): Promise<OrcaReceipt>;
  listReadyTasks(runId: string): Promise<{ taskId: string }[]>;
  activeWorkerCount(runId: string): Promise<number>;
  startTask(taskId: string, runId: string, relayHandle: string, agent: string): Promise<OrcaReceipt>;
  workerRead(dispatchId: string): Promise<OrcaReceipt>;
}

export interface RuntimeTurnRequest {
  turnId: number;
  requestId: string;
  prompt: string;
}

export interface RuntimeTurnResult {
  state: "completed" | "awaiting-user" | "awaiting-worker";
  requestId: string;
  outcomes: unknown[];
}

export interface GeminiOrcaRuntimeOptions {
  runId: string;
  sessionId: string;
  relayHandle: string;
  scope: PolicyScope;
  limits: ProtocolLimits;
}

const MAX_GEMINI_RESPONSES_PER_TURN = 40;

export class GeminiOrcaRuntime {
  private turnLock: Promise<void> = Promise.resolve();

  constructor(
    private readonly gemini: GeminiTurnPort,
    private readonly orca: OrcaRuntimePort,
    private readonly journal: Journal,
    private readonly options: GeminiOrcaRuntimeOptions,
  ) {}

  runTurn(request: RuntimeTurnRequest): Promise<RuntimeTurnResult> {
    const result = this.turnLock.then(() => this.#runTurn(request));
    this.turnLock = result.then(() => undefined, () => undefined);
    return result;
  }

  async #runTurn(request: RuntimeTurnRequest): Promise<RuntimeTurnResult> {
    await this.journal.load();
    this.#validateRequest(request);
    const requestHash = createHash("sha256")
      .update(JSON.stringify({
        runId: this.options.runId,
        sessionId: this.options.sessionId,
        turnId: request.turnId,
        prompt: request.prompt,
      }), "utf8")
      .digest("hex");
    const prior = this.journal.findByRequest(request.requestId);
    if (prior.length > 0) {
      const intent = prior.find((entry) => entry.type === "intent");
      if (!intent || intent.hash !== requestHash) {
        throw new Error("Request ID was already used with different content");
      }
      const completed = prior.find((entry) => entry.type === "receipt" && isTurnResult(entry.payload));
      if (completed && isTurnResult(completed.payload)) {
        return {
          state: completed.payload.state,
          requestId: completed.payload.requestId,
          outcomes: completed.payload.outcomes,
        };
      }
      throw new Error("Request is incomplete; refusing to replay uncertain side effects");
    }
    if (this.journal.getRunSnapshot(this.options.runId).paused) {
      throw new Error("Run is paused; resume it before sending another turn");
    }

    const initialPrompt = this.#buildPrompt(request.prompt, request.turnId, request.requestId);
    this.#validatePromptSize(initialPrompt);
    await this.journal.append({
      type: "intent",
      requestId: request.requestId,
      hash: requestHash,
      payload: { kind: "turn", turnId: request.turnId },
    });
    const savedRunState = this.journal.getRunSnapshot(this.options.runId);
    await this.journal.recordRunProgress(
      this.options.runId,
      "validating",
      request.turnId,
      savedRunState.wakeups,
    );

    const outcomes: unknown[] = [];
    let state: RuntimeTurnResult["state"] = "completed";
    let responseTurnId = request.turnId;
    let responseRequestId = request.requestId;
    let prompt = initialPrompt;
    let completed = false;
    for (let responseIndex = 0; responseIndex < MAX_GEMINI_RESPONSES_PER_TURN; responseIndex += 1) {
      if (responseIndex > 0) {
        await this.journal.append({
          type: "intent",
          requestId: request.requestId,
          actionId: `gemini:${responseRequestId}`,
          hash: createHash("sha256").update(prompt, "utf8").digest("hex"),
          payload: { kind: "gemini-follow-up", turnId: responseTurnId },
        });
      }
      await this.gemini.submitPrompt(prompt);
      const response = await this.gemini.waitForStableResponse();
      const parsed = parseResponseWithSentinel(
        response.codeText,
        response.renderedText,
        this.options.limits,
        responseTurnId,
        responseRequestId,
      );
      if (!parsed.ok) throw new Error(`Invalid Gemini envelope: ${parsed.error}`);
      if (parsed.envelope.protocolVersion !== 2) {
        throw new Error("Unsupported protocolVersion for Gemini Orca runtime");
      }
      if (parsed.envelope.sessionId !== this.options.sessionId) {
        throw new Error("Gemini envelope sessionId mismatch");
      }
      if (parsed.envelope.runId !== this.options.runId) {
        throw new Error("Gemini envelope runId mismatch");
      }
      const policy = validateActions(parsed.envelope.actions, this.options.scope);
      if (!policy.ok) throw new Error(`Policy rejected Gemini envelope: ${policy.error}`);
      this.#validateSupportedActions(parsed.envelope.actions);
      await this.journal.append({
        type: "checkpoint",
        requestId: request.requestId,
        actionId: `gemini:${responseRequestId}`,
        hash: parsed.hash,
        payload: {
          kind: "validated-envelope",
          responseRequestId,
          turnId: responseTurnId,
          actionCount: parsed.envelope.actionCount,
        },
      });

      const responseOutcomes: unknown[] = [];
      for (const [index, rawAction] of parsed.envelope.actions.entries()) {
        const action = rawAction as Record<string, unknown>;
        const actionId = `${responseRequestId}:${index}`;
        await this.journal.append({
          type: "intent",
          requestId: request.requestId,
          actionId,
          hash: parsed.hash,
          payload: action,
        });
        const outcome = await this.#execute(action, request.requestId);
        outcomes.push(outcome);
        responseOutcomes.push({ operation: action.operation, outcome });
        if (action.operation === "ask_user") {
          state = "awaiting-user";
          completed = true;
        } else if (action.operation === "finish") {
          completed = true;
        } else if (action.operation === "start_ready" && hasDispatches(outcome)) {
          state = "awaiting-worker";
          completed = true;
        }
        await this.journal.append({
          type: "receipt",
          requestId: request.requestId,
          actionId,
          hash: parsed.hash,
          payload: { kind: "action-result", outcome },
        });
      }
      if (completed) break;

      responseTurnId += 1;
      if (!Number.isSafeInteger(responseTurnId)) throw new Error("Gemini turn ID limit reached");
      responseRequestId = `${request.requestId}:${responseTurnId}`;
      prompt = this.#buildFollowUpPrompt(responseTurnId, responseRequestId, responseOutcomes);
      this.#validatePromptSize(prompt);
    }
    if (!completed) throw new Error("Gemini response limit reached before finish or ask_user");

    const result: RuntimeTurnResult = { state, requestId: request.requestId, outcomes };
    await this.journal.append({
      type: "receipt",
      requestId: request.requestId,
      hash: requestHash,
      payload: { kind: "turn-result", ...result },
    });
    await this.journal.recordRunProgress(
      this.options.runId,
      result.state === "awaiting-worker" ? "waiting-for-workers" : result.state,
      request.turnId,
      this.journal.getRunSnapshot(this.options.runId).wakeups,
    );
    return result;
  }

  #validateRequest(request: RuntimeTurnRequest): void {
    if (!Number.isSafeInteger(request.turnId) || request.turnId < 1) {
      throw new Error("Invalid turnId");
    }
    if (!/^[a-zA-Z0-9._:-]{1,200}$/.test(request.requestId)) {
      throw new Error("Invalid requestId");
    }
    if (!request.prompt.trim()) throw new Error("Prompt must not be empty");
    if (Buffer.byteLength(request.prompt, "utf8") > this.options.limits.textPerTurnBytes) {
      throw new Error("Prompt exceeds text-per-turn byte limit");
    }
    if (!this.options.runId || !this.options.sessionId || !this.options.relayHandle) {
      throw new Error("Gemini Orca runtime binding is incomplete");
    }
  }

  #validatePromptSize(prompt: string): void {
    if (Buffer.byteLength(prompt, "utf8") > this.options.limits.textPerTurnBytes) {
      throw new Error("Gemini prompt exceeds text-per-turn byte limit");
    }
  }

  #buildPrompt(prompt: string, turnId: number, requestId: string): string {
    return [
      prompt,
      "",
      "Respond with exactly one JSON object in one fenced code block. Do not include additional code blocks.",
      `The JSON envelope must use protocolVersion 2, sessionId ${JSON.stringify(this.options.sessionId)}, runId ${JSON.stringify(this.options.runId)}, turnId ${turnId}, requestId ${JSON.stringify(requestId)}, actionCount equal to actions.length, and an actions array.`,
      `Each action must use the exact "operation" field, for example {"operation":"finish","summary":"done"}. Do not use "op".`,
      `Each create_tasks item must use "key" and "spec", with optional "deps" and "allowedFiles"; for example {"key":"inspect","spec":"Read-only inspection","allowedFiles":["README.md"]}. Do not use "name".`,
      `For start_ready, use {"operation":"start_ready","limit":1}; do not use "maxWorkers".`,
      `After the code block, include exactly this closing marker: END-ENVELOPE ${requestId} <actionCount>`,
      `Allowed operations: ${this.options.scope.allowedOperations.join(", ")}.`,
      "If an action creates tasks, wait for the runtime's result before choosing the next action. If start_ready launches a worker, it must be the final action: the runtime returns the dispatch ID and suspends until a later request after worker completion.",
    ].join("\n");
  }

  #buildFollowUpPrompt(
    turnId: number,
    requestId: string,
    outcomes: unknown[],
  ): string {
    return this.#buildPrompt(
      `The previous envelope has been validated and executed. Its Orca results are: ${JSON.stringify(outcomes)}. Continue the user's request using those results.`,
      turnId,
      requestId,
    );
  }

  #validateSupportedActions(actions: unknown[]): void {
    const supported = new Set(["create_tasks", "start_ready", "read_worker", "ask_user", "finish"]);
    for (const action of actions) {
      const operation = (action as Record<string, unknown>).operation;
      if (typeof operation !== "string" || !supported.has(operation)) {
        throw new Error(`Runtime does not support operation: ${String(operation)}`);
      }
    }
  }

  async #execute(action: Record<string, unknown>, requestId: string): Promise<unknown> {
    switch (action.operation) {
      case "create_tasks":
        return this.#createTasks(action.tasks as TaskSpec[], requestId);
      case "start_ready":
        return this.#startReady(action.limit as number | undefined, requestId);
      case "read_worker":
        return this.#readWorker(action.dispatchId as string);
      case "ask_user":
        return { question: action.question };
      case "finish":
        return { summary: action.summary };
      default:
        throw new Error(`Runtime does not support operation: ${String(action.operation)}`);
    }
  }

  async #createTasks(tasks: TaskSpec[], requestId: string): Promise<unknown> {
    const byKey = new Map(tasks.map((task) => [task.key, task]));
    const created = new Map<string, string>();
    const pending = new Set(byKey.keys());
    while (pending.size > 0) {
      let progressed = false;
      for (const key of pending) {
        const task = byKey.get(key);
        if (!task) throw new Error("Task graph changed during execution");
        const dependencies = task.deps ?? [];
        if (dependencies.some((dependency) => !created.has(dependency))) continue;
        const dependencyIds = dependencies.map((dependency) => created.get(dependency) as string);
        const requestTask = task.allowedFiles?.length
          ? {
            ...task,
            spec: `${task.spec}\n\nRequested files: ${task.allowedFiles.join(", ")}. This list is guidance only and is not an enforced filesystem restriction.`,
          }
          : task;
        const receipt = await this.orca.createTask(this.options.runId, requestTask, dependencyIds);
        const taskId = readString(receipt.result, "taskId");
        if (!receipt.ok || !taskId) throw receiptError("Orca task-create failed", receipt);
        created.set(key, taskId);
        pending.delete(key);
        progressed = true;
      }
      if (!progressed) throw new Error("Task dependencies could not be resolved");
    }
    const taskIds = [...created.values()];
    await this.journal.append({
      type: "checkpoint",
      requestId,
      payload: { kind: "created-tasks", runId: this.options.runId, taskIds },
    });
    return { taskIds };
  }

  async #startReady(limit: number | undefined, requestId: string): Promise<unknown> {
    const requestedLimit = limit ?? this.options.scope.maxConcurrentWorkers;
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      throw new Error("Invalid start_ready limit");
    }
    const createdTaskIds = this.#createdTaskIds();
    if (createdTaskIds.size === 0) return { dispatchIds: [] };
    const ready = await this.orca.listReadyTasks(this.options.runId);
    const eligible = ready.filter((task) => createdTaskIds.has(task.taskId));
    const activeCount = await this.orca.activeWorkerCount(this.options.runId);
    if (!Number.isSafeInteger(activeCount) || activeCount < 0) {
      throw new Error("Orca returned an invalid active-worker count");
    }
    if (activeCount > this.options.scope.maxConcurrentWorkers) {
      throw new Error("Active workers exceed the configured concurrency limit");
    }
    const launches = this.#workerLaunchCount();
    const launchCapacity = this.options.scope.maxWorkerLaunches - launches;
    if (launchCapacity <= 0) throw new Error("Worker launch limit reached");
    const capacity = Math.min(
      requestedLimit,
      this.options.scope.maxConcurrentWorkers - activeCount,
      launchCapacity,
    );
    const agent = this.options.scope.allowedAgents[0];
    if (capacity > 0 && !agent) throw new Error("No worker agent is allowed by policy");

    const dispatchIds: string[] = [];
    for (const task of eligible.slice(0, capacity)) {
      const receipt = await this.orca.startTask(
        task.taskId,
        this.options.runId,
        this.options.relayHandle,
        agent as string,
      );
      const dispatchId = readString(receipt.result, "dispatchId");
      if (!receipt.ok || !dispatchId) throw receiptError("Orca worker-start failed", receipt);
      dispatchIds.push(dispatchId);
      await this.journal.append({
        type: "receipt",
        requestId,
        payload: {
          kind: "worker-started",
          runId: this.options.runId,
          taskId: task.taskId,
          dispatchId,
        },
      });
    }
    return { dispatchIds };
  }

  async #readWorker(dispatchId: string): Promise<unknown> {
    const owned = this.journal.getEntries().some((entry) =>
      isRecord(entry.payload)
      && entry.payload.kind === "worker-started"
      && entry.payload.runId === this.options.runId
      && entry.payload.dispatchId === dispatchId,
    );
    if (!owned) throw new Error("Worker dispatch is not owned by this runtime");
    const receipt = await this.orca.workerRead(dispatchId);
    if (!receipt.ok) throw receiptError("Orca worker-read failed", receipt);
    return receipt.result ?? {};
  }

  #createdTaskIds(): Set<string> {
    const ids = new Set<string>();
    for (const entry of this.journal.getEntries()) {
      if (
        !isRecord(entry.payload)
        || entry.payload.kind !== "created-tasks"
        || entry.payload.runId !== this.options.runId
        || !Array.isArray(entry.payload.taskIds)
      ) continue;
      for (const taskId of entry.payload.taskIds) {
        if (typeof taskId === "string") ids.add(taskId);
      }
    }
    return ids;
  }

  #workerLaunchCount(): number {
    return this.journal.getEntries().filter((entry) =>
      isRecord(entry.payload)
      && entry.payload.kind === "worker-started"
      && entry.payload.runId === this.options.runId,
    ).length;
  }
}

function isTurnResult(value: unknown): value is RuntimeTurnResult & { kind: "turn-result" } {
  return isRecord(value)
    && value.kind === "turn-result"
    && (value.state === "completed" || value.state === "awaiting-user" || value.state === "awaiting-worker")
    && typeof value.requestId === "string"
    && Array.isArray(value.outcomes);
}

function hasDispatches(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value.dispatchIds) && value.dispatchIds.length > 0;
}

function readString(value: unknown, key: string): string | undefined {
  if (!isRecord(value)) return undefined;
  const result = value[key];
  return typeof result === "string" && result.length > 0 ? result : undefined;
}

function receiptError(message: string, receipt: OrcaReceipt): Error {
  return new Error(receipt.error?.message ? `${message}: ${receipt.error.message}` : message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
