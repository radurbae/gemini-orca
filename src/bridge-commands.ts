import type { OperationName } from "./policy.js";

export type BridgeCommand =
  | { command: "bridge next" }
  | { command: "bridge exec"; actionId: string }
  | { command: "bridge report"; dispatchId: string }
  | { command: "bridge status" }
  | { command: "bridge pause" }
  | { command: "bridge resume" }
  | { command: "bridge stop" };

export function parseBridgeCommand(text: string): BridgeCommand | null {
  const trimmed = text.trim();
  if (trimmed === "bridge next" || trimmed === "bridge status"
    || trimmed === "bridge pause" || trimmed === "bridge resume"
    || trimmed === "bridge stop") {
    return { command: trimmed } as BridgeCommand;
  }
  const exec = /^bridge exec ([A-Za-z0-9._-]+)$/.exec(trimmed);
  if (exec) return { command: "bridge exec", actionId: exec[1] };
  const report = /^bridge report ([A-Za-z0-9._-]+)$/.exec(trimmed);
  if (report) return { command: "bridge report", dispatchId: report[1] };
  return null;
}

export function bridgeOperationAllowed(
  operation: OperationName,
  allowedOperations: OperationName[],
): boolean {
  return allowedOperations.includes(operation);
}
