/** Browser-side Stellar helpers: contract calls, session keys, channel-state signing. */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Buffer } from "buffer";
import type { Config, SignedState } from "./api";

export const sAddr = (a: string) => new Address(a).toScVal();
export const sI128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const sU64 = (v: bigint | string | number) => nativeToScVal(BigInt(v), { type: "u64" });
export const sU32 = (v: number) => nativeToScVal(v, { type: "u32" });
export const sStr = (s: string) => nativeToScVal(s, { type: "string" });
export const sBytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

export type SignXdr = (xdrBase64: string) => Promise<string>;

export interface TxResult<T = unknown> {
  hash: string;
  value: T;
}

/** Turn an RPC or contract failure into a sentence a person can act on. */
function explain(raw: string): string {
  if (/trustline/i.test(raw)) return "This account has no USDC trustline yet. Open the wallet menu and top up first.";
  if (/balance is not sufficient|resulting balance is not within/i.test(raw)) return "Not enough USDC in this wallet for that. Top up from the wallet menu.";
  const code = /Error\(Contract, #(\d+)\)/.exec(raw);
  if (code) return `The contract refused this call (error #${code[1]}). The state may have changed since the page loaded; refresh and try again.`;
  return raw.length > 240 ? raw.slice(0, 240) + "…" : raw;
}

export async function readContract<T>(cfg: Config, contractId: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
  const server = new rpc.Server(cfg.rpc);
  const tx = new TransactionBuilder(new Account(cfg.provider, "0"), { fee: BASE_FEE, networkPassphrase: cfg.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(explain(sim.error));
  const rv = sim.result?.retval;
  return (rv ? scValToNative(rv) : undefined) as T;
}

export async function invokeContract<T>(
  cfg: Config, address: string, sign: SignXdr, contractId: string, method: string, args: xdr.ScVal[],
): Promise<TxResult<T>> {
  const server = new rpc.Server(cfg.rpc);
  const acct = await server.getAccount(address);
  const built = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: cfg.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(120)
    .build();
  let prepared;
  try {
    prepared = await server.prepareTransaction(built);
  } catch (e) {
    throw new Error(explain(e instanceof Error ? e.message : String(e)));
  }
  const signed = TransactionBuilder.fromXDR(await sign(prepared.toXDR()), cfg.passphrase);
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") throw new Error("The network did not accept the transaction. Wait a few seconds and try again.");
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== "SUCCESS") throw new Error(`Transaction ${sent.hash.slice(0, 8)} did not succeed (${done.status}).`);
  return { hash: sent.hash, value: (done.returnValue ? scValToNative(done.returnValue) : undefined) as T };
}

export async function addTrustline(cfg: Config, address: string, sign: SignXdr): Promise<void> {
  const server = new rpc.Server(cfg.rpc);
  const acct = await server.getAccount(address);
  const tx = new TransactionBuilder(acct, { fee: "100000", networkPassphrase: cfg.passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset("USDC", cfg.accounts.issuer) }))
    .setTimeout(120)
    .build();
  const signed = TransactionBuilder.fromXDR(await sign(tx.toXDR()), cfg.passphrase);
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR") throw new Error("The network did not accept the trustline transaction.");
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== "SUCCESS") throw new Error("Adding the USDC trustline did not succeed.");
}

export interface Balances {
  exists: boolean;
  /** null when the account has no USDC trustline */
  usdc: bigint | null;
}

export async function balances(cfg: Config, address: string): Promise<Balances> {
  const r = await fetch(`${cfg.horizon}/accounts/${address}`);
  if (r.status === 404) return { exists: false, usdc: null };
  if (!r.ok) throw new Error(`Horizon answered ${r.status}`);
  const j = (await r.json()) as { balances: { asset_code?: string; asset_issuer?: string; balance: string }[] };
  const line = j.balances.find((b) => b.asset_code === "USDC" && b.asset_issuer === cfg.accounts.issuer);
  if (!line) return { exists: true, usdc: null };
  const [w, f = ""] = line.balance.split(".");
  return { exists: true, usdc: BigInt(w) * 10_000_000n + BigInt(f.padEnd(7, "0")) };
}

export async function friendbot(address: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(address)}`);
  if (!r.ok && r.status !== 400) throw new Error("Friendbot is not responding. Wait a moment and try again.");
}

// ---- channel session keys and signed states, kept in this browser ----

export interface StoredChannel {
  id: string;
  secret: string;
  owner: string;
  kind: "spot" | "forward";
  forwardId?: string;
  openTx: string;
  state: SignedState | null;
}

const storeKey = (cfg: Config) => `ampere.channels.${cfg.contracts.channel}`;

export function loadChannels(cfg: Config): StoredChannel[] {
  try {
    return JSON.parse(localStorage.getItem(storeKey(cfg)) ?? "[]") as StoredChannel[];
  } catch {
    return [];
  }
}

export function saveChannel(cfg: Config, ch: StoredChannel) {
  const rest = loadChannels(cfg).filter((c) => c.id !== ch.id);
  localStorage.setItem(storeKey(cfg), JSON.stringify([ch, ...rest]));
}

const be = (v: bigint, bytes: number): Uint8Array => {
  const out = new Uint8Array(bytes);
  let x = BigInt.asUintN(bytes * 8, v);
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
};

/** Sign a cumulative channel state. Byte-for-byte the preimage that contracts/channel hashes. */
export async function signState(cfg: Config, ch: StoredChannel, spent: string, nonce: bigint): Promise<SignedState> {
  const epochMs = BigInt(Date.now());
  const parts = [
    new TextEncoder().encode("AMPERE-CHANNEL-V1"),
    new Uint8Array(new Address(cfg.contracts.channel).toScVal().toXDR()),
    be(BigInt(ch.id), 8),
    be(BigInt(spent), 16),
    be(nonce, 8),
    be(epochMs, 8),
  ];
  const pre = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    pre.set(p, at);
    at += p.length;
  }
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", pre));
  const sig = Keypair.fromSecret(ch.secret).sign(Buffer.from(hash));
  return { spent, nonce: nonce.toString(), epochMs: epochMs.toString(), sig: Buffer.from(sig).toString("hex") };
}
