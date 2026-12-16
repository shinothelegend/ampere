import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Contract,
  Keypair,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";

const here = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(here, "../..");

export interface Deployment {
  passphrase: string;
  rpc: string;
  horizon: string;
  explorer: string;
  usdc: { contract: string; asset: string };
  contracts: { channel: string; bond: string; forward: string };
  accounts: { deployer: string; issuer: string; provider: string; agent: string };
}

export const dep: Deployment = JSON.parse(
  readFileSync(resolve(ROOT, "deployments/testnet.json"), "utf8"),
);
export const server = new rpc.Server(dep.rpc);

export const USDC = 10_000_000n; // 1 USDC in stroops (7 decimals)
export const LOT = 1_000_000n; // tokens per lot

/** Secret from env, else (local dev only) from the Stellar CLI keystore. Never written to disk. */
function secretFor(envVar: string, cliName: string): string {
  const fromEnv = process.env[envVar];
  if (fromEnv) return fromEnv.trim();
  return execSync(`stellar keys secret ${cliName}`, { encoding: "utf8" }).trim();
}
export const providerKey = () => Keypair.fromSecret(secretFor("PROVIDER_SECRET", "ampere-provider"));
export const agentKey = () => Keypair.fromSecret(secretFor("AGENT_SECRET", "ampere-agent"));

// ---- ScVal helpers ----
export const sAddr = (a: string) => new Address(a).toScVal();
export const sI128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const sU64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" });
export const sU32 = (v: number) => nativeToScVal(v, { type: "u32" });
export const sStr = (s: string) => nativeToScVal(s, { type: "string" });
export const sBytes = (b: Buffer) => xdr.ScVal.scvBytes(b);

export const explorerTx = (hash: string) => `${dep.explorer}/tx/${hash}`;
export const explorerContract = (id: string) => `${dep.explorer}/contract/${id}`;

export interface TxResult<T = unknown> {
  hash: string;
  value: T;
}

const LOG = resolve(ROOT, "deployments/activity.jsonl");

/** Append a line per on-chain action so runs are auditable. */
export function logActivity(entry: Record<string, unknown>) {
  mkdirSync(dirname(LOG), { recursive: true });
  appendFileSync(LOG, JSON.stringify({ at: new Date().toISOString(), ...entry }) + "\n");
}

/** Simulate a call without sending a transaction (view). */
export async function read<T = unknown>(
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  as: string = dep.accounts.deployer,
): Promise<T> {
  const acct = await server.getAccount(as);
  const tx = new TransactionBuilder(acct, { fee: "100", networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method}: ${sim.error}`);
  const rv = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
  return (rv ? scValToNative(rv) : undefined) as T;
}

/** Simulate, assemble, sign with `signer` (also the tx source) and submit. */
export async function send<T = unknown>(
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  label?: string,
): Promise<TxResult<T>> {
  const acct = await server.getAccount(signer.publicKey());
  const built = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(built);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} simulation failed: ${sim.error}`);
  const tx = rpc.assembleTransaction(built, sim).build();
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${method} rejected: ${JSON.stringify(sent.errorResult)}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== "SUCCESS") throw new Error(`${method} failed on-chain: ${done.status} ${sent.hash}`);
  const value = (done.returnValue ? scValToNative(done.returnValue) : undefined) as T;
  logActivity({ kind: label ?? method, contract: contractId, tx: sent.hash });
  console.log(`  ${(label ?? method).padEnd(26)} ${explorerTx(sent.hash)}`);
  return { hash: sent.hash, value };
}

// ---- channel commitments (mirrors contracts/channel `commitment_preimage_hash`) ----

const be = (v: bigint, bytes: number): Buffer => {
  let x = v < 0n ? (1n << BigInt(bytes * 8)) + v : v;
  const out = Buffer.alloc(bytes);
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
};

/** sha256(domain || contract address XDR || channel_id u64 || spent i128 || nonce u64 || epoch_ms u64), big-endian. */
export function commitmentHash(
  channelContract: string,
  channelId: bigint,
  spent: bigint,
  nonce: bigint,
  epochMs: bigint,
): Buffer {
  const preimage = Buffer.concat([
    Buffer.from("AMPERE-CHANNEL-V1"),
    new Address(channelContract).toScVal().toXDR(),
    be(channelId, 8),
    be(spent, 16),
    be(nonce, 8),
    be(epochMs, 8),
  ]);
  return createHash("sha256").update(preimage).digest();
}

/** Latest ledger close time (unix seconds): the clock the contracts see. */
export async function ledgerNow(): Promise<number> {
  const r = await fetch(`${dep.horizon}/ledgers?order=desc&limit=1`);
  const j = (await r.json()) as { _embedded: { records: { closed_at: string }[] } };
  return Math.floor(new Date(j._embedded.records[0].closed_at).getTime() / 1000);
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitUntilLedgerPast(ts: number) {
  for (;;) {
    const now = await ledgerNow();
    if (now > ts) return;
    process.stdout.write(`\r  waiting ${ts - now + 1}s for the delivery epoch to pass…   `);
    await sleep(4000);
  }
}

export const fmtUsdc = (stroops: bigint) => `${Number(stroops) / 1e7} USDC`;
