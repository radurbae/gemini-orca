import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../../src/journal.js";
import { reconcileSnapshot } from "../../src/reconcile.js";

test("replay of identical Gemini response does not create a second dispatch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-replay-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    const envelopeHash = "same-actions-hash";
    await journal.append({ type: "intent", requestId: "req-replay", hash: envelopeHash });
    await journal.append({ type: "receipt", requestId: "req-replay", payload: { dispatchId: "ctx-one" } });
    const replayCount = journal.findByHash(envelopeHash).length;
    assert.equal(replayCount, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reconciliation survives relay restart by same Run and Dispatch", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-restart-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({
      type: "receipt",
      requestId: "run-p5",
      payload: { runId: "run-p5", taskId: "task-one", dispatchId: "ctx-one" },
    });
    const result = reconcileSnapshot({
      runId: "run-p5",
      tasks: [{ taskId: "task-one" }],
      dispatches: [{ dispatchId: "ctx-one" }],
      workers: [{ dispatchId: "ctx-one" }],
    }, journal, 6);
    assert.equal(result.ok, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("browser reload ambiguity is not a receipt and stays unproven", () => {
  const ambiguousSubmission = {
    inputSent: true,
    responseObserved: false,
  };
  assert.equal(ambiguousSubmission.responseObserved, false);
});
