/**
 * What each channel owes for tokens already served.
 *
 * A signed state is cumulative, so it only pays for new work if the provider
 * remembers how much work that channel has already had. Without this record
 * the same signature could be presented again for every new stream.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class PaymentRequired extends Error {
  constructor(public signed: bigint, public owed: bigint) {
    super(`payment required: signed ${signed}, owed ${owed} stroops`);
  }
}

export class Superseded extends Error {
  constructor() {
    super("another run has used this channel since this one started; start a new run");
  }
}

export class Meter {
  private owedBy = new Map<string, bigint>();

  /** `scope` is the channel contract id, so records from an older deployment are ignored. */
  constructor(private scope: string, private file: string | null = null) {
    if (!file) return;
    try {
      const saved = JSON.parse(readFileSync(file, "utf8")) as { scope: string; owed: Record<string, string> };
      if (saved.scope !== scope) return;
      for (const [id, v] of Object.entries(saved.owed)) this.owedBy.set(id, BigInt(v));
    } catch {
      /* nothing saved yet */
    }
  }

  owed(channelId: string, paidOnChain: bigint): bigint {
    const served = this.owedBy.get(channelId) ?? 0n;
    return served > paidOnChain ? served : paidOnChain;
  }

  /**
   * Start a run paid for up to `signed`. Returns the total to bill from, and
   * refuses if the signature does not cover what was already served.
   */
  open(channelId: string, paidOnChain: bigint, signed: bigint): bigint {
    const owed = this.owed(channelId, paidOnChain);
    if (signed < owed) throw new PaymentRequired(signed, owed);
    return signed;
  }

  /** Check that a run owing `owed` is paid up and is still the latest run on its channel. */
  resume(channelId: string, paidOnChain: bigint, owed: bigint, signed: bigint): void {
    const current = this.owed(channelId, paidOnChain);
    if (signed < current) throw new PaymentRequired(signed, current);
    if (current > owed) throw new Superseded();
  }

  record(channelId: string, owed: bigint): void {
    if ((this.owedBy.get(channelId) ?? -1n) >= owed) return;
    this.owedBy.set(channelId, owed);
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const owedOut = Object.fromEntries([...this.owedBy].map(([id, v]) => [id, v.toString()]));
      writeFileSync(this.file + ".tmp", JSON.stringify({ scope: this.scope, owed: owedOut }));
      renameSync(this.file + ".tmp", this.file);
    } catch (e) {
      console.warn("could not persist channel meter:", e);
    }
  }
}
