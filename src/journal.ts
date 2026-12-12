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
}
