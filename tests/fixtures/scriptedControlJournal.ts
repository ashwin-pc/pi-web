import { randomUUID } from "node:crypto";
import { linkSync, lstatSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A small shared journal between the test and its real SDK provider process. */
export class ScriptedJournal {
  readonly deadline: number;
  constructor(
    readonly root: string,
    readonly nonce: string,
  ) {
    const manifest = this.read("manifest.json") as { nonce: string; deadline: number };
    if (manifest.nonce !== nonce || !Number.isFinite(manifest.deadline))
      throw new Error("Invalid fixture journal");
    this.deadline = manifest.deadline;
  }

  assertRoot(): void {
    if (!lstatSync(this.root).isDirectory()) throw new Error("Fixture journal is not a directory");
  }

  path(key: string): string {
    if (!/^[a-zA-Z0-9.-]{1,160}$/.test(key)) throw new Error("Invalid control key");
    return join(this.root, key);
  }

  read(key: string): unknown {
    return JSON.parse(readFileSync(this.path(key), "utf8"));
  }

  write(key: string, value: unknown): void {
    // Publish complete records atomically, without silently replacing a prior
    // admission or release. No file watchers or external observer tools needed.
    const temporary = this.path(`${randomUUID()}.pending`);
    writeFileSync(temporary, JSON.stringify(value));
    try {
      linkSync(temporary, this.path(key));
    } finally {
      unlinkSync(temporary);
    }
  }
}
