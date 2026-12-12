import { spawn } from "node:child_process";
import { resolve } from "node:path";

export interface OrcaReceipt {
  ok: boolean;
  result?: Record<string, unknown>;
  error?: {
    code?: string;
    message?: string;
    data?: Record<string, unknown>;
  };
  [key: string]: unknown;
}

export interface OrcaTask {
  taskId: string;
}

export class OrcaAdapter {
  private readonly repositoryPath: string | undefined;

  constructor(
    private readonly executable = "orca",
    private readonly environment = "local",
    repositoryPath?: string,
    private readonly workerModel?: string,
  ) {
    this.repositoryPath = repositoryPath ? resolve(repositoryPath) : undefined;
  }

  async #call(args: string[], stdinText?: string): Promise<OrcaReceipt> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, [...args, "--environment", this.environment, "--json"], {
        shell: false,
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdin.end(stdinText ?? "");
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk) => { stdout += chunk; });
      child.stderr.on("data", (chunk) => { stderr += chunk; });
      child.on("error", reject);
      child.on("close", (code) => {
        try {
          const parsed = JSON.parse(stdout) as OrcaReceipt;
          if (code !== 0 && parsed.ok !== false) {
            reject(new Error(stderr || `Orca exited with code ${code}`));
            return;
          }
          resolve(parsed);
        } catch {
          reject(new Error(stderr || `Invalid Orca JSON output: ${stdout.slice(0, 500)}`));
        }
      });
    });
  }

  async runShow(runId: string) {
    return this.#call(["orchestration", "run-show", "--id", runId]);
  }

  async taskList(runId: string) {
    return this.#call(["orchestration", "task-list", "--run", runId]);
  }

  async createTask(
    runId: string,
    task: { key: string; spec: string; allowedFiles?: string[] },
    dependencies: string[],
    relayHandle: string,
  ): Promise<OrcaReceipt> {
    const receipt = await this.#call([
      "orchestration", "task-create",
      "--run", runId,
      "--task-title", task.key,
      "--spec-file", "-",
      "--deps", JSON.stringify(dependencies),
      "--from", relayHandle,
      "--full",
    ], task.spec);
    if (!receipt.result) return receipt;
    const nestedTask = receipt.result.task;
    const nestedId = nestedTask && typeof nestedTask === "object" && !Array.isArray(nestedTask)
      ? ("id" in nestedTask ? nestedTask.id : undefined)
      : undefined;
    const taskId = typeof receipt.result.taskId === "string"
      ? receipt.result.taskId
      : typeof receipt.result.id === "string"
        ? receipt.result.id
        : typeof nestedId === "string"
          ? nestedId
          : undefined;
    return taskId ? { ...receipt, result: { ...receipt.result, taskId } } : receipt;
  }

  async listReadyTasks(runId: string): Promise<OrcaTask[]> {
    const receipt = await this.#call([
      "orchestration", "task-list",
      "--run", runId,
      "--ready",
    ]);
    const tasks = receipt.result?.tasks;
    if (!Array.isArray(tasks)) {
      throw new Error("Orca returned an invalid ready-task list");
    }
    return tasks.map((task): OrcaTask => {
      if (!task || typeof task !== "object" || Array.isArray(task)) {
        throw new Error("Orca returned an invalid ready-task list");
      }
      const taskId = "id" in task ? task.id : undefined;
      if (typeof taskId !== "string" || taskId.length === 0) {
        throw new Error("Orca returned a ready task without an id");
      }
      return { taskId };
    });
  }

  async activeWorkerCount(runId: string): Promise<number> {
    const receipt = await this.#call([
      "orchestration", "worker-list",
      "--run", runId,
      "--terminal-state", "active",
    ]);
    const workers = receipt.result?.workers;
    if (!Array.isArray(workers)) {
      throw new Error("Orca returned an invalid active-worker list");
    }
    return workers.length;
  }

  async workerShow(dispatchId: string) {
    return this.#call(["orchestration", "worker-show", "--dispatch", dispatchId]);
  }

  async workerRead(dispatchId: string, limit = 200) {
    return this.#call(["orchestration", "worker-read", "--dispatch", dispatchId, "--limit", String(limit)]);
  }

  async workerStop(dispatchId: string) {
    return this.#call(["orchestration", "worker-stop", "--dispatch", dispatchId]);
  }

  async taskUpdate(taskId: string, runId: string, status: "failed", result: "cancelled", relayHandle: string) {
    return this.#call([
      "orchestration", "task-update",
      "--id", taskId,
      "--run", runId,
      "--status", status,
      "--result", result,
      "--from", relayHandle,
    ]);
  }

  async sendWorker(dispatchId: string, subject: string, body: string) {
    return this.#call([
      "orchestration", "send",
      "--to", `dispatch:${dispatchId}`,
      "--subject", subject,
      "--body", body,
    ]);
  }

  async replyQuestion(messageId: string, answer: string) {
    return this.#call(["orchestration", "reply", "--id", messageId, "--body", answer]);
  }

  async startTask(taskId: string, runId: string, relayHandle: string, agent: string) {
    const args = [
      "orchestration", "worker-start",
      "--task", taskId,
      "--run", runId,
      "--agent", agent,
      "--from", relayHandle,
      "--worktree", "new-child",
      "--setup", "skip",
    ];
    if (this.repositoryPath) args.push("--repo", `path:${this.repositoryPath}`);
    if (this.workerModel) args.push("--model", this.workerModel);
    return this.#call(args);
  }
}
