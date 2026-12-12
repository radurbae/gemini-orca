import { createHash } from "node:crypto";

export interface Envelope {
  protocolVersion: number;
  sessionId: string;
  runId?: string;
  turnId: number;
  requestId: string;
  actionCount: number;
  actions: unknown[];
}

export interface ProtocolLimits {
  envelopeBytes: number;
  actionsPerEnvelope: number;
  textPerTurnBytes: number;
}

export type ProtocolResult =
  | { ok: true; envelope: Envelope; canonicalJson: string; hash: string }
  | { ok: false; error: string };

export function canonicalize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalize(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function hashEnvelopeActions(actions: unknown[]): string {
  return createHash("sha256").update(canonicalize(actions), "utf8").digest("hex");
}

export function parseEnvelope(text: string, limits: ProtocolLimits): ProtocolResult {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > limits.envelopeBytes) {
    return { ok: false, error: "Envelope exceeds byte limit" };
  }

  let envelope: Envelope;
  try {
    envelope = JSON.parse(text) as Envelope;
  } catch {
    return { ok: false, error: "Malformed JSON envelope" };
  }

  if (!envelope || typeof envelope !== "object") {
    return { ok: false, error: "Envelope must be an object" };
  }
  const allowedFields = new Set([
    "protocolVersion",
    "sessionId",
    "runId",
    "turnId",
    "requestId",
    "actionCount",
    "actions",
  ]);
  if (Object.keys(envelope).some((key) => !allowedFields.has(key))) {
    return { ok: false, error: "Unknown envelope field" };
  }
  if (envelope.protocolVersion !== 1 && envelope.protocolVersion !== 2) {
    return { ok: false, error: "Unsupported protocolVersion" };
  }
  if (typeof envelope.sessionId !== "string" || envelope.sessionId.length === 0) {
    return { ok: false, error: "Missing sessionId" };
  }
  if (!Number.isSafeInteger(envelope.turnId) || envelope.turnId < 1) {
    return { ok: false, error: "Invalid turnId" };
  }
  if (typeof envelope.requestId !== "string" || envelope.requestId.length === 0) {
    return { ok: false, error: "Missing requestId" };
  }
  if (!Number.isSafeInteger(envelope.actionCount) || envelope.actionCount < 0) {
    return { ok: false, error: "Invalid actionCount" };
  }
  if (!Array.isArray(envelope.actions)) {
    return { ok: false, error: "actions must be an array" };
  }
  if (envelope.actionCount !== envelope.actions.length) {
    return { ok: false, error: "actionCount does not match actions length" };
  }
  if (envelope.actions.length > limits.actionsPerEnvelope) {
    return { ok: false, error: "Too many actions" };
  }

  const canonicalJson = canonicalize(envelope.actions);
  return {
    ok: true,
    envelope,
    canonicalJson,
    hash: createHash("sha256").update(canonicalJson, "utf8").digest("hex"),
  };
}

export function parseResponseWithSentinel(
  codeText: string,
  responseText: string,
  limits: ProtocolLimits,
  expectedTurnId: number,
  expectedRequestId: string,
): ProtocolResult {
  const envelopeBytes = Buffer.byteLength(codeText, "utf8");
  if (envelopeBytes > limits.textPerTurnBytes) {
    return { ok: false, error: "Response exceeds text-per-turn byte limit" };
  }
  const parsed = parseEnvelope(codeText, limits);
  if (!parsed.ok) return parsed;
  if (parsed.envelope.turnId !== expectedTurnId) {
    return { ok: false, error: "Unexpected turnId" };
  }
  if (parsed.envelope.requestId !== expectedRequestId) {
    return { ok: false, error: "Unexpected requestId" };
  }
  const sentinel = `END-ENVELOPE ${expectedRequestId} ${parsed.envelope.actionCount}`;
  const hasSentinelLine = responseText
    .split(/\r?\n/)
    .some((line) => line.trim() === sentinel);
  if (!hasSentinelLine) {
    return { ok: false, error: "Missing or mismatched closing sentinel" };
  }
  return parsed;
}
