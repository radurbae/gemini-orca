import test from "node:test";
import assert from "node:assert/strict";
import { Relay } from "../src/relay.js";

test("relay accepts only bridge commands", () => {
  const relay = new Relay("orca_session_id:080a5a64-66c2-47e6-a124-7a5a9c74832c");
  assert.equal(relay.identity().startsWith("orca_session_id:"), true);
  assert.deepEqual(relay.nextCommand("bridge report ctx-1"), {
    command: "bridge report",
    dispatchId: "ctx-1",
  });
  assert.equal(relay.nextCommand("orca orchestration worker-start"), null);
});
