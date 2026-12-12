export type LogLevel = "debug" | "info" | "warn" | "error";

const secretPatterns = [
  /(?:bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /(?:password|token|secret|api[_-]?key|credential)\s*[:=]\s*["']?[^,\s}"']+/gi,
];

export function redact(value: unknown): string {
  let text = typeof value === "string" ? value : JSON.stringify(value);
  for (const pattern of secretPatterns) {
    text = text.replace(pattern, "[REDACTED]");
  }
  return text;
}

export function log(level: LogLevel, event: string, fields: Record<string, unknown> = {}): void {
  const entry = {
    level,
    event,
    timestamp: new Date().toISOString(),
    ...Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, redact(value)])),
  };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
  } else {
    console.log(line);
  }
}
