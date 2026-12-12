import { spawn } from "node:child_process";

export interface DiffAudit {
  outOfScope: string[];
  changed: string[];
  committed: boolean;
  baselineCommit: string;
  worktree: string;
}

function git(args: string[], cwd: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

export async function auditWorktree(
  worktree: string,
  allowedFiles: string[],
  baselineCommit: string,
): Promise<DiffAudit> {
  const unstaged = await git(["diff", "--name-only"], worktree);
  const staged = await git(["diff", "--cached", "--name-only"], worktree);
  const untracked = await git(["ls-files", "--others", "--exclude-standard"], worktree);
  if (unstaged.code !== 0 || staged.code !== 0 || untracked.code !== 0) {
    throw new Error([unstaged.stderr, staged.stderr, untracked.stderr].filter(Boolean).join("\n"));
  }

  const changed = Array.from(new Set(
    [unstaged.stdout, staged.stdout, untracked.stdout]
      .flatMap((text) => text.split("\n"))
      .filter(Boolean),
  ));

  const committedDiff = await git(["diff", "--name-only", baselineCommit, "HEAD"], worktree);
  if (committedDiff.code === 0) {
    for (const file of committedDiff.stdout.split("\n").filter(Boolean)) {
      if (!changed.includes(file)) changed.push(file);
    }
  }

  const outOfScope = changed.filter((file) => !allowedFiles.includes(file));
  return {
    outOfScope,
    changed,
    committed: committedDiff.code === 0 && committedDiff.stdout.trim().length > 0,
    baselineCommit,
    worktree,
  };
}
