import type { BridgeCommand } from "./bridge-commands.js";
import { parseBridgeCommand } from "./bridge-commands.js";

export interface RelayWake {
  source: "gemini" | "worker" | "question";
  messageId?: string;
  dispatchId?: string;
  text: string;
}

export class Relay {
  constructor(private readonly handle: string) {}

  identity(): string {
    return this.handle;
  }

  nextCommand(text: string): BridgeCommand | null {
    return parseBridgeCommand(text);
  }
}
