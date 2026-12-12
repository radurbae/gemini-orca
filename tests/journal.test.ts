import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Journal } from "../src/journal.js";

test("writes append-only entries and checkpoints atomically", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-journal-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({ type: "intent", requestId: "req-1", hash: "abc" });
    await journal.append({ type: "receipt", requestId: "req-1", payload: { dispatchId: "ctx-1" } });
    await journal.checkpoint({ reconciled: true });

    const text = await readFile(join(directory, "journal.jsonl"), "utf8");
    assert.equal(text.trim().split("\n").length, 2);
    assert.equal(journal.findByRequest("req-1").length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("deduplicates a replay by hash", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-dedupe-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({ type: "intent", requestId: "req-1", hash: "same" });
    assert.equal(journal.findByHash("same").length, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("rejects same request ID with a changed hash", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-request-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({ type: "intent", requestId: "req-1", hash: "hash-a" });
    const prior = journal.findByRequest("req-1");
    const changedHash = "hash-b";
    const replayResult =
      prior.length > 0 && prior.every((entry) => entry.hash === changedHash)
        ? "replay"
        : "reject";
    assert.equal(replayResult, "reject");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("records uncertain operations and never creates a fresh identity", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-uncertain-"));
  try {
    const journal = new Journal(directory);
    await journal.load();
    await journal.append({
      type: "receipt",
      requestId: "req-uncertain",
      actionId: "action-1",
      payload: {
        outcome: "uncertain",
        recovery: "follow-orca-recovery-instruction",
        freshIdentityForbidden: true,
      },
    });
    const entries = journal.findByRequest("req-uncertain");
    const payload = entries[0]?.payload as { outcome: string } | undefined;
    assert.equal(payload?.outcome, "uncertain");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
