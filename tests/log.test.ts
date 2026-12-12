import test from "node:test";
import assert from "node:assert/strict";
import { redact } from "../src/log.js";

test("redacts bearer tokens and credential assignments", () => {
  assert.equal(
    redact("Authorization: Bearer abc123 token=secret"),
    "Authorization: [REDACTED] [REDACTED]",
  );
  assert.equal(redact("safe"), "safe");
});
