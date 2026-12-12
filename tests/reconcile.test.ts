import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../src/journal.js";
import { reconcileSnapshot } from "../src/reconcile.js";

test("detects out-of-band dispatch and pauses", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-reconcile-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({
      type: "receipt",
      requestId: "req-1",
      actionId: "action-1",
      payload: { dispatchId: "ctx-journaled", taskId: "task-journaled" },
    });
    const result = reconcileSnapshot({
      runId: "run-1",
      tasks: [{ taskId: "task-journaled" }, { taskId: "task-out-of-band" }],
      dispatches: [{ dispatchId: "ctx-journaled" }, { dispatchId: "ctx-out-of-band" }],
      workers: [{ dispatchId: "ctx-out-of-band" }],
    }, journal, 6);
    assert.equal(result.pause, true);
    assert.deepEqual(result.unregisteredTasks, ["task-out-of-band"]);
    assert.deepEqual(result.unregisteredDispatches, ["ctx-out-of-band"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("counts Orca launch receipts and enforces launch cap", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-cap-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    const result = reconcileSnapshot({
      runId: "run-1",
      tasks: [],
      dispatches: [
        { dispatchId: "ctx-1" },
        { dispatchId: "ctx-2" },
        { dispatchId: "ctx-3" },
      ],
      workers: [],
    }, journal, 2);
    assert.equal(result.launchCountFromOrca, 3);
    assert.equal(result.pause, true);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
