import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const cliPath = fileURLToPath(new URL("../src/cli.js", import.meta.url));

function runCli(args: string[], cwd?: string) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
  });
}

test("prints command usage without requiring a Run ID", () => {
  const result = runCli(["--help"]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /gemini-orca-bridge/);
  assert.match(result.stdout, /--journal-dir/);
});

test("management commands read their explicit journal directory", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-cli-journal-"));
  const journalDir = join(directory, "selected-journal");
  try {
    await mkdir(journalDir);
    await writeFile(join(journalDir, "journal.jsonl"), "{invalid\n");
    const result = runCli([
      "status",
      "run-1",
      "--journal-dir",
      journalDir,
    ], directory);

    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unexpected token|Expected property name/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("management commands reject unknown options", () => {
  const result = runCli([
    "status",
    "run-1",
    "--unknown",
    "value",
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown option: --unknown/);
});

test("repository overrides must be absolute paths", () => {
  const result = runCli([
    "status",
    "run-1",
    "--repository",
    ".",
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /--repository must be an absolute path/);
});

test("journal overrides must be absolute paths", () => {
  const result = runCli([
    "status",
    "run-1",
    "--journal-dir",
    ".",
  ]);

  assert.equal(result.status, 1);
  assert.match(result.stderr, /--journal-dir must be an absolute path/);
});

test("pause and resume persist across separate management commands", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-cli-control-"));
  const journalDir = join(directory, "journal");
  try {
    const paused = runCli(["pause", "run-1", "--journal-dir", journalDir], directory);
    assert.equal(paused.status, 0, paused.stderr);

    const pausedStatus = runCli(["status", "run-1", "--journal-dir", journalDir], directory);
    assert.equal(pausedStatus.status, 0, pausedStatus.stderr);
    assert.equal(JSON.parse(pausedStatus.stdout).status.state, "paused");

    const resumed = runCli(["resume", "run-1", "--journal-dir", journalDir], directory);
    assert.equal(resumed.status, 0, resumed.stderr);

    const resumedStatus = runCli(["status", "run-1", "--journal-dir", journalDir], directory);
    assert.equal(resumedStatus.status, 0, resumedStatus.stderr);
    assert.equal(JSON.parse(resumedStatus.stdout).status.state, "awaiting-gemini");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
