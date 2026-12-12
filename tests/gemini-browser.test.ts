import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, chmod, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  decodeOutboundOnce,
  encodeOutbound,
  extractCompletedCode,
  GeminiResponsePendingError,
  GeminiWebConnector,
  OrcaGeminiBrowserPort,
  validateBinding,
  type GeminiBrowserPort,
  type GeminiObservation,
} from "../src/gemini-browser.js";

const binding = {
  pageId: "page-1",
  conversationUrl: "https://gemini.google.com/app/test",
  sessionId: "session-1",
};

test("binds exact URL and requires active tab", () => {
  assert.equal(validateBinding(binding.conversationUrl, binding, true).ok, true);
  assert.equal(validateBinding("https://gemini.google.com/app/other", binding, true).ok, false);
  assert.equal(validateBinding(binding.conversationUrl, binding, false).ok, false);
});

test("encodes newline-bearing data for one-line composer input", () => {
  const text = 'first\n{"café":"日本語"}\nthird';
  const encoded = encodeOutbound(text);
  assert.equal(encoded.includes("\n"), false);
  assert.equal(decodeOutboundOnce(encoded), text);
});

test("requires two stable completed observations", () => {
  const first: GeminiObservation = {
    responseCount: 2,
    codeBlocks: ['{"turnId":2}'],
    renderedText: "END-ENVELOPE req-2 1",
    busy: false,
    activeTab: true,
    url: binding.conversationUrl,
    composerText: "",
  };
  const second = { ...first };
  assert.deepEqual(extractCompletedCode(first, second, "req-2", 1), {
    ok: true,
    codeText: '{"turnId":2}',
  });
  assert.equal(extractCompletedCode(first, { ...second, busy: true }, "req-2", 1).ok, false);
});

test("waits for a response newer than the one present before submission", async () => {
  let observations = 0;
  let submitted = false;
  const port: GeminiBrowserPort = {
    async observe() {
      observations += 1;
      const responseCount = !submitted || observations < 5 ? 1 : 2;
      const code = responseCount === 1 ? '{"old":true}' : '{"new":true}';
      return {
        responseCount,
        codeBlocks: [code],
        renderedText: code,
        busy: false,
        activeTab: true,
        url: binding.conversationUrl,
        composerText: observations === 1 ? "" : submitted ? "" : "prompt",
      };
    },
    async fillComposer() {},
    async submitComposer() { submitted = true; },
  };
  const connector = new GeminiWebConnector(port, binding);
  await connector.submitPrompt("prompt");

  const response = await connector.waitForStableResponse({ timeoutMs: 100, pollIntervalMs: 1 });
  assert.equal(response.codeText, '{"new":true}');
  assert.equal(response.responseCount, 2);
});

test("rejects mismatched sentinel and response count", () => {
  const first: GeminiObservation = {
    responseCount: 1,
    codeBlocks: ['{"turnId":1}'],
    renderedText: "END-ENVELOPE req-1 0",
    busy: false,
    activeTab: true,
    url: binding.conversationUrl,
    composerText: "",
  };
  assert.equal(extractCompletedCode(first, { ...first, responseCount: 2 }, "req-1", 0).ok, false);
  assert.equal(extractCompletedCode(first, first, "req-1", 1).ok, false);
});

test("does not write to Gemini when the bound tab is inactive", async () => {
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe() {
      calls.push("observe");
      return {
        responseCount: 0,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: false,
        url: binding.conversationUrl,
        composerText: "",
      };
    },
    async fillComposer() {
      calls.push("fill");
    },
    async submitComposer() {
      calls.push("submit");
    },
  };
  const connector = new GeminiWebConnector(port, binding);

  await assert.rejects(connector.submitPrompt("test"), /Gemini tab is not active/);
  assert.deepEqual(calls, ["observe"]);
});

test("does not submit if the bound page changes while filling the prompt", async () => {
  let observations = 0;
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe() {
      observations += 1;
      return {
        responseCount: 0,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: true,
        url: observations === 1 ? binding.conversationUrl : "https://gemini.google.com/app/other",
        composerText: observations === 1 ? "" : "test",
      };
    },
    async fillComposer() {
      calls.push("fill");
    },
    async submitComposer() {
      calls.push("submit");
    },
  };
  const connector = new GeminiWebConnector(port, binding);

  await assert.rejects(connector.submitPrompt("test"), /Conversation URL mismatch/);
  assert.deepEqual(calls, ["fill"]);
});

test("refuses the home page when the browser cannot confirm a new conversation", async () => {
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe() {
      calls.push("observe");
      return {
        responseCount: 0,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: true,
        url: "https://gemini.google.com/app",
        composerText: "",
      };
    },
    async fillComposer() {
      calls.push("fill");
    },
    async submitComposer() {
      calls.push("submit");
    },
  };
  const homeBinding = {
    ...binding,
    conversationUrl: "https://gemini.google.com/app",
  };

  await assert.rejects(
    new GeminiWebConnector(port, homeBinding).submitPrompt("test"),
    /Open an existing Gemini conversation/,
  );
  assert.deepEqual(calls, []);
});

test("rebinds to the conversation Gemini creates from the home page", async () => {
  const homeBinding = { ...binding, conversationUrl: "https://gemini.google.com/app" };
  const conversationUrl = "https://gemini.google.com/app/new-conversation";
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe(currentBinding) {
      calls.push(`observe:${currentBinding.conversationUrl}`);
      const submitted = calls.includes("submit");
      return {
        responseCount: submitted ? 1 : 0,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: true,
        url: submitted ? conversationUrl : homeBinding.conversationUrl,
        composerText: calls.includes("fill") && !submitted ? "test" : "",
      };
    },
    async fillComposer() { calls.push("fill"); },
    async submitComposer() { calls.push("submit"); },
    async waitForConversation() {
      calls.push("wait-for-conversation");
      return conversationUrl;
    },
  };
  const connector = new GeminiWebConnector(port, homeBinding);

  await connector.submitPrompt("test");
  assert.equal((await connector.observe()).url, conversationUrl);
  assert.ok(calls.includes(`observe:${conversationUrl}`));
  assert.deepEqual(calls.slice(-2), [
    "wait-for-conversation",
    `observe:${conversationUrl}`,
  ]);
});

test("submits only after the prompt is verified in the bound conversation", async () => {
  const conversationBinding = {
    ...binding,
    conversationUrl: "https://gemini.google.com/app/conversation-1",
  };
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe() {
      calls.push("observe");
      const afterFill = calls.includes("fill");
      return {
        responseCount: 1,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: true,
        url: conversationBinding.conversationUrl,
        composerText: afterFill ? "test" : "",
      };
    },
    async fillComposer(_binding, text) {
      assert.equal(text, "test");
      calls.push("fill");
    },
    async submitComposer() {
      calls.push("submit");
    },
  };

  await new GeminiWebConnector(port, conversationBinding).submitPrompt("test");
  assert.deepEqual(calls, ["observe", "fill", "observe", "submit"]);
});

test("accepts Gemini's paragraph formatting without accepting changed prompt text", async () => {
  const prompt = "first line\n\nsecond line";
  const calls: string[] = [];
  const port: GeminiBrowserPort = {
    async observe() {
      const afterFill = calls.includes("fill");
      return {
        responseCount: 0,
        codeBlocks: [],
        renderedText: "",
        busy: false,
        activeTab: true,
        url: binding.conversationUrl,
        composerText: afterFill ? "first line\n\n\nsecond line" : "",
      };
    },
    async fillComposer() { calls.push("fill"); },
    async submitComposer() { calls.push("submit"); },
  };

  await new GeminiWebConnector(port, binding).submitPrompt(prompt);
  assert.deepEqual(calls, ["fill", "submit"]);
});

test("uses exact URL guards and argument arrays for Orca browser actions", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-browser-port-"));
  const executable = join(directory, "fake-orca");
  const callsFile = join(directory, "calls.json");
  const inputFile = join(directory, "stdin.txt");
  const prompt = "hello; do not interpret this as a command";
  try {
    const tabsReceipt = JSON.stringify({
      ok: true,
      result: {
        tabs: [{
          browserPageId: binding.pageId,
          url: binding.conversationUrl,
          active: true,
        }],
      },
    });
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const previous = fs.existsSync(${JSON.stringify(callsFile)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(callsFile)}, "utf8"))
  : [];
previous.push(args);
fs.writeFileSync(${JSON.stringify(callsFile)}, JSON.stringify(previous));
if (args[0] === "tab") {
  process.stdout.write(${JSON.stringify(tabsReceipt)});
} else {
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => input += chunk);
  process.stdin.on("end", () => {
    fs.writeFileSync(${JSON.stringify(inputFile)}, input);
    process.stdout.write('{"ok":true,"result":{}}');
  });
}
`,
    );
    await chmod(executable, 0o755);

    const port = new OrcaGeminiBrowserPort(executable);
    await port.fillComposer(binding, prompt);

    const calls = JSON.parse(await readFile(callsFile, "utf8")) as string[][];
    assert.deepEqual(calls[0], ["tab", "list", "--environment", "local", "--json"]);
    assert.deepEqual(calls[1], [
      "fill",
      "--page", binding.pageId,
      "--expect-url", binding.conversationUrl,
      "--selector", '[role="textbox"][aria-label="Enter a prompt for Gemini"]',
      "--value-stdin",
      "--environment", "local",
      "--json",
    ]);
    assert.equal(await readFile(inputFile, "utf8"), prompt);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("reads an observation from Orca's nested browser evaluation result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-browser-observe-"));
  const executable = join(directory, "fake-orca");
  try {
    const observation = {
      responseCount: 0,
      codeBlocks: [],
      renderedText: "",
      busy: false,
      url: binding.conversationUrl,
      composerText: "",
    };
    const tabsReceipt = {
      ok: true,
      result: {
        tabs: [{
          browserPageId: binding.pageId,
          url: binding.conversationUrl,
          active: true,
        }],
      },
    };
    const evalReceipt = {
      ok: true,
      result: {
        result: JSON.stringify(observation),
        origin: "https://gemini.google.com",
        browserPageId: binding.pageId,
        checkedUrl: binding.conversationUrl,
      },
    };
    await writeFile(
      executable,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
process.stdout.write(JSON.stringify(args[0] === "tab" ? ${JSON.stringify(tabsReceipt)} : ${JSON.stringify(evalReceipt)}));
`,
    );
    await chmod(executable, 0o755);

    const result = await new OrcaGeminiBrowserPort(executable).observe(binding);
    assert.deepEqual(result, { ...observation, activeTab: true });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("waits for the bound Gemini home tab to become a conversation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "gemini-orca-browser-conversation-"));
  const executable = join(directory, "fake-orca");
  const callsFile = join(directory, "calls.json");
  const homeUrl = "https://gemini.google.com/app";
  const conversationUrl = "https://gemini.google.com/app/new-conversation";
  const homeBinding = { ...binding, conversationUrl: homeUrl };
  try {
    await writeFile(
      executable,
      `#!/usr/bin/env node
const fs = require("node:fs");
const calls = fs.existsSync(${JSON.stringify(callsFile)})
  ? JSON.parse(fs.readFileSync(${JSON.stringify(callsFile)}, "utf8"))
  : [];
calls.push(process.argv.slice(2));
fs.writeFileSync(${JSON.stringify(callsFile)}, JSON.stringify(calls));
const url = calls.length === 1 ? ${JSON.stringify(homeUrl)} : ${JSON.stringify(conversationUrl)};
process.stdout.write(JSON.stringify({
  ok: true,
  result: { tabs: [{ browserPageId: ${JSON.stringify(binding.pageId)}, url, active: true }] }
}));
`,
    );
    await chmod(executable, 0o755);

    const result = await new OrcaGeminiBrowserPort(executable).waitForConversation(homeBinding);
    assert.equal(result, conversationUrl);
    const calls = JSON.parse(await readFile(callsFile, "utf8")) as string[][];
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], ["tab", "list", "--environment", "local", "--json"]);
    assert.deepEqual(calls[1], ["tab", "list", "--environment", "local", "--json"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
