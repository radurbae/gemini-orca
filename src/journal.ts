import { mkdir, readFile, rename, writeFile, open } from "node:fs/promises";
import { join } from "node:path";

export interface JournalEntry {
  seq: number;
  type: "intent" | "receipt" | "checkpoint" | "delivered";
  requestId?: string;
  actionId?: string;
  hash?: string;
  payload?: unknown;
  timestamp: string;
}

export interface RunSnapshot {
  state: string;
  turn: number;
  launches: number;
  wakeups: number;
  paused: boolean;
}

export class Journal {
  private lock: Promise<void> = Promise.resolve();
  private seq = 0;
  private entries: JournalEntry[] = [];

  constructor(private directory: string) {}

  async load(): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const file = join(this.directory, "journal.jsonl");
    try {
      const text = await readFile(file, "utf8");
      this.entries = text
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as JournalEntry);
      this.seq = this.entries.reduce((max, entry) => Math.max(max, entry.seq), 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  async append(entry: Omit<JournalEntry, "seq" | "timestamp">): Promise<JournalEntry> {
    const run = this.lock.then(async () => {
      await this.load();
      const complete: JournalEntry = {
        ...entry,
        seq: ++this.seq,
        timestamp: new Date().toISOString(),
      };
      await mkdir(this.directory, { recursive: true });
      const file = join(this.directory, "journal.jsonl");
      const handle = await open(file, "a");
      await handle.write(`${JSON.stringify(complete)}\n`);
      await handle.sync();
      await handle.close();
      this.entries.push(complete);
      return complete;
    });
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  async checkpoint(state: unknown): Promise<void> {
    await mkdir(this.directory, { recursive: true });
    const target = join(this.directory, "checkpoint.json");
    const temp = join(this.directory, "checkpoint.json.tmp");
    await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    await rename(temp, target);
  }

  findByHash(hash: string): JournalEntry[] {
    return this.entries.filter((entry) => entry.hash === hash);
  }

  findByRequest(requestId: string): JournalEntry[] {
    return this.entries.filter((entry) => entry.requestId === requestId);
  }

  getEntries(): JournalEntry[] {
    return [...this.entries];
  }

  getRunSnapshot(runId: string): RunSnapshot {
    let state = "awaiting-gemini";
    let turn = 0;
    let wakeups = 0;
    let paused = false;
    for (const entry of this.entries) {
      if (entry.type !== "checkpoint" || !isRecord(entry.payload) || entry.payload.runId !== runId) continue;
      if (entry.payload.kind === "run-progress") {
        if (typeof entry.payload.state === "string") state = entry.payload.state;
        if (typeof entry.payload.turn === "number" && Number.isSafeInteger(entry.payload.turn)) {
          turn = entry.payload.turn;
        }
        if (typeof entry.payload.wakeups === "number" && Number.isSafeInteger(entry.payload.wakeups)) {
          wakeups = entry.payload.wakeups;
        }
      } else if (entry.payload.kind === "run-control" && typeof entry.payload.paused === "boolean") {
        paused = entry.payload.paused;
      }
    }
    const launches = this.entries.filter((entry) =>
      entry.type === "receipt"
      && isRecord(entry.payload)
      && entry.payload.kind === "worker-started"
      && entry.payload.runId === runId,
    ).length;
    return { state: paused ? "paused" : state, turn, launches, wakeups, paused };
  }

  async recordRunProgress(
    runId: string,
    state: string,
    turn: number,
    wakeups: number,
  ): Promise<void> {
    await this.append({
      type: "checkpoint",
      payload: { kind: "run-progress", runId, state, turn, wakeups },
    });
  }

  async setRunPaused(runId: string, paused: boolean, reason?: string): Promise<void> {
    await this.append({
      type: "checkpoint",
      payload: { kind: "run-control", runId, paused, reason },
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
