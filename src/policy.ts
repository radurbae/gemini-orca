export type OperationName =
  | "create_tasks"
  | "start_ready"
  | "read_worker"
  | "send_worker"
  | "cancel_task"
  | "reply_question"
  | "ask_user"
  | "finish";

export interface TaskSpec {
  key: string;
  spec: string;
  deps?: string[];
  allowedFiles?: string[];
}

export interface PolicyScope {
  repository: string;
  allowedOperations: OperationName[];
  allowedAgents: string[];
  maxConcurrentWorkers: number;
  maxWorkerLaunches: number;
  maxTasksPerEnvelope: number;
  deadline: string;
}

export type PolicyResult = { ok: true } | { ok: false; error: string };

export function validateTaskSpecs(tasks: unknown[], scope: PolicyScope): PolicyResult {
  if (tasks.length > scope.maxTasksPerEnvelope) {
    return { ok: false, error: "Tasks exceed envelope limit" };
  }
  const keys = new Set<string>();
  const byKey = new Map<string, TaskSpec>();

  for (const item of tasks) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Task must be an object" };
    }
    const task = item as Record<string, unknown>;
    if (Object.keys(task).some((key) => !["key", "spec", "deps", "allowedFiles"].includes(key))) {
      return { ok: false, error: "Unknown task field" };
    }
    if (typeof task.key !== "string" || !/^[a-z][a-z0-9-]*$/.test(task.key)) {
      return { ok: false, error: "Invalid task key" };
    }
    if (typeof task.spec !== "string" || task.spec.length === 0 || task.spec.length > 12_000) {
      return { ok: false, error: "Invalid task spec" };
    }
    if (task.deps !== undefined && (!Array.isArray(task.deps) || task.deps.some((dep) => typeof dep !== "string"))) {
      return { ok: false, error: "Invalid dependencies" };
    }
    if (task.allowedFiles !== undefined && (!Array.isArray(task.allowedFiles) || task.allowedFiles.some((file) => typeof file !== "string"))) {
      return { ok: false, error: "Invalid allowed files" };
    }
    if (task.allowedFiles !== undefined) {
      for (const file of task.allowedFiles as string[]) {
        if (file.startsWith("/") || file.split("/").includes("..") || file.includes("\\")) {
          return { ok: false, error: "Allowed file must stay inside the repository" };
        }
      }
    }
    if (keys.has(task.key)) {
      return { ok: false, error: "Duplicate task key" };
    }
    keys.add(task.key);
    byKey.set(task.key, task as unknown as TaskSpec);
  }

  for (const task of byKey.values()) {
    for (const dep of task.deps ?? []) {
      if (!keys.has(dep)) {
        return { ok: false, error: `Unknown dependency: ${dep}` };
      }
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (key: string): boolean => {
    if (visiting.has(key)) return false;
    if (visited.has(key)) return true;
    visiting.add(key);
    for (const dep of byKey.get(key)?.deps ?? []) {
      if (!visit(dep)) return false;
    }
    visiting.delete(key);
    visited.add(key);
    return true;
  };
  for (const key of keys) {
    if (!visit(key)) return { ok: false, error: "Task dependency cycle" };
  }

  if (Date.parse(scope.deadline) <= Date.now()) {
    return { ok: false, error: "Run deadline is in the past" };
  }
  return { ok: true };
}

export function validateActions(actions: unknown[], scope: PolicyScope): PolicyResult {
  const allowedFields: Record<OperationName, string[]> = {
    create_tasks: ["operation", "tasks"],
    start_ready: ["operation", "limit"],
    read_worker: ["operation", "dispatchId"],
    send_worker: ["operation", "dispatchId", "message"],
    cancel_task: ["operation", "taskId", "dispatchId"],
    reply_question: ["operation", "messageId", "answer"],
    ask_user: ["operation", "question"],
    finish: ["operation", "summary"],
  };
  for (const [index, action] of actions.entries()) {
    if (!action || typeof action !== "object" || Array.isArray(action)) {
      return { ok: false, error: "Action must be an object" };
    }
    const record = action as Record<string, unknown>;
    const operation = record.operation;
    if (typeof operation !== "string" || !Object.hasOwn(allowedFields, operation)) {
      return { ok: false, error: "Unknown operation" };
    }
    if (!scope.allowedOperations.includes(operation as OperationName)) {
      return { ok: false, error: `Operation not in scope: ${operation}` };
    }
    if ((operation === "ask_user" || operation === "finish") && index !== actions.length - 1) {
      return { ok: false, error: `${operation} must be the final action` };
    }
    if (operation === "start_ready" && index !== actions.length - 1) {
      return { ok: false, error: "start_ready must be the final action" };
    }
    if (
      operation === "ask_user" || operation === "finish"
    ) {
      const needsResultRoundTrip = actions.slice(0, index).some((previous) =>
        !!previous
        && typeof previous === "object"
        && !Array.isArray(previous)
        && ["create_tasks", "start_ready", "read_worker"].includes(
          (previous as Record<string, unknown>).operation as string,
        ),
      );
      if (needsResultRoundTrip) {
        return { ok: false, error: `${operation} must follow a separate Gemini result round-trip` };
      }
    }
    const unknown = Object.keys(record).filter((key) => !allowedFields[operation as OperationName].includes(key));
    if (unknown.length > 0) return { ok: false, error: `Unknown fields for ${operation}` };
    if (operation === "create_tasks") {
      if (!Array.isArray(record.tasks)) return { ok: false, error: "create_tasks.tasks must be an array" };
      const result = validateTaskSpecs(record.tasks, scope);
      if (!result.ok) return result;
    } else {
      const textFields: Partial<Record<OperationName, string>> = {
        send_worker: "message",
        reply_question: "answer",
        ask_user: "question",
        finish: "summary",
      };
      const textField = textFields[operation as OperationName];
      if (textField && (typeof record[textField] !== "string" || !(record[textField] as string).trim())) {
        return { ok: false, error: `${operation}.${textField} must be a non-empty string` };
      }
      if (operation === "start_ready" && record.limit !== undefined
        && (!Number.isSafeInteger(record.limit) || (record.limit as number) < 1)) {
        return { ok: false, error: "start_ready.limit must be a positive integer" };
      }
      if (operation === "read_worker" && (typeof record.dispatchId !== "string" || !record.dispatchId)) {
        return { ok: false, error: "read_worker.dispatchId must be a non-empty string" };
      }
      if (operation === "send_worker" && (typeof record.dispatchId !== "string" || !record.dispatchId)) {
        return { ok: false, error: "send_worker.dispatchId must be a non-empty string" };
      }
      if (operation === "cancel_task") {
        const hasTaskId = typeof record.taskId === "string" && record.taskId.length > 0;
        const hasDispatchId = typeof record.dispatchId === "string" && record.dispatchId.length > 0;
        if (hasTaskId === hasDispatchId) {
          return { ok: false, error: "cancel_task requires exactly one taskId or dispatchId" };
        }
      }
      if (operation === "reply_question" && (typeof record.messageId !== "string" || !record.messageId)) {
        return { ok: false, error: "reply_question.messageId must be a non-empty string" };
      }
    }
  }
  return { ok: true };
}
