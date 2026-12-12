import test from "node:test";
import assert from "node:assert/strict";
import { validateActions, validateTaskSpecs } from "../src/policy.js";
import type { OperationName } from "../src/policy.js";
 
const allowedOperations: OperationName[] = ["create_tasks", "finish"];

const scope = {
  repository: "/repo",
  allowedOperations,
  allowedAgents: ["codex"],
  maxConcurrentWorkers: 2,
  maxWorkerLaunches: 6,
  maxTasksPerEnvelope: 8,
  deadline: "2099-01-01T00:00:00Z",
};

test("accepts acyclic tasks", () => {
  const result = validateTaskSpecs([
    { key: "one", spec: "Inspect repository" },
    { key: "two", spec: "Run tests", deps: ["one"] },
  ], scope);
  assert.equal(result.ok, true);
});

test("rejects unknown task dependency", () => {
  const result = validateTaskSpecs([
    { key: "one", spec: "Inspect repository", deps: ["missing"] },
  ], scope);
  assert.deepEqual(result, { ok: false, error: "Unknown dependency: missing" });
});

test("rejects dependency cycle", () => {
  const result = validateTaskSpecs([
    { key: "one", spec: "One", deps: ["two"] },
    { key: "two", spec: "Two", deps: ["one"] },
  ], scope);
  assert.deepEqual(result, { ok: false, error: "Task dependency cycle" });
});

test("rejects operation outside scope", () => {
  const result = validateActions([{ operation: "worker_stop", dispatchId: "ctx-1" }], scope);
  assert.equal(result.ok, false);
});

test("rejects malformed action payloads before runtime dispatch", () => {
  const startScope = { ...scope, allowedOperations: ["start_ready"] as OperationName[] };
  const orchestrationScope = {
    ...scope,
    allowedOperations: ["create_tasks", "start_ready", "finish"] as OperationName[],
  };
  const finishScope = { ...scope, allowedOperations: ["finish", "read_worker"] as OperationName[] };
  assert.deepEqual(
    validateActions([{ operation: "start_ready", limit: 0 }], startScope),
    { ok: false, error: "start_ready.limit must be a positive integer" },
  );
  assert.deepEqual(
    validateActions([{ operation: "finish", summary: "" }], scope),
    { ok: false, error: "finish.summary must be a non-empty string" },
  );
  assert.deepEqual(
    validateActions([
      { operation: "finish", summary: "done" },
      { operation: "read_worker", dispatchId: "ctx-1" },
    ], finishScope),
    { ok: false, error: "finish must be the final action" },
  );
  assert.deepEqual(
    validateActions([
      { operation: "read_worker", dispatchId: "ctx-1" },
      { operation: "finish", summary: "done" },
    ], finishScope),
    { ok: false, error: "finish must follow a separate Gemini result round-trip" },
  );
  assert.deepEqual(
    validateActions([
      { operation: "start_ready", limit: 1 },
      { operation: "finish", summary: "done" },
    ], orchestrationScope),
    { ok: false, error: "start_ready must be the final action" },
  );
});
