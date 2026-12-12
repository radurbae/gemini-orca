import { spawn } from "node:child_process";

export interface GeminiBinding {
  pageId: string;
  conversationUrl: string;
  sessionId: string;
}

export interface GeminiObservation {
  responseCount: number;
  codeBlocks: string[];
  renderedText: string;
  busy: boolean;
  activeTab: boolean;
  url: string;
  composerText: string;
}

export interface GeminiStableResponse {
  codeText: string;
  renderedText: string;
  responseCount?: number;
}

export class GeminiResponsePendingError extends Error {}

export type BindingResult =
  | { ok: true }
  | { ok: false; error: string };

export function validateBinding(
  actualUrl: string,
  binding: GeminiBinding,
  activeTab: boolean,
): BindingResult {
  if (!activeTab) return { ok: false, error: "Gemini tab is not active" };
  if (actualUrl !== binding.conversationUrl) {
    return { ok: false, error: "Conversation URL mismatch" };
  }
  return { ok: true };
}

export function encodeOutbound(text: string): string {
  return JSON.stringify(text).slice(1, -1);
}

export function decodeOutboundOnce(encoded: string): string {
  return JSON.parse(`"${encoded}"`) as string;
}

export function extractCompletedCode(
  first: GeminiObservation,
  second: GeminiObservation,
  expectedRequestId: string,
  expectedActionCount: number,
): { ok: true; codeText: string } | { ok: false; error: string } {
  const stable = extractStableResponse(first, second);
  if (!stable.ok) return stable;
  const sentinel = `END-ENVELOPE ${expectedRequestId} ${expectedActionCount}`;
  if (!stable.response.renderedText.trimEnd().endsWith(sentinel)) {
    return { ok: false, error: "Missing or mismatched sentinel" };
  }
  return { ok: true, codeText: stable.response.codeText };
}

function extractStableResponse(
  first: GeminiObservation,
  second: GeminiObservation,
): { ok: true; response: GeminiStableResponse } | { ok: false; error: string } {
  if (first.url !== second.url) return { ok: false, error: "URL changed between reads" };
  if (first.responseCount !== second.responseCount) {
    return { ok: false, error: "Response count changed between reads" };
  }
  if (first.busy || second.busy) return { ok: false, error: "Response is still running" };
  if (!first.activeTab || !second.activeTab) return { ok: false, error: "Gemini tab became inactive" };
  if (first.codeBlocks.length !== 1 || second.codeBlocks.length !== 1) {
    return { ok: false, error: "Expected exactly one code block" };
  }
  if (first.codeBlocks[0] !== second.codeBlocks[0]) {
    return { ok: false, error: "Code block changed between reads" };
  }
  if (first.renderedText !== second.renderedText) {
    return { ok: false, error: "Rendered response changed between reads" };
  }
  return {
    ok: true,
    response: {
      codeText: second.codeBlocks[0],
      renderedText: second.renderedText,
      responseCount: second.responseCount,
    },
  };
}

function normalizeComposerText(text: string): string {
  return text.replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
}

export interface GeminiBrowserPort {
  observe(binding: GeminiBinding): Promise<GeminiObservation>;
  fillComposer(binding: GeminiBinding, text: string): Promise<void>;
  submitComposer(binding: GeminiBinding): Promise<void>;
  waitForConversation?(binding: GeminiBinding): Promise<string>;
}

export class GeminiWebConnector {
  private submittedResponseCount?: number;

  constructor(
    private readonly browser: GeminiBrowserPort,
    private binding: GeminiBinding,
  ) {}

  async observe(): Promise<GeminiObservation> {
    const observation = await this.browser.observe(this.binding);
    const bindingResult = validateBinding(
      observation.url,
      this.binding,
      observation.activeTab,
    );
    if (!bindingResult.ok) throw new Error(bindingResult.error);
    return observation;
  }

  async submitPrompt(text: string): Promise<void> {
    if (!text.trim()) throw new Error("Prompt must not be empty");
    const path = new URL(this.binding.conversationUrl).pathname;
    const isHome = /^\/app\/?$/.test(path);
    if (!isHome && !/^\/app\/[^/]+\/?$/.test(path)) {
      throw new Error("Gemini binding must use a home or conversation URL");
    }
    if (isHome && !this.browser.waitForConversation) {
      throw new Error("Open an existing Gemini conversation before submitting");
    }

    const before = await this.observe();
    if (before.busy) throw new Error("Gemini is still generating");
    if (normalizeComposerText(before.composerText) !== "") {
      throw new Error("Gemini composer is not empty");
    }

    await this.browser.fillComposer(this.binding, text);

    const filled = await this.observe();
    if (filled.busy || filled.responseCount !== before.responseCount) {
      throw new Error("Gemini page changed while filling the composer");
    }
    if (normalizeComposerText(filled.composerText) !== normalizeComposerText(text)) {
      throw new Error("Gemini composer did not retain the prompt");
    }

    this.submittedResponseCount = before.responseCount;
    await this.browser.submitComposer(this.binding);
    if (isHome) {
      const conversationUrl = await this.browser.waitForConversation?.(this.binding);
      if (!conversationUrl) throw new Error("Gemini did not open a conversation after submission");
      this.binding = { ...this.binding, conversationUrl };
    }
  }

  async readCompletedCode(
    expectedRequestId: string,
    expectedActionCount: number,
  ): Promise<string> {
    const response = await this.readStableResponse();
    const sentinel = `END-ENVELOPE ${expectedRequestId} ${expectedActionCount}`;
    if (!response.renderedText.trimEnd().endsWith(sentinel)) {
      throw new Error("Missing or mismatched sentinel");
    }
    return response.codeText;
  }

  async readStableResponse(): Promise<GeminiStableResponse> {
    const first = await this.observe();
    const second = await this.observe();
    const result = extractStableResponse(first, second);
    if (result.ok) return result.response;
    if (
      result.error === "Response count changed between reads"
      || result.error === "Response is still running"
      || result.error === "Expected exactly one code block"
      || result.error === "Code block changed between reads"
      || result.error === "Rendered response changed between reads"
    ) {
      throw new GeminiResponsePendingError(result.error);
    }
    throw new Error(result.error);
  }

  async waitForStableResponse(options: {
    timeoutMs?: number;
    pollIntervalMs?: number;
  } = {}): Promise<GeminiStableResponse> {
    const timeoutMs = options.timeoutMs ?? 120_000;
    const pollIntervalMs = options.pollIntervalMs ?? 1_000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) {
      throw new Error("Invalid Gemini response timeout");
    }
    if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 1) {
      throw new Error("Invalid Gemini response poll interval");
    }
    if (this.submittedResponseCount === undefined) {
      throw new Error("Submit a Gemini prompt before waiting for its response");
    }
    const deadline = Date.now() + timeoutMs;
    while (true) {
      try {
        const response = await this.readStableResponse();
        if (
          response.responseCount === undefined
          || response.responseCount <= this.submittedResponseCount
        ) {
          throw new GeminiResponsePendingError("Waiting for the new Gemini response");
        }
        return response;
      } catch (error) {
        if (!(error instanceof GeminiResponsePendingError)) throw error;
        if (Date.now() >= deadline) {
          throw new Error("Timed out waiting for a stable Gemini response", { cause: error });
        }
        await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
      }
    }
  }
}

interface OrcaReceipt {
  ok: boolean;
  result?: unknown;
  error?: { code?: string; message?: string };
}

interface OrcaTab {
  browserPageId: string;
  url: string;
  active: boolean;
}

const COMPOSER_SELECTOR = '[role="textbox"][aria-label="Enter a prompt for Gemini"]';
const OBSERVATION_EXPRESSION = `(() => {
  const responses = Array.from(document.querySelectorAll("model-response"));
  const last = responses.at(-1);
  const composer = document.querySelector(${JSON.stringify(COMPOSER_SELECTOR)});
  return JSON.stringify({
    responseCount: responses.length,
    codeBlocks: last ? Array.from(last.querySelectorAll("pre code"), node => node.textContent ?? "") : [],
    renderedText: last?.innerText ?? "",
    busy: Boolean(document.querySelector('button[aria-label*="Stop"]')),
    url: location.href,
    composerText: composer?.innerText ?? ""
  });
})()`;

function parseObservation(value: unknown): Omit<GeminiObservation, "activeTab"> {
  if (!value || typeof value !== "object") {
    throw new Error("Orca browser returned an invalid Gemini observation");
  }
  const record = value as Record<string, unknown>;
  const responseCount = record.responseCount;
  const rawCodeBlocks = record.codeBlocks;
  if (
    typeof responseCount !== "number"
    || !Number.isSafeInteger(responseCount)
    || responseCount < 0
    || !Array.isArray(rawCodeBlocks)
    || typeof record.renderedText !== "string"
    || typeof record.busy !== "boolean"
    || typeof record.url !== "string"
    || typeof record.composerText !== "string"
  ) {
    throw new Error("Orca browser returned an invalid Gemini observation");
  }
  const codeBlocks: string[] = [];
  for (const block of rawCodeBlocks) {
    if (typeof block !== "string") {
      throw new Error("Orca browser returned an invalid Gemini observation");
    }
    codeBlocks.push(block);
  }
  return {
    responseCount,
    codeBlocks,
    renderedText: record.renderedText,
    busy: record.busy,
    url: record.url,
    composerText: record.composerText,
  };
}

export class OrcaGeminiBrowserPort implements GeminiBrowserPort {
  constructor(
    private readonly executable = "orca",
    private readonly environment = "local",
  ) {}

  async observe(binding: GeminiBinding): Promise<GeminiObservation> {
    const before = await this.#assertBoundTab(binding);
    const receipt = await this.#call([
      "eval",
      "--page", binding.pageId,
      "--expect-url", binding.conversationUrl,
      "--expression", OBSERVATION_EXPRESSION,
    ]);
    const result = receipt.result;
    const encoded = result && typeof result === "object" && "result" in result
      ? result.result
      : undefined;
    if (typeof encoded !== "string") {
      throw new Error("Orca browser returned an invalid Gemini observation");
    }

    let decoded: unknown;
    try {
      decoded = JSON.parse(encoded) as unknown;
    } catch {
      throw new Error("Orca browser returned malformed Gemini observation JSON");
    }
    const observation = parseObservation(decoded);
    const after = await this.#assertBoundTab(binding);
    return {
      ...observation,
      activeTab: before.active && after.active && before.url === after.url,
    };
  }

  async fillComposer(binding: GeminiBinding, text: string): Promise<void> {
    await this.#assertBoundTab(binding);
    await this.#call([
      "fill",
      "--page", binding.pageId,
      "--expect-url", binding.conversationUrl,
      "--selector", COMPOSER_SELECTOR,
      "--value-stdin",
    ], text);
  }

  async submitComposer(binding: GeminiBinding): Promise<void> {
    await this.#assertBoundTab(binding);
    await this.#call([
      "keypress",
      "--page", binding.pageId,
      "--expect-url", binding.conversationUrl,
      "--key", "Enter",
    ]);
  }

  async waitForConversation(binding: GeminiBinding): Promise<string> {
    if (!/^\/app\/?$/.test(new URL(binding.conversationUrl).pathname)) {
      throw new Error("Conversation creation can only start from the Gemini home page");
    }
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      const receipt = await this.#call(["tab", "list"]);
      const result = receipt.result;
      if (!result || typeof result !== "object" || !("tabs" in result) || !Array.isArray(result.tabs)) {
        throw new Error("Orca browser returned an invalid tab list");
      }
      const tab = result.tabs.find((item): item is OrcaTab =>
        !!item
        && typeof item === "object"
        && "browserPageId" in item
        && item.browserPageId === binding.pageId
        && "url" in item
        && typeof item.url === "string"
        && "active" in item
        && typeof item.active === "boolean",
      );
      if (!tab) throw new Error("Bound Gemini tab is unavailable");
      if (!tab.active) throw new Error("Gemini tab is not active");
      const actual = new URL(tab.url);
      if (actual.origin !== "https://gemini.google.com") {
        throw new Error("Gemini tab navigated away from Gemini");
      }
      if (/^\/app\/[^/]+\/?$/.test(actual.pathname)) return tab.url;
      if (!/^\/app\/?$/.test(actual.pathname)) {
        throw new Error("Gemini tab navigated to an unexpected page");
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error("Timed out waiting for Gemini to open a conversation");
  }

  async #assertBoundTab(binding: GeminiBinding): Promise<OrcaTab> {
    const url = new URL(binding.conversationUrl);
    const validPath = /^\/app\/?$/.test(url.pathname) || /^\/app\/[^/]+\/?$/.test(url.pathname);
    if (url.origin !== "https://gemini.google.com" || !validPath) {
      throw new Error("Gemini binding must use a gemini.google.com/app URL");
    }
    if (!binding.pageId || !binding.sessionId) {
      throw new Error("Gemini binding is incomplete");
    }

    const receipt = await this.#call(["tab", "list"]);
    const result = receipt.result;
    if (!result || typeof result !== "object" || !("tabs" in result) || !Array.isArray(result.tabs)) {
      throw new Error("Orca browser returned an invalid tab list");
    }
    const tab = result.tabs.find((item): item is OrcaTab =>
      !!item
      && typeof item === "object"
      && "browserPageId" in item
      && item.browserPageId === binding.pageId
      && "url" in item
      && typeof item.url === "string"
      && "active" in item
      && typeof item.active === "boolean",
    );
    if (!tab) throw new Error("Bound Gemini tab is unavailable");
    if (tab.url !== binding.conversationUrl) {
      throw new Error("Conversation URL mismatch");
    }
    if (!tab.active) throw new Error("Gemini tab is not active");
    return tab;
  }

  async #call(args: string[], stdinText?: string): Promise<OrcaReceipt> {
    return new Promise((resolve, reject) => {
      const child = spawn(
        this.executable,
        [...args, "--environment", this.environment, "--json"],
        { shell: false, stdio: ["pipe", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        child.kill("SIGTERM");
        reject(error);
      };
      const timeout = setTimeout(
        () => fail(new Error("Orca browser command timed out")),
        15_000,
      );
      const input = child.stdin;
      const output = child.stdout;
      const errorOutput = child.stderr;
      if (!input || !output || !errorOutput) {
        fail(new Error("Orca browser process streams are unavailable"));
        return;
      }
      output.setEncoding("utf8");
      errorOutput.setEncoding("utf8");
      input.end(stdinText ?? "");
      output.on("data", (chunk: string) => {
        if (settled) return;
        stdout += chunk;
        if (Buffer.byteLength(stdout, "utf8") > 1_000_000) {
          fail(new Error("Orca browser response exceeded the size limit"));
        }
      });
      errorOutput.on("data", (chunk: string) => { stderr += chunk; });
      input.on("error", (error) => fail(error));
      child.on("error", (error) => fail(error));
      child.on("close", (code) => {
        if (settled) return;
        clearTimeout(timeout);
        let decoded: unknown;
        try {
          decoded = JSON.parse(stdout) as unknown;
        } catch {
          reject(new Error(stderr || "Orca browser returned invalid JSON"));
          return;
        }
        if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
          reject(new Error("Orca browser returned an invalid receipt"));
          return;
        }
        const receipt = decoded as OrcaReceipt;
        if (code !== 0 || receipt.ok !== true) {
          const message = receipt.error && typeof receipt.error.message === "string"
            ? receipt.error.message
            : stderr || `Orca browser command failed with exit code ${code}`;
          reject(new Error(message));
          return;
        }
        resolve(receipt);
      });
    });
  }
}
