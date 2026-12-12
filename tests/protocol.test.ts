import test from "node:test";
import assert from "node:assert/strict";
import {
  canonicalize,
  hashEnvelopeActions,
  parseEnvelope,
  parseResponseWithSentinel,
} from "../src/protocol.js";

const limits = {
  envelopeBytes: 16_384,
  actionsPerEnvelope: 8,
  textPerTurnBytes: 12_288,
};

test("canonicalizes actions and computes a stable local hash", () => {
  const actions = [{ operation: "finish", summary: "done", nested: { z: 1, a: 2 } }];
  assert.equal(
    canonicalize(actions),
    '[{"nested":{"a":2,"z":1},"operation":"finish","summary":"done"}]',
  );
  assert.match(hashEnvelopeActions(actions), /^[a-f0-9]{64}$/);
});

test("rejects actionCount mismatch without side effects", () => {
  const text = JSON.stringify({
    protocolVersion: 2,
    sessionId: "test",
    turnId: 1,
    requestId: "req-1",
    actionCount: 2,
    actions: [],
  });
  assert.deepEqual(parseEnvelope(text, limits), {
    ok: false,
    error: "actionCount does not match actions length",
  });
});

test("accepts matching response and sentinel", () => {
  const envelope = {
    protocolVersion: 2,
    sessionId: "test",
    turnId: 3,
    requestId: "req-3",
    actionCount: 1,
    actions: [{ operation: "finish", summary: "done" }],
  };
  const code = JSON.stringify(envelope);
  const result = parseResponseWithSentinel(
    code,
    "END-ENVELOPE req-3 1",
    limits,
    3,
    "req-3",
  );
  assert.equal(result.ok, true);
});

test("accepts the matching standalone sentinel before Gemini follow-up text", () => {
  const envelope = {
    protocolVersion: 2,
    sessionId: "test",
    turnId: 3,
    requestId: "req-3",
    actionCount: 1,
    actions: [{ operation: "finish", summary: "done" }],
  };
  const result = parseResponseWithSentinel(
    JSON.stringify(envelope),
    "END-ENVELOPE req-3 1\n\nWant me to verify the result?",
    limits,
    3,
    "req-3",
  );
  assert.equal(result.ok, true);
});

test("rejects unknown envelope fields and non-terminal sentinels", () => {
  const envelope = {
    protocolVersion: 2,
    sessionId: "test",
    turnId: 3,
    requestId: "req-3",
    actionCount: 0,
    actions: [],
    unexpected: true,
  };
  assert.deepEqual(parseEnvelope(JSON.stringify(envelope), limits), {
    ok: false,
    error: "Unknown envelope field",
  });

  const cleanEnvelope = { ...envelope };
  delete (cleanEnvelope as Partial<typeof envelope>).unexpected;
  assert.equal(
    parseResponseWithSentinel(
      JSON.stringify(cleanEnvelope),
      "END-ENVELOPE req-3 0 extra",
      limits,
      3,
      "req-3",
    ).ok,
    false,
  );
});

test("rejects oversized envelope", () => {
  const text = "x".repeat(limits.envelopeBytes + 1);
  assert.equal(parseEnvelope(text, limits).ok, false);
});
