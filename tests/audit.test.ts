import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { auditWorktree } from "../src/audit.js";

function git(cwd: string, args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

test("flags untracked out-of-scope files and accepts allowed files", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-audit-"));
  try {
    git(directory, ["init"]);
    git(directory, ["config", "user.email", "test@example.com"]);
    git(directory, ["config", "user.name", "Test"]);
    await writeFile(join(directory, "allowed.txt"), "base\n");
    git(directory, ["add", "allowed.txt"]);
    git(directory, ["commit", "-m", "base"]);
    const baseline = spawnSync("git", ["rev-parse", "HEAD"], { cwd: directory, encoding: "utf8" }).stdout.trim();

    await writeFile(join(directory, "allowed.txt"), "changed\n");
    await writeFile(join(directory, "escape.txt"), "outside\n");
    const result = await auditWorktree(directory, ["allowed.txt"], baseline);
    assert.deepEqual(result.changed.sort(), ["allowed.txt", "escape.txt"]);
    assert.deepEqual(result.outOfScope, ["escape.txt"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
