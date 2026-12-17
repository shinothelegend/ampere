/** Stellar access for the Ampere backend: config, keys, reads, serialized writes. */
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import deployment from "../../deployments/testnet.json" with { type: "json" };

export const dep = deployment;
export const server = new rpc.Server(dep.rpc);
export const { channel: CHANNEL, bond: BOND, forward: FORWARD } = dep.contracts;

export const USDC = 10_000_000n;
export const LOT = 1_000_000n;

type Role = "provider" | "faucet" | "keeper";
const keys = new Map<Role, Keypair>();

/** Secret from `<ROLE>_SECRET`, else (local dev) from the Stellar CLI keystore. */
export function keyFor(role: Role): Keypair {
  let kp = keys.get(role);
  if (!kp) {
    const env = process.env[`${role.toUpperCase()}_SECRET`]?.trim();
    let secret = env;
    if (!secret) {
      try {
        secret = execSync(`stellar keys secret ampere-${role}`, {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        }).trim();
      } catch {
        throw new Error(`Set ${role.toUpperCase()}_SECRET (no ampere-${role} identity in the Stellar CLI keystore)`);
      }
    }
    kp = Keypair.fromSecret(secret);
    keys.set(role, kp);
  }
  return kp;
}

export const sAddr = (a: string) => new Address(a).toScVal();
export const sI128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
export const sU64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" });
export const sStr = (s: string) => nativeToScVal(s, { type: "string" });
export const sBytes = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));

export async function read<T>(contractId: string, method: string, args: xdr.ScVal[] = []): Promise<T> {
  const acct = new Account(dep.accounts.deployer, "0"); // simulation only, no sequence needed
  const tx = new TransactionBuilder(acct, { fee: "100", networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method}: ${sim.error}`);
  const rv = sim.result?.retval;
  return (rv ? scValToNative(rv) : undefined) as T;
}

// One in-flight transaction per source account, so sequence numbers never collide.
const queues = new Map<string, Promise<unknown>>();
/** Run `job` after every earlier job for the same account, so their sequence numbers never collide. */
export function serialized<T>(key: string, job: () => Promise<T>): Promise<T> {
  const run = (queues.get(key) ?? Promise.resolve()).then(job, job);
  queues.set(key, run.catch(() => undefined));
  return run;
}

async function submit(signer: Keypair, build: () => Promise<ReturnType<TransactionBuilder["build"]>>) {
  const tx = await build();
  tx.sign(signer);
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`transaction not accepted (${sent.status})`);
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status !== "SUCCESS") throw new Error(`transaction ${sent.hash} ended as ${done.status}`);
  return { hash: sent.hash, returnValue: done.returnValue };
}

export function invoke<T = unknown>(
  role: Role,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
): Promise<{ hash: string; value: T }> {
  const signer = keyFor(role);
  return serialized(signer.publicKey(), async () => {
    const res = await submit(signer, async () => {
      const acct = await server.getAccount(signer.publicKey());
      const built = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: dep.passphrase })
        .addOperation(new Contract(contractId).call(method, ...args))
        .setTimeout(60)
        .build();
      return server.prepareTransaction(built);
    });
    return { hash: res.hash, value: (res.returnValue ? scValToNative(res.returnValue) : undefined) as T };
  });
}

export function payUsdc(to: string, amount: string): Promise<{ hash: string }> {
  const signer = keyFor("faucet");
  return serialized(signer.publicKey(), async () => {
    const res = await submit(signer, async () => {
      const acct = await server.getAccount(signer.publicKey());
      return new TransactionBuilder(acct, { fee: "100000", networkPassphrase: dep.passphrase })
        .addOperation(Operation.payment({ destination: to, asset: new Asset("USDC", dep.accounts.issuer), amount }))
        .setTimeout(60)
        .build();
    });
    return { hash: res.hash };
  });
}

const be = (v: bigint, bytes: number): Buffer => {
  const out = Buffer.alloc(bytes);
  let x = BigInt.asUintN(bytes * 8, v);
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return out;
};

/** Mirrors `commitment_preimage_hash` in contracts/channel. */
export function commitmentHash(channelId: bigint, spent: bigint, nonce: bigint, epochMs: bigint, contractId = CHANNEL): Buffer {
  return createHash("sha256")
    .update(
      Buffer.concat([
        Buffer.from("AMPERE-CHANNEL-V1"),
        Buffer.from(new Address(contractId).toScVal().toXDR()),
        be(channelId, 8),
        be(spent, 16),
        be(nonce, 8),
        be(epochMs, 8),
      ]),
    )
    .digest();
}

let clock: { at: number; ledgerSecs: number } | null = null;
/** Ledger close time in unix seconds: the clock the contracts see. Cached for 3s. */
export async function ledgerNow(): Promise<number> {
  if (clock && Date.now() - clock.at < 3000) return clock.ledgerSecs;
  const r = await fetch(`${dep.horizon}/ledgers?order=desc&limit=1`);
  if (!r.ok) throw new Error(`horizon ${r.status}`);
  const j = (await r.json()) as { _embedded: { records: { closed_at: string }[] } };
  const ledgerSecs = Math.floor(Date.parse(j._embedded.records[0].closed_at) / 1000);
  clock = { at: Date.now(), ledgerSecs };
  return ledgerSecs;
}
