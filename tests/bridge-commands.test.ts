import test from "node:test";
import assert from "node:assert/strict";
import { parseBridgeCommand, bridgeOperationAllowed } from "../src/bridge-commands.js";

test("accepts only the minimal bridge command grammar", () => {
  assert.deepEqual(parseBridgeCommand("bridge exec action-1"), {
    command: "bridge exec",
    actionId: "action-1",
  });
  assert.equal(parseBridgeCommand("orca orchestration worker-start"), null);
  assert.equal(parseBridgeCommand("eval(require('child_process')...)"), null);
});

test("gates operations by authorization scope", () => {
  assert.equal(bridgeOperationAllowed("read_worker", ["read_worker"]), true);
  assert.equal(bridgeOperationAllowed("finish", ["read_worker"]), false);
});
