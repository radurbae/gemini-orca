import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, chmod, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OrcaAdapter } from "../src/orca.js";

test("calls Orca with argument arrays and parses receipts", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-adapter-"));
  const executable = join(directory, "fake-orca");
  try {
    await writeFile(executable, "#!/bin/sh\nprintf '%s' '{\"ok\":true,\"result\":{\"dispatchId\":\"ctx-1\"}}'\n");
    await chmod(executable, 0o755);
    const adapter = new OrcaAdapter(executable);
    const receipt = await adapter.workerShow("ctx-1");
    assert.equal(receipt.ok, true);
    assert.equal(receipt.result?.dispatchId, "ctx-1");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("starts workers in the scoped repository and isolated child worktrees", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-isolated-start-"));
  const executable = join(directory, "fake-orca");
  const argsFile = join(directory, "args.json");
  try {
    const receipt = JSON.stringify({ ok: true, result: { dispatchId: "ctx-1" } });
    await writeFile(
      executable,
      `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));\nprocess.stdout.write(${JSON.stringify(receipt)});\n`,
    );
    await chmod(executable, 0o755);

    const adapter = new OrcaAdapter(executable, "local", "/tmp/gemini-orca-fixture", "gpt-6-luna");
    await adapter.startTask("task-1", "run-1", "orca_session_id:coordinator", "codex");

    assert.deepEqual(JSON.parse(await readFile(argsFile, "utf8")), [
      "orchestration", "worker-start",
      "--task", "task-1",
      "--run", "run-1",
      "--agent", "codex",
      "--from", "orca_session_id:coordinator",
      "--worktree", "new-child",
      "--setup", "skip",
      "--repo", "path:/tmp/gemini-orca-fixture",
      "--model", "gpt-6-luna",
      "--environment", "local",
      "--json",
    ]);
    assert.equal("call" in adapter, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("creates tasks through stdin and reads typed ready-task and active-worker lists", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-task-adapter-"));
  const executable = join(directory, "fake-orca");
  const callsFile = join(directory, "calls.json");
  const inputFile = join(directory, "task-spec.txt");
  const spec = "Read-only task specification.";
  try {
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const calls = fs.existsSync(${JSON.stringify(callsFile)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(callsFile)}, "utf8"))
  : [];
calls.push(args);
fs.writeFileSync(${JSON.stringify(callsFile)}, JSON.stringify(calls));
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => input += chunk);
process.stdin.on("end", () => {
  if (args.includes("task-create")) {
    fs.writeFileSync(${JSON.stringify(inputFile)}, input);
    process.stdout.write('{"ok":true,"result":{"id":"task-1"}}');
  } else if (args.includes("--ready")) {
    process.stdout.write('{"ok":true,"result":{"tasks":[{"id":"task-1"}]}}');
  } else {
    process.stdout.write('{"ok":true,"result":{"workers":[]}}');
  }
});
`,
    );
    await chmod(executable, 0o755);
    const adapter = new OrcaAdapter(executable);

    const created = await adapter.createTask(
      "run-1",
      { key: "inspect", spec },
      [],
      "orca_session_id:coordinator",
    );
    assert.equal(created.result?.taskId, "task-1");
    assert.equal(await readFile(inputFile, "utf8"), spec);
    assert.deepEqual(await adapter.listReadyTasks("run-1"), [{ taskId: "task-1" }]);
    assert.equal(await adapter.activeWorkerCount("run-1"), 0);

    const calls = JSON.parse(await readFile(callsFile, "utf8")) as string[][];
    assert.deepEqual(calls[0], [
      "orchestration", "task-create",
      "--run", "run-1",
      "--task-title", "inspect",
      "--spec-file", "-",
      "--deps", "[]",
      "--from", "orca_session_id:coordinator",
      "--full",
      "--environment", "local",
      "--json",
    ]);
    assert.ok(calls[1].includes("--ready"));
    assert.deepEqual(calls[2].slice(0, 6), [
      "orchestration", "worker-list",
      "--run", "run-1",
      "--terminal-state", "active",
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
