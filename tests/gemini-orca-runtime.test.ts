import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../src/journal.js";
import {
  GeminiOrcaRuntime,
  type GeminiTurnPort,
  type OrcaRuntimePort,
} from "../src/gemini-orca-runtime.js";
import type { GeminiStableResponse } from "../src/gemini-browser.js";
import type { PolicyScope, TaskSpec } from "../src/policy.js";

const request = {
  turnId: 1,
  requestId: "req-1",
  prompt: "Inspect this repository read-only and report the architecture.",
};

const task: TaskSpec = {
  key: "inspect",
  spec: "Read-only: inspect repository structure and report findings. Do not edit files.",
  allowedFiles: ["README.md"],
};

function envelope(
  actions: unknown[],
  overrides: Record<string, unknown> = {},
): GeminiStableResponse {
  const body = {
    protocolVersion: 2,
    sessionId: "session-1",
    runId: "run_fixture",
    turnId: request.turnId,
    requestId: request.requestId,
    actionCount: actions.length,
    actions,
    ...overrides,
  };
  const codeText = JSON.stringify(body);
  return {
    codeText,
    renderedText: `${codeText}\nEND-ENVELOPE ${body.requestId} ${body.actionCount}`,
  };
}

function makeScope(allowedOperations: PolicyScope["allowedOperations"]): PolicyScope {
  return {
    repository: "/throwaway",
    allowedOperations,
    allowedAgents: ["codex"],
    maxConcurrentWorkers: 1,
    maxWorkerLaunches: 6,
    maxTasksPerEnvelope: 8,
    deadline: "2099-01-01T00:00:00Z",
  };
}

function makeGemini(responses: GeminiStableResponse | GeminiStableResponse[]) {
  const prompts: string[] = [];
  const queue = Array.isArray(responses) ? [...responses] : [responses];
  const port: GeminiTurnPort = {
    async submitPrompt(promptText) {
      prompts.push(promptText);
    },
    async waitForStableResponse() {
      const response = queue.shift();
      if (!response) throw new Error("No fixture response remains");
      return response;
    },
  };
  return { port, prompts };
}

test("yields after worker start and resumes through read and finish", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-"));
  const response = envelope([
    { operation: "create_tasks", tasks: [task] },
    { operation: "start_ready", limit: 1 },
  ]);
  const readResponse = envelope(
    [{ operation: "read_worker", dispatchId: "ctx-1" }],
    { turnId: 2, requestId: "req-2" },
  );
  const finishResponse = envelope(
    [{ operation: "finish", summary: "Read-only inspection completed." }],
    { turnId: 3, requestId: "req-2:3" },
  );
  const gemini = makeGemini([response, readResponse, finishResponse]);
  const calls: string[] = [];
  let createdTaskSpec = "";
  const orca: OrcaRuntimePort = {
    async createTask(runId, value, deps) {
      createdTaskSpec = value.spec;
      calls.push(`create:${runId}:${value.key}:${deps.join(",")}`);
      return { ok: true, result: { taskId: "task-1" } };
    },
    async listReadyTasks(runId) {
      calls.push(`ready:${runId}`);
      return [{ taskId: "task-1" }];
    },
    async activeWorkerCount(runId) {
      calls.push(`active:${runId}`);
      return 0;
    },
    async startTask(taskId, runId, relayHandle, agent) {
      calls.push(`start:${taskId}:${runId}:${relayHandle}:${agent}`);
      return { ok: true, result: { dispatchId: "ctx-1" } };
    },
    async workerRead(dispatchId) {
      calls.push(`read:${dispatchId}`);
      return { ok: true, result: { text: "read-only report" } };
    },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["create_tasks", "start_ready", "read_worker", "finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    const waiting = await runtime.runTurn(request);

    assert.equal(waiting.state, "awaiting-worker");
    assert.deepEqual(journal.getRunSnapshot("run_fixture"), {
      state: "waiting-for-workers",
      turn: 1,
      launches: 1,
      wakeups: 0,
      paused: false,
    });
    assert.deepEqual(calls, [
      "create:run_fixture:inspect:",
      "ready:run_fixture",
      "active:run_fixture",
      "start:task-1:run_fixture:orca_session_id:coordinator:codex",
    ]);
    assert.deepEqual(waiting.outcomes[1], { dispatchIds: ["ctx-1"] });
    assert.ok(gemini.prompts[0].includes("req-1"));
    assert.ok(gemini.prompts[0].includes('"operation":"finish"'));
    assert.ok(gemini.prompts[0].includes('"key":"inspect"'));
    assert.ok(gemini.prompts[0].includes(
      'For start_ready, use {"operation":"start_ready","limit":1}; do not use "maxWorkers".',
    ));
    assert.match(createdTaskSpec, /Requested files: README\.md.*guidance only/);
    assert.ok(journal.getEntries().some((entry) => entry.type === "intent" && entry.requestId === "req-1"));

    const result = await runtime.runTurn({
      turnId: 2,
      requestId: "req-2",
      prompt: "The read-only worker has completed. Read its report and finish.",
    });

    assert.equal(result.state, "completed");
    assert.equal(journal.getRunSnapshot("run_fixture").state, "completed");
    assert.deepEqual(calls, [
      "create:run_fixture:inspect:",
      "ready:run_fixture",
      "active:run_fixture",
      "start:task-1:run_fixture:orca_session_id:coordinator:codex",
      "read:ctx-1",
    ]);
    assert.ok(gemini.prompts[2].includes("read-only report"));

    const replay = await runtime.runTurn({
      turnId: 2,
      requestId: "req-2",
      prompt: "The read-only worker has completed. Read its report and finish.",
    });
    assert.deepEqual(replay, result);
    assert.equal(calls.filter((call) => call.startsWith("start:")).length, 1);
    assert.equal(gemini.prompts.length, 3);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("starts a task created by an earlier turn in the same Run", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-resume-task-"));
  const gemini = makeGemini([
    envelope([{ operation: "create_tasks", tasks: [task] }], {
      turnId: 1,
      requestId: "req-create",
    }),
    envelope([{ operation: "finish", summary: "Task is ready." }], {
      turnId: 2,
      requestId: "req-create:2",
    }),
    envelope([{ operation: "start_ready", limit: 1 }], {
      turnId: 3,
      requestId: "req-start",
    }),
    envelope([{ operation: "finish", summary: "No ready task was available." }], {
      turnId: 4,
      requestId: "req-start:4",
    }),
  ]);
  const calls: string[] = [];
  const orca: OrcaRuntimePort = {
    async createTask() {
      calls.push("create");
      return { ok: true, result: { taskId: "task-1" } };
    },
    async listReadyTasks() {
      calls.push("ready");
      return [{ taskId: "task-1" }];
    },
    async activeWorkerCount() {
      calls.push("active");
      return 0;
    },
    async startTask(taskId) {
      calls.push(`start:${taskId}`);
      return { ok: true, result: { dispatchId: "ctx-1" } };
    },
    async workerRead() {
      return { ok: true };
    },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["create_tasks", "start_ready", "finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    const created = await runtime.runTurn({
      turnId: 1,
      requestId: "req-create",
      prompt: "Create one inspection task.",
    });
    assert.equal(created.state, "completed");
    assert.deepEqual(calls, ["create"]);

    const started = await runtime.runTurn({
      turnId: 3,
      requestId: "req-start",
      prompt: "Start the ready inspection task.",
    });

    assert.equal(started.state, "awaiting-worker");
    assert.deepEqual(started.outcomes[0], { dispatchIds: ["ctx-1"] });
    assert.deepEqual(calls, ["create", "ready", "active", "start:task-1"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects out-of-scope actions before calling Orca", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-policy-"));
  const gemini = makeGemini(envelope([{ operation: "start_ready", limit: 1 }]));
  const calls: string[] = [];
  const orca: OrcaRuntimePort = {
    async createTask() {
      calls.push("create");
      return { ok: true };
    },
    async listReadyTasks() {
      calls.push("ready");
      return [];
    },
    async activeWorkerCount() {
      calls.push("active");
      return 0;
    },
    async startTask() {
      calls.push("start");
      return { ok: true };
    },
    async workerRead() {
      calls.push("read");
      return { ok: true };
    },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["read_worker", "finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    await assert.rejects(() => runtime.runTurn(request), /Operation not in scope: start_ready/);
    assert.deepEqual(calls, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects a mismatched sentinel before side effects", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-sentinel-"));
  const response = envelope([{ operation: "finish", summary: "done" }]);
  const gemini = makeGemini({
    ...response,
    renderedText: "END-ENVELOPE req-other 1",
  });
  const calls: string[] = [];
  const orca: OrcaRuntimePort = {
    async createTask() { calls.push("create"); return { ok: true }; },
    async listReadyTasks() { calls.push("ready"); return []; },
    async activeWorkerCount() { calls.push("active"); return 0; },
    async startTask() { calls.push("start"); return { ok: true }; },
    async workerRead() { calls.push("read"); return { ok: true }; },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    await assert.rejects(() => runtime.runTurn(request), /sentinel/i);
    assert.deepEqual(calls, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses to replay an incomplete turn after an uncertain Orca result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-replay-"));
  const gemini = makeGemini(envelope([{ operation: "create_tasks", tasks: [task] }]));
  let createCalls = 0;
  const orca: OrcaRuntimePort = {
    async createTask() {
      createCalls += 1;
      return { ok: false, error: { message: "connection lost after dispatch" } };
    },
    async listReadyTasks() { return []; },
    async activeWorkerCount() { return 0; },
    async startTask() { return { ok: true }; },
    async workerRead() { return { ok: true }; },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["create_tasks"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    await assert.rejects(() => runtime.runTurn(request), /Orca task-create failed/);
    await assert.rejects(() => runtime.runTurn(request), /refusing to replay uncertain side effects/);
    assert.equal(createCalls, 1);
    assert.equal(gemini.prompts.length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("does not start ready work when the concurrency limit is already occupied", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-concurrency-"));
  const gemini = makeGemini([
    envelope([
      { operation: "create_tasks", tasks: [task] },
      { operation: "start_ready", limit: 1 },
    ]),
    envelope([{ operation: "finish", summary: "No available concurrency." }], {
      turnId: 2,
      requestId: "req-1:2",
    }),
  ]);
  const calls: string[] = [];
  const orca: OrcaRuntimePort = {
    async createTask() { return { ok: true, result: { taskId: "task-1" } }; },
    async listReadyTasks() { calls.push("ready"); return [{ taskId: "task-1" }]; },
    async activeWorkerCount() { calls.push("active"); return 1; },
    async startTask() { calls.push("start"); return { ok: true }; },
    async workerRead() { return { ok: true }; },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["create_tasks", "start_ready", "finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    const result = await runtime.runTurn(request);
    assert.deepEqual(calls, ["ready", "active"]);
    assert.deepEqual(result.outcomes[1], { dispatchIds: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("refuses new Gemini turns while a Run is paused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-runtime-paused-"));
  const gemini = makeGemini(envelope([{ operation: "finish", summary: "done" }]));
  const calls: string[] = [];
  const orca: OrcaRuntimePort = {
    async createTask() {
      calls.push("create");
      return { ok: true };
    },
    async listReadyTasks() {
      calls.push("ready");
      return [];
    },
    async activeWorkerCount() {
      calls.push("active");
      return 0;
    },
    async startTask() {
      calls.push("start");
      return { ok: true };
    },
    async workerRead() {
      calls.push("read");
      return { ok: true };
    },
  };
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.setRunPaused("run_fixture", true, "operator pause");
    const runtime = new GeminiOrcaRuntime(gemini.port, orca, journal, {
      runId: "run_fixture",
      sessionId: "session-1",
      relayHandle: "orca_session_id:coordinator",
      scope: makeScope(["finish"]),
      limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
    });

    await assert.rejects(() => runtime.runTurn(request), /Run is paused/);
    assert.deepEqual(gemini.prompts, []);
    assert.deepEqual(calls, []);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
