import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { dirname, isAbsolute, resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { validateCoordinatorIdentity } from "./identity.js";

const MAX_BODY_BYTES = 24 * 1024;
const MAX_OUTPUT_BYTES = 256 * 1024;
const CLI_PATH = fileURLToPath(new URL("./cli.js", import.meta.url));
const PUBLIC_DIRECTORY = fileURLToPath(new URL("../../public/", import.meta.url));

interface RunConfig {
  runId: string;
  repository: string;
  journalDir: string;
}

interface TurnConfig extends RunConfig {
  relayHandle: string;
  pageId: string;
  conversationUrl: string;
  prompt: string;
  allowWorkerStart: boolean;
}

interface UiOptions {
  orcaCommand?: string;
  environment?: string;
}

class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export function createLocalUiServer(options: UiOptions = {}): Server {
  const orcaCommand = options.orcaCommand || process.env.ORCA_CLI_COMMAND || "orca";
  const environment = options.environment || process.env.ORCA_ENVIRONMENT || "local";
  const configuredHandle = process.env.ORCA_COORDINATOR_HANDLE || process.env.ORCA_TERMINAL_HANDLE;
  const defaultCoordinatorHandle = configuredHandle
    && /^orca_session_id:[a-zA-Z0-9-]+$/.test(configuredHandle)
    ? configuredHandle
    : undefined;
  let operationInFlight = false;
  let allowedHosts = new Set<string>();
  let allowedOrigins = new Set<string>();

  const server = createServer(async (request, response) => {
    setSecurityHeaders(response);
    try {
      const requestHost = request.headers.host;
      if (!requestHost || !allowedHosts.has(requestHost)) {
        throw new HttpError(421, "This server only accepts localhost requests");
      }

      if (request.method === "GET") {
        await serveStatic(request, response);
        return;
      }

      if (request.method !== "POST" || !request.url?.startsWith("/api/")) {
        throw new HttpError(404, "Not found");
      }
      if (!request.headers.origin || !allowedOrigins.has(request.headers.origin)) {
        throw new HttpError(403, "API requests must come from this localhost page");
      }

      const body = await readJsonBody(request);
      const result = await withExclusiveOperation(async () => {
        switch (request.url) {
          case "/api/context":
            return detectCurrentContext(orcaCommand, environment, !!defaultCoordinatorHandle);
          case "/api/tabs":
            return listGeminiTabs(orcaCommand, environment);
          case "/api/control":
            return controlRun(readControlCommand(body), readRunConfig(body));
          case "/api/turn":
            return sendTurn(body, defaultCoordinatorHandle);
          default:
            throw new HttpError(404, "Unknown API action");
        }
      });
      sendJson(response, 200, { ok: true, result });
    } catch (error) {
      const status = error instanceof HttpError ? error.statusCode : 500;
      sendJson(response, status, {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  });

  server.on("listening", () => {
    const address = server.address();
    if (!address || typeof address === "string") return;
    const port = address.port;
    allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    allowedOrigins = new Set([
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
    ]);
  });

  return server;

  async function withExclusiveOperation<T>(operation: () => Promise<T>): Promise<T> {
    if (operationInFlight) throw new HttpError(409, "Another bridge operation is still running");
    operationInFlight = true;
    try {
      return await operation();
    } finally {
      operationInFlight = false;
    }
  }
}

export async function listenLocalUiServer(port = readPort()): Promise<Server> {
  const server = createLocalUiServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });
  return server;
}

async function serveStatic(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const assets: Record<string, { file: string; contentType: string }> = {
    "/": { file: "index.html", contentType: "text/html; charset=utf-8" },
    "/app.js": { file: "app.js", contentType: "text/javascript; charset=utf-8" },
    "/styles.css": { file: "styles.css", contentType: "text/css; charset=utf-8" },
  };
  const pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  const asset = assets[pathname];
  if (!asset) throw new HttpError(404, "Not found");
  const content = await readFile(`${PUBLIC_DIRECTORY}${asset.file}`);
  response.writeHead(200, {
    "Content-Type": asset.contentType,
    "Content-Length": content.byteLength,
    "Cache-Control": "no-store",
  });
  response.end(content);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const contentType = request.headers["content-type"] ?? "";
  if (!contentType.toLowerCase().startsWith("application/json")) {
    throw new HttpError(415, "Send JSON with Content-Type: application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += part.byteLength;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Request body is too large");
    chunks.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "Invalid JSON request body");
  }
}

async function detectCurrentContext(
  orcaCommand: string,
  environment: string,
  hasCoordinatorHandle: boolean,
): Promise<unknown> {
  const worktreePath = (await runProcess("git", ["rev-parse", "--show-toplevel"], "", 5_000)).trim();
  const commonDirectory = resolve(
    process.cwd(),
    (await runProcess("git", ["rev-parse", "--git-common-dir"], "", 5_000)).trim(),
  );
  const registeredRoot = dirname(commonDirectory);
  const repoReceipt = record(parseBridgeOutput(await runProcess(
    orcaCommand,
    ["repo", "list", "--environment", environment, "--json"],
    "",
    30_000,
  )));
  const repoRows = record(repoReceipt.result).repos;
  if (!Array.isArray(repoRows)) throw new Error("Orca returned an invalid repository list");
  const registeredRepo = repoRows.find((item) => {
    const row = record(item);
    return typeof row.path === "string" && resolve(row.path) === registeredRoot;
  });
  const registeredRepoPath = record(registeredRepo).path;
  const repository = typeof registeredRepoPath === "string" ? registeredRepoPath : undefined;

  let currentRun: { runId: string; objective?: string } | undefined;
  let runMessage: string | undefined;
  try {
    const receipt = record(parseBridgeOutput(await runProcess(
      orcaCommand,
      ["orchestration", "run-current", "--environment", environment, "--json"],
      "",
      30_000,
    )));
    const result = record(receipt.result);
    if (typeof result.runId === "string" && /^run_[a-zA-Z0-9]+$/.test(result.runId)) {
      currentRun = {
        runId: result.runId,
        ...(typeof result.objective === "string" ? { objective: result.objective } : {}),
      };
    } else {
      runMessage = "No Run is bound to the current Orca context.";
    }
  } catch (error) {
    runMessage = error instanceof Error ? error.message : String(error);
  }

  let tabs: unknown[] = [];
  let tabsMessage: string | undefined;
  try {
    tabs = await listGeminiTabs(orcaCommand, environment);
  } catch (error) {
    tabsMessage = error instanceof Error ? error.message : String(error);
  }
  return {
    worktreePath,
    repository,
    repositoryMessage: repository
      ? undefined
      : `No registered Orca repository matches ${registeredRoot}.`,
    journalDir: resolve(process.cwd(), ".orca-bridge"),
    currentRun,
    runMessage,
    tabs,
    tabsMessage,
    hasCoordinatorHandle,
  };
}

function readControlCommand(value: unknown): "status" | "reconcile" | "pause" | "resume" {
  const command = record(value).command;
  if (command === "status" || command === "reconcile" || command === "pause" || command === "resume") {
    return command;
  }
  throw new HttpError(400, "Unsupported Run action");
}

function readRunConfig(value: unknown): RunConfig {
  const body = record(value);
  const runId = requiredString(body.runId, "Run ID", 128);
  const repository = requiredString(body.repository, "Repository path", 4096);
  const journalDir = requiredString(body.journalDir, "Journal directory", 4096);
  if (!/^run_[a-zA-Z0-9]+$/.test(runId)) throw new HttpError(400, "Invalid Run ID");
  if (!isAbsolute(repository)) throw new HttpError(400, "Repository path must be absolute");
  if (!isAbsolute(journalDir)) throw new HttpError(400, "Journal directory must be absolute");
  return { runId, repository, journalDir };
}

function readTurnConfig(value: unknown, defaultCoordinatorHandle?: string): TurnConfig {
  const body = record(value);
  const runConfig = readRunConfig(body);
  const submittedHandle = typeof body.relayHandle === "string" && body.relayHandle.trim()
    ? body.relayHandle.trim()
    : defaultCoordinatorHandle;
  const relayHandle = requiredString(submittedHandle, "Coordinator handle", 256);
  const pageId = requiredString(body.pageId, "Gemini tab", 256);
  const conversationUrl = requiredString(body.conversationUrl, "Gemini conversation URL", 2048);
  const prompt = requiredString(body.prompt, "Prompt", 12_288);
  const identity = validateCoordinatorIdentity(relayHandle, runConfig.runId);
  if (!identity.ok) throw new HttpError(400, identity.error);
  if (/[\u0000-\u001f]/.test(pageId)) throw new HttpError(400, "Invalid Gemini tab ID");
  if (Buffer.byteLength(prompt, "utf8") > 12_288) throw new HttpError(400, "Prompt exceeds the 12 KB limit");
  if (typeof body.allowWorkerStart !== "boolean") {
    throw new HttpError(400, "Worker-start setting must be an explicit yes or no");
  }

  let url: URL;
  try {
    url = new URL(conversationUrl);
  } catch {
    throw new HttpError(400, "Invalid Gemini conversation URL");
  }
  if (url.origin !== "https://gemini.google.com" || !/^\/app(?:\/[^/]+)?\/?$/.test(url.pathname)) {
    throw new HttpError(400, "Choose an active Gemini home or conversation tab");
  }
  return {
    ...runConfig,
    relayHandle,
    pageId,
    conversationUrl,
    prompt,
    allowWorkerStart: body.allowWorkerStart,
  };
}

async function controlRun(
  command: "status" | "reconcile" | "pause" | "resume",
  config: RunConfig,
): Promise<unknown> {
  const args = [
    command,
    config.runId,
    "--repository",
    config.repository,
    "--journal-dir",
    config.journalDir,
  ];
  return parseBridgeOutput(await runProcess(process.execPath, [CLI_PATH, ...args], "", 30_000));
}

async function sendTurn(value: unknown, defaultCoordinatorHandle?: string): Promise<unknown> {
  const config = readTurnConfig(value, defaultCoordinatorHandle);
  const status = record(parseBridgeOutput(await runProcess(process.execPath, [
    CLI_PATH,
    "status",
    config.runId,
    "--repository",
    config.repository,
    "--journal-dir",
    config.journalDir,
  ], "", 30_000)));
  const statusData = record(status.status);
  const currentTurn = statusData.turn;
  if (typeof currentTurn !== "number" || !Number.isSafeInteger(currentTurn) || currentTurn < 0) {
    throw new Error("Bridge returned an invalid Run turn");
  }
  const args = [
    CLI_PATH,
    "turn",
    config.runId,
    "--relay-handle",
    config.relayHandle,
    "--page",
    config.pageId,
    "--conversation-url",
    config.conversationUrl,
    "--request-id",
    `ui-${randomUUID()}`,
    "--turn-id",
    String(currentTurn + 1),
    "--repository",
    config.repository,
    "--journal-dir",
    config.journalDir,
  ];
  if (config.allowWorkerStart) args.push("--allow-throwaway-worker-start");
  return parseBridgeOutput(await runProcess(process.execPath, args, config.prompt, 180_000));
}

async function listGeminiTabs(orcaCommand: string, environment: string): Promise<unknown[]> {
  const output = await runProcess(
    orcaCommand,
    ["tab", "list", "--environment", environment, "--json"],
    "",
    30_000,
  );
  const receipt = record(parseBridgeOutput(output));
  const result = record(receipt.result);
  if (!Array.isArray(result.tabs)) throw new Error("Orca returned an invalid tab list");
  return result.tabs.flatMap((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return [];
    const tab = item as Record<string, unknown>;
    if (
      typeof tab.browserPageId !== "string"
      || typeof tab.url !== "string"
      || typeof tab.active !== "boolean"
    ) return [];
    try {
      if (new URL(tab.url).origin !== "https://gemini.google.com") return [];
    } catch {
      return [];
    }
    return [{
      pageId: tab.browserPageId,
      url: tab.url,
      active: tab.active,
    }];
  });
}

function runProcess(
  executable: string,
  args: string[],
  stdinText: string,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      shell: false,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.kill("SIGTERM");
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error("Command timed out")), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      size += Buffer.byteLength(chunk, "utf8");
      if (size > MAX_OUTPUT_BYTES) {
        fail(new Error("Command output exceeded the size limit"));
        return;
      }
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      size += Buffer.byteLength(chunk, "utf8");
      if (size > MAX_OUTPUT_BYTES) {
        fail(new Error("Command output exceeded the size limit"));
        return;
      }
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.on("error", fail);
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        reject(commandError(stderr || stdout, code));
        return;
      }
      resolve(stdout);
    });
    child.stdin.end(stdinText);
  });
}

function commandError(output: string, code: number | null): Error {
  try {
    const parsed: unknown = JSON.parse(output);
    const error = record(record(parsed).error);
    if (typeof error.message === "string") return new Error(error.message);
    if (typeof record(parsed).error === "string") return new Error(record(parsed).error as string);
  } catch {
    // Keep the command output below as the useful diagnostic.
  }
  return new Error(output.trim() || `Command exited with code ${String(code)}`);
}

function parseBridgeOutput(output: string): unknown {
  try {
    return JSON.parse(output) as unknown;
  } catch {
    throw new Error("Bridge returned invalid JSON output");
  }
}

function requiredString(value: unknown, label: string, maxLength: number): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new HttpError(400, `${label} is required`);
  }
  if (value.length > maxLength) throw new HttpError(400, `${label} exceeds the length limit`);
  return value;
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

function sendJson(response: ServerResponse, statusCode: number, value: unknown): void {
  const body = Buffer.from(JSON.stringify(value));
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
  });
  response.end(body);
}

function setSecurityHeaders(response: ServerResponse): void {
  response.setHeader("Content-Security-Policy", [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "));
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
}

function readPort(): number {
  const value = process.env.ORCA_BRIDGE_UI_PORT;
  if (value === undefined) return 4173;
  const port = Number(value);
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new Error("ORCA_BRIDGE_UI_PORT must be an integer from 1 to 65535");
  }
  return port;
}
