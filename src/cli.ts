import { GeminiWebConnector, OrcaGeminiBrowserPort } from "./gemini-browser.js";
import { GeminiOrcaRuntime } from "./gemini-orca-runtime.js";
import { validateCoordinatorIdentity } from "./identity.js";
import { Journal } from "./journal.js";
import { OrcaAdapter } from "./orca.js";
import { Coordinator } from "./coordinator.js";
import type { OperationName, PolicyScope } from "./policy.js";

async function main(): Promise<void> {
  const [command = "status", runId = "", ...args] = process.argv.slice(2);
  if (command === "turn") {
    await runTurn(runId, args);
    return;
  }
  if (!runId) throw new Error("Run ID is required");

  const journal = new Journal(".orca-bridge");
  await journal.load();
  const orca = new OrcaAdapter(process.env.ORCA_CLI_COMMAND || "orca", process.env.ORCA_ENVIRONMENT || "local");
  const scope = makeScope(["read_worker", "ask_user", "finish"]);
  const coordinator = new Coordinator(runId, journal, orca, scope);
  if (command === "status") {
    console.log(JSON.stringify({ ok: true, status: coordinator.status() }));
    return;
  }
  if (command === "reconcile") {
    console.log(JSON.stringify(await coordinator.reconcile()));
    return;
  }
  if (command === "pause") {
    coordinator.pause("User paused");
    console.log(JSON.stringify({ ok: true, status: coordinator.status() }));
    return;
  }
  if (command === "resume") {
    coordinator.resume();
    console.log(JSON.stringify({ ok: true, status: coordinator.status() }));
    return;
  }
  throw new Error(`Unknown command: ${command}`);
}

async function runTurn(runId: string, args: string[]): Promise<void> {
  if (!runId) throw new Error("Run ID is required");
  const flags = parseFlags(args, new Set(["allow-throwaway-worker-start"]));
  const allowedFlags = new Set([
    "allow-throwaway-worker-start",
    "relay-handle",
    "session-id",
    "page",
    "conversation-url",
    "request-id",
    "turn-id",
  ]);
  for (const name of flags.keys()) {
    if (!allowedFlags.has(name)) throw new Error(`Unknown option: --${name}`);
  }
  const relayHandle = requiredFlag(flags, "relay-handle");
  const identity = validateCoordinatorIdentity(relayHandle, runId);
  if (!identity.ok) throw new Error(identity.error);
  const sessionId = optionalFlag(flags, "session-id") ?? identity.identity.sessionId;
  if (!sessionId) throw new Error("Missing coordinator session ID");
  const pageId = requiredFlag(flags, "page");
  const conversationUrl = requiredFlag(flags, "conversation-url");
  const requestId = requiredFlag(flags, "request-id");
  const turnId = Number(requiredFlag(flags, "turn-id"));
  if (!Number.isSafeInteger(turnId) || turnId < 1) throw new Error("Invalid --turn-id");
  const allowWorkerStart = flags.get("allow-throwaway-worker-start") === true;
  if (allowWorkerStart) {
    console.error("WARNING: worker-start is enabled for this throwaway run only; Orca does not enforce read-only shell or no-push restrictions.");
  }
  const allowedOperations: OperationName[] = allowWorkerStart
    ? ["create_tasks", "start_ready", "read_worker", "ask_user", "finish"]
    : ["read_worker", "ask_user", "finish"];
  const scope = makeScope(allowedOperations, 1, 1);
  const binding = { pageId, conversationUrl, sessionId };
  const executable = process.env.ORCA_CLI_COMMAND || "orca";
  const environment = process.env.ORCA_ENVIRONMENT || "local";
  const gemini = new GeminiWebConnector(
    new OrcaGeminiBrowserPort(executable, environment),
    binding,
  );
  const adapter = new OrcaAdapter(executable, environment);
  const orca = {
    createTask: (id: string, task: Parameters<OrcaAdapter["createTask"]>[1], deps: string[]) =>
      adapter.createTask(id, task, deps, relayHandle),
    listReadyTasks: (id: string) => adapter.listReadyTasks(id),
    activeWorkerCount: (id: string) => adapter.activeWorkerCount(id),
    startTask: (taskId: string, id: string, handle: string, agent: string) =>
      adapter.startTask(taskId, id, handle, agent),
    workerRead: (dispatchId: string) => adapter.workerRead(dispatchId),
  };
  const journal = new Journal(".orca-bridge");
  await journal.load();
  const runtime = new GeminiOrcaRuntime(gemini, orca, journal, {
    runId,
    sessionId,
    relayHandle,
    scope,
    limits: { envelopeBytes: 16_384, actionsPerEnvelope: 8, textPerTurnBytes: 12_288 },
  });
  process.stdin.setEncoding("utf8");
  let prompt = "";
  for await (const chunk of process.stdin) prompt += chunk;
  const result = await runtime.runTurn({ turnId, requestId, prompt });
  console.log(JSON.stringify({ ok: true, result }));
}

function makeScope(
  allowedOperations: OperationName[],
  maxWorkerLaunches = 6,
  maxTasksPerEnvelope = 8,
): PolicyScope {
  return {
    repository: process.cwd(),
    allowedOperations,
    allowedAgents: ["codex"],
    maxConcurrentWorkers: 1,
    maxWorkerLaunches,
    maxTasksPerEnvelope,
    deadline: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
  };
}

function parseFlags(args: string[], booleans: Set<string>): Map<string, string | true> {
  const result = new Map<string, string | true>();
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg?.startsWith("--")) throw new Error(`Unexpected argument: ${arg}`);
    const name = arg.slice(2);
    if (result.has(name)) throw new Error(`Duplicate option: --${name}`);
    if (booleans.has(name)) {
      result.set(name, true);
      continue;
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`Missing value for --${name}`);
    result.set(name, value);
    index += 1;
  }
  return result;
}

function requiredFlag(flags: Map<string, string | true>, name: string): string {
  const value = flags.get(name);
  if (typeof value !== "string" || value.length === 0) throw new Error(`Missing --${name}`);
  return value;
}

function optionalFlag(flags: Map<string, string | true>, name: string): string | undefined {
  const value = flags.get(name);
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length === 0) throw new Error(`Invalid --${name}`);
  return value;
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exitCode = 1;
});
