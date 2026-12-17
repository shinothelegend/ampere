/** Money and ids for display. Amounts stay as bigint stroops until the last step. */
export const STROOPS = 10_000_000n;
export const LOT = 1_000_000n;

export function usdc(stroops: string | bigint, minDecimals = 2): string {
  const v = BigInt(stroops);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = (a / STROOPS).toLocaleString("en-US");
  let frac = (a % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  if (frac.length < minDecimals) frac = frac.padEnd(minDecimals, "0");
  return `${neg ? "-" : ""}${whole}${frac ? "." + frac : ""}`;
}

/** Fixed 7-decimal form for live meters, so digits do not jump in width. */
export function usdcFixed(stroops: bigint): string {
  return `${(stroops / STROOPS).toLocaleString("en-US")}.${(stroops % STROOPS).toString().padStart(7, "0")}`;
}

/** Parse a user-typed USDC amount into stroops without going through a float. */
export function parseUsdc(input: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(input.trim());
  if (!m) return null;
  return BigInt(m[1]) * STROOPS + BigInt((m[2] ?? "").padEnd(7, "0") || "0");
}

export const tokens = (n: string | number | bigint) => BigInt(n).toLocaleString("en-US");

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;

export function duration(secs: number): string {
  if (secs <= 0) return "Ended";
  const d = Math.floor(secs / 86400), h = Math.floor((secs % 86400) / 3600), m = Math.floor((secs % 3600) / 60), s = secs % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, "0")}m`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export function ago(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Where a forward is in its life, for countdowns: delivery, then the dispute window, then settlement. */
export function forwardPhase(f: { status: string; deliveryEpoch: number; disputeSecs: number; paid: string; notional: string }, now: number | null): { label: string; settleable: boolean } {
  if (now === null) return { label: "…", settleable: false };
  const open = f.status === "Sold" || f.status === "Delivered";
  const full = BigInt(f.paid) >= BigInt(f.notional);
  if (f.status === "Listed") return { label: now < f.deliveryEpoch ? duration(f.deliveryEpoch - now) : "Ended", settleable: false };
  if (!open) return { label: "Closed", settleable: false };
  if (full) return { label: "Fully paid", settleable: true };
  if (now <= f.deliveryEpoch) return { label: duration(f.deliveryEpoch - now), settleable: false };
  const end = f.deliveryEpoch + f.disputeSecs;
  if (now <= end) return { label: `Dispute ${duration(end - now)}`, settleable: false };
  return { label: "Settle now", settleable: true };
}
