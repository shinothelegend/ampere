/** Typed client for the Ampere backend (indexer + provider), plus a small polling hook. */
import { useCallback, useEffect, useRef, useState } from "react";

export interface Config {
  rpc: string;
  horizon: string;
  explorer: string;
  passphrase: string;
  usdc: { contract: string };
  contracts: { channel: string; bond: string; forward: string };
  accounts: { issuer: string; provider: string };
  provider: string;
  model: { kind: "llm" | "reference"; label: string };
  spotPerMillion: string;
}

export interface Forward {
  id: string;
  provider: string;
  buyer: string | null;
  modelId: string;
  tokensCommitted: string;
  tokensDelivered: string;
  strikePerMillion: string;
  deliveryEpoch: number;
  /** Seconds after delivery before a short delivery can be slashed. */
  disputeSecs: number;
  notional: string;
  stake: string;
  channelId: string | null;
  status: "Listed" | "Sold" | "Delivered" | "Settled" | "Slashed" | "Expired" | "Cancelled";
  paid: string;
}

export interface ProviderStats {
  address: string;
  bondTotal: string;
  bondLocked: string;
  listed: number;
  active: number;
  settled: number;
  slashed: number;
  tokensDelivered: string;
  attestations: { count: number; averageScore: number; epoch: number };
}

export interface ChainEvent {
  id: string;
  ledger: number;
  at: string;
  tx: string;
  contract: "channel" | "bond" | "forward";
  type: string;
  topic: string | null;
  data: Record<string, unknown>;
}

export interface SignedState {
  spent: string;
  nonce: string;
  epochMs: string;
  sig: string;
}

export interface InferResponse {
  text: string;
  tokens: number;
  served: number;
  total: number;
  done: boolean;
  owed: string;
  pricePerMillion: string;
  session: string;
}

export interface ClaimResponse {
  claimTx: string;
  paid: string;
  forwardId: string | null;
  receiptTx: string | null;
  tokensDelivered: string | null;
}

export class HttpError extends Error {
  constructor(message: string, public status: number, public owed?: string) {
    super(message);
  }
}

async function request<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${path}`, body === undefined ? undefined : {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new HttpError("Could not reach the Ampere server. Check your connection and try again.", 0);
  }
  const j = await r.json().catch(() => null);
  if (!r.ok || j === null) throw new HttpError(j?.error ?? `The server answered ${r.status}.`, r.status, j?.owed);
  return j as T;
}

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

export const api = {
  verify: () => request<Proof>("/verify"),
  config: () => request<Config>("/config"),
  clock: () => request<{ ledgerSecs: number }>("/clock"),
  events: () => request<{ events: ChainEvent[] }>("/events").then((r) => r.events),
  forwards: () => request<{ forwards: Forward[] }>("/forwards").then((r) => r.forwards),
  providers: () => request<{ providers: ProviderStats[] }>("/providers").then((r) => r.providers),
  faucet: (address: string) => request<{ tx: string; amount: string }>("/faucet", { address }),
  infer: (body: object) => request<InferResponse>("/provider/infer", body),
  claim: (channelId: string, state: SignedState) => request<ClaimResponse>("/provider/claim", { channelId, state }),
  settle: (forwardId: string) => request<{ settleTx: string; forward: Forward }>("/provider/settle", { forwardId }),
  list: (kind: string) => request<{ listTx: string; forwardId: string }>("/provider/list", { kind }),
};

export interface Polled<T> {
  data: T | null;
  error: string | null;
  refresh: () => Promise<void>;
}

/** Poll `load` every `ms` while the tab is visible. Keeps the last good value on failure. */
export function usePolled<T>(load: () => Promise<T>, ms: number): Polled<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loader = useRef(load);
  loader.current = load;
  const refresh = useCallback(async () => {
    try {
      setData(await loader.current());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const t = setInterval(() => {
      if (!document.hidden) void refresh();
    }, ms);
    return () => clearInterval(t);
  }, [ms, refresh]);
  return { data, error, refresh };
}
