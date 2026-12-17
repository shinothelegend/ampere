/**
 * What runs on-chain, compared with what was released, for the app's
 * "Verified on-chain" panel. The browser can check every link itself: the
 * hashes come from the RPC and from the GitHub release, not from this server's
 * say-so, and `npm run verify` repeats the comparison locally.
 */
import { createHash } from "node:crypto";
import { BOND, CHANNEL, FORWARD, dep, server } from "./chain.js";

const REPO = "shinothelegend/ampere";

export interface ContractProof {
  name: "channel" | "bond" | "forward";
  id: string;
  onChain: string | null;
  recorded: string;
  released: string | null;
  matches: boolean;
  explorer: string;
}

export interface Proof {
  network: string;
  release: string | null;
  releaseUrl: string | null;
  checksumsUrl: string | null;
  attestationsUrl: string;
  workflowUrl: string;
  sourceUrl: string;
  contracts: ContractProof[];
  checkedAt: number;
}

let cached: { at: number; proof: Proof } | null = null;

async function releasedHashes(tag: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const r = await fetch(`https://github.com/${REPO}/releases/download/${tag}/SHA256SUMS`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) return out;
  for (const line of (await r.text()).trim().split("\n")) {
    const [hash, file] = line.trim().split(/\s+\*?/);
    const m = /^ampere-(\w+)\.wasm$/.exec(file ?? "");
    if (m && hash) out.set(m[1], hash);
  }
  return out;
}

export async function proof(): Promise<Proof> {
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.proof;
  const release = (dep as { release?: string }).release ?? null;
  const released = release ? await releasedHashes(release).catch(() => new Map<string, string>()) : new Map<string, string>();
  const ids = { channel: CHANNEL, bond: BOND, forward: FORWARD } as const;
  const contracts = await Promise.all(
    (Object.keys(ids) as (keyof typeof ids)[]).map(async (name): Promise<ContractProof> => {
      const id = ids[name];
      const onChain = await server.getContractWasmByContractId(id).then((w) => createHash("sha256").update(w).digest("hex"), () => null);
      const recorded = (dep.wasmSha256 as Record<string, string>)[name];
      const rel = released.get(name) ?? null;
      return { name, id, onChain, recorded, released: rel, matches: onChain !== null && onChain === recorded && (rel === null || rel === onChain), explorer: `${dep.explorer}/contract/${id}` };
    }),
  );
  const p: Proof = {
    network: "Stellar testnet",
    release,
    releaseUrl: release ? `https://github.com/${REPO}/releases/tag/${release}` : null,
    checksumsUrl: release ? `https://github.com/${REPO}/releases/download/${release}/SHA256SUMS` : null,
    attestationsUrl: `https://github.com/${REPO}/attestations`,
    workflowUrl: `https://github.com/${REPO}/blob/main/.github/workflows/release.yml`,
    sourceUrl: `https://github.com/${REPO}/tree/${release ?? "main"}/contracts`,
    contracts,
    checkedAt: Date.now(),
  };
  // only cache a complete answer, so a GitHub or RPC hiccup is retried on the next request
  if (contracts.every((c) => c.onChain) && (!release || released.size === 3)) cached = { at: Date.now(), proof: p };
  return p;
}
