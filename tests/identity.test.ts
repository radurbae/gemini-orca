import test from "node:test";
import assert from "node:assert/strict";
import { validateCoordinatorIdentity } from "../src/identity.js";

test("records a Luna relay identity and Run", () => {
  const result = validateCoordinatorIdentity(
    "orca_session_id:080a5a64-66c2-47e6-a124-7a5a9c74832c",
    "run_21e21f5fc156",
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.identity.model, "gpt-6-luna");
    assert.equal(result.identity.sessionId, "080a5a64-66c2-47e6-a124-7a5a9c74832c");
  }
});

test("rejects a terminal handle as coordinator identity", () => {
  assert.equal(
    validateCoordinatorIdentity("structworker_123", "run_123").ok,
    false,
  );
});
