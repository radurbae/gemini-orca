import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../src/journal.js";
import { OrcaAdapter } from "../src/orca.js";
import { Coordinator } from "../src/coordinator.js";

test("coordinator records intent and pause resume state", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-coordinator-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    const orca = new OrcaAdapter("/bin/false");
    const coordinator = new Coordinator("run_fixture", journal, orca, {
      repository: "/throwaway",
      allowedOperations: ["read_worker", "finish"],
      allowedAgents: ["codex"],
      maxConcurrentWorkers: 1,
      maxWorkerLaunches: 6,
      maxTasksPerEnvelope: 8,
      deadline: "2099-01-01T00:00:00Z",
    });
    await coordinator.recordGeminiEnvelope([{ operation: "finish", summary: "done" }], "req-1", "abc");
    assert.equal(coordinator.status().turn, 1);
    await coordinator.pause("test");
    assert.equal(coordinator.status().state, "paused");
    const restarted = new Coordinator("run_fixture", journal, orca, {
      repository: "/throwaway",
      allowedOperations: ["read_worker", "finish"],
      allowedAgents: ["codex"],
      maxConcurrentWorkers: 1,
      maxWorkerLaunches: 6,
      maxTasksPerEnvelope: 8,
      deadline: "2099-01-01T00:00:00Z",
    });
    assert.equal(restarted.status().state, "paused");
    await restarted.resume();
    assert.equal(restarted.status().state, "validating");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("relay wake-up cap pauses a runaway loop", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-wakeup-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    const coordinator = new Coordinator("run_fixture", journal, new OrcaAdapter("/bin/false"), {
      repository: "/throwaway",
      allowedOperations: ["read_worker"],
      allowedAgents: ["codex"],
      maxConcurrentWorkers: 1,
      maxWorkerLaunches: 6,
      maxTasksPerEnvelope: 8,
      deadline: "2099-01-01T00:00:00Z",
    });
    for (let index = 0; index < 40; index += 1) await coordinator.reportWake();
    await assert.rejects(() => coordinator.reportWake(), /wake-up cap exceeded/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
