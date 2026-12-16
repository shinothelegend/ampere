/**
 * Proves the Ampere deployment is live on Stellar testnet, without trusting this backend.
 *
 *   npm --prefix indexer run verify            read-only: needs no keys and no running backend
 *   npm --prefix indexer run verify -- --live  also pays a real stream as a brand-new user
 *
 * Read-only checks
 *   - the RPC and Horizon servers answer with the testnet passphrase (not mainnet)
 *   - each contract's on-chain WASM hash equals deployments/testnet.json and the local build
 *   - the USDC contract is the Stellar Asset Contract of the demo asset
 *   - each contract has emitted events recently, and those transactions are on Horizon
 *
 * Live checks (needs the backend at API, default http://localhost:8787/api, or set API=...)
 *   - a fresh account is created by friendbot, which exists only on testnet
 *   - it opens a payment channel on-chain, streams, and the provider claims through the API
 *   - balances, channel state and events are then read back from the chain, not from the API
 *   - forged, overdrawn and replayed claims are rejected by the contract itself
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import {
  Account, Asset, Contract, Keypair, Operation, TransactionBuilder, rpc, scValToNative, xdr,
} from "@stellar/stellar-sdk";
import { BOND, CHANNEL, FORWARD, commitmentHash, dep, sAddr, sBytes, sI128, sU64, server } from "./chain.js";

const TESTNET = "Test SDF Network ; September 2015";
const API = process.env.API ?? "http://localhost:8787/api";
const live = process.argv.includes("--live");
const link = (kind: "tx" | "contract" | "account", id: string) => `${dep.explorer}/${kind}/${id}`;

let failures = 0;
const pass = (msg: string) => console.log(`  \x1b[32mPASS\x1b[0m  ${msg}`);
const fail = (msg: string) => { failures++; console.log(`  \x1b[31mFAIL\x1b[0m  ${msg}`); };
const info = (msg: string) => console.log(`        ${msg}`);
const check = (ok: boolean, yes: string, no: string) => (ok ? pass(yes) : fail(no));
const section = (t: string) => console.log(`\n${t}`);
const show = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

async function json<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const r = await fetch(url, init);
  return { status: r.status, body: (await r.json()) as T };
}

/** Simulate a call as `source`; returns the value or the contract error text. */
async function simulate(contractId: string, method: string, args: xdr.ScVal[], source = dep.accounts.deployer) {
  const tx = new TransactionBuilder(new Account(source, "0"), { fee: "100", networkPassphrase: dep.passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) return { error: sim.error };
  const rv = sim.result?.retval;
  return { value: rv ? scValToNative(rv) : undefined };
}

/** All events of one contract from `startLedger`; RPC scans a bounded range per call, so follow the cursor. */
async function eventsOf(id: string, startLedger: number) {
  const filters = [{ type: "contract" as const, contractIds: [id] }];
  let page = await server.getEvents({ startLedger, filters, limit: 200 });
  const all = [...page.events];
  for (let i = 0; i < 200; i++) {
    const next = await server.getEvents({ cursor: page.cursor, filters, limit: 200 });
    all.push(...next.events);
    if (next.cursor === page.cursor) break;
    page = next;
  }
  return all;
}

async function onHorizon(hash: string) {
  const { status, body } = await json<{ successful?: boolean; ledger?: number }>(`${dep.horizon}/transactions/${hash}`);
  return status === 200 && body.successful === true ? body.ledger ?? null : null;
}

async function confirmTx(label: string, hash: string) {
  const got = await server.getTransaction(hash);
  const ledger = await onHorizon(hash);
  check(
    got.status === "SUCCESS" && ledger !== null,
    `${label}: SUCCESS in ledger ${ledger} (RPC and Horizon agree)`,
    `${label}: ${hash} is ${got.status} on RPC, ${ledger === null ? "missing" : "present"} on Horizon`,
  );
  info(link("tx", hash));
}

// ---------------------------------------------------------------- read-only

section("1. Which network is this?");
const net = await server.getNetwork();
check(net.passphrase === TESTNET, `RPC ${dep.rpc} reports "${net.passphrase}"`, `RPC reports "${net.passphrase}", expected testnet`);
check(dep.passphrase === TESTNET, "deployments/testnet.json is pinned to the testnet passphrase", `deployment passphrase is "${dep.passphrase}"`);
const hz = await json<{ network_passphrase: string }>(dep.horizon);
check(hz.body.network_passphrase === TESTNET, `Horizon ${dep.horizon} reports testnet`, `Horizon reports "${hz.body.network_passphrase}"`);
const health = await server.getHealth();
info(`ledgers ${health.oldestLedger}..${health.latestLedger} are available on this RPC`);

section("2. Is the deployed code ours?");
const contracts = { channel: CHANNEL, bond: BOND, forward: FORWARD } as const;
for (const [name, id] of Object.entries(contracts)) {
  try {
    const wasm = await server.getContractWasmByContractId(id);
    const onChain = createHash("sha256").update(wasm).digest("hex");
    const recorded = (dep.wasmSha256 as Record<string, string>)[name];
    check(onChain === recorded, `${name} ${id.slice(0, 8)}… runs WASM ${onChain.slice(0, 16)}…, as recorded`, `${name} on-chain WASM ${onChain} != recorded ${recorded}`);
    const local = new URL(`../../contracts/target/wasm32v1-none/release/${name}.wasm`, import.meta.url);
    if (existsSync(local)) {
      const built = createHash("sha256").update(readFileSync(local)).digest("hex");
      check(built === onChain, `${name}: the local build is byte-identical to what is on-chain`, `${name}: local build ${built.slice(0, 16)}… differs from on-chain (rebuild with \`stellar contract build\`, or the deploy is stale)`);
    } else info(`${name}: no local build to compare (run \`stellar contract build\` in contracts/)`);
    info(link("contract", id));
  } catch (e) {
    fail(`${name} ${id}: not found on testnet (${(e as Error).message}). Testnet may have been reset: redeploy with scripts/deploy-testnet.sh`);
  }
}

section("3. Is the money the demo USDC?");
const sac = new Asset("USDC", dep.accounts.issuer).contractId(TESTNET);
check(sac === dep.usdc.contract, `USDC ${dep.usdc.contract.slice(0, 8)}… is the asset contract of USDC:${dep.accounts.issuer.slice(0, 8)}… (a demo asset, not Circle's)`, `USDC contract ${dep.usdc.contract} is not the SAC of the demo asset (${sac})`);
const sym = await simulate(dep.usdc.contract, "symbol", []);
check(sym.value === "USDC", "the token contract answers symbol() = USDC", `symbol() returned ${show(sym)}`);
const fc = await simulate(FORWARD, "forward_count", []);
check(typeof fc.value === "bigint", `the forward contract answers reads: ${fc.value} forwards created so far`, `forward_count failed: ${show(fc)}`);

section("4. Has it been used on-chain?");
for (const [name, id] of Object.entries(contracts)) {
  const startLedger = Math.max(health.oldestLedger, health.latestLedger - 120_000);
  const events = await eventsOf(id, startLedger);
  const kinds = [...new Set(events.map((e) => String(scValToNative(e.topic[0]!))))];
  if (!events.length) { info(`${name}: no events in the last ${health.latestLedger - startLedger} ledgers`); continue; }
  pass(`${name}: ${events.length} events since ledger ${startLedger} (${kinds.join(", ")})`);
  const last = events[events.length - 1]!;
  const ledger = await onHorizon(last.txHash);
  check(ledger !== null, `  latest one is a successful transaction on Horizon, ledger ${ledger}`, `  latest event's tx ${last.txHash} not found on Horizon`);
  info(link("tx", last.txHash));
}

// ---------------------------------------------------------------- live

if (live) {
  section(`5. Live: pay for a stream as a brand-new user (backend ${API})`);
  const cfg = await json<{ provider: string }>(`${API}/config`).catch(() => null);
  if (!cfg || cfg.status !== 200) {
    fail(`backend not reachable at ${API}: start it with \`npm start\`, or set API=https://your-host/api`);
  } else {
    const provider = cfg.body.provider;
    const user = Keypair.random();
    const session = Keypair.random();
    const usdcBal = async (who: string) => BigInt((await simulate(dep.usdc.contract, "balance", [sAddr(who)])).value ?? 0n);
    const send = async (build: (a: Account) => TransactionBuilder, soroban = false) => {
      const acct = await server.getAccount(user.publicKey());
      let tx = build(acct).setTimeout(60).build();
      if (soroban) tx = await server.prepareTransaction(tx);
      tx.sign(user);
      const sent = await server.sendTransaction(tx);
      const done = await server.pollTransaction(sent.hash, { attempts: 40 });
      if (done.status !== "SUCCESS") throw new Error(`${sent.hash} ended as ${done.status}`);
      return { hash: sent.hash, value: done.returnValue ? scValToNative(done.returnValue) : undefined };
    };

    const fb = await fetch(`https://friendbot.stellar.org/?addr=${user.publicKey()}`);
    check(fb.ok, `friendbot (testnet only) created ${user.publicKey()}`, `friendbot refused: ${fb.status}`);
    info(link("account", user.publicKey()));

    const trust = await send((a) => new TransactionBuilder(a, { fee: "10000", networkPassphrase: TESTNET }).addOperation(Operation.changeTrust({ asset: new Asset("USDC", dep.accounts.issuer) })));
    await confirmTx("trustline to demo USDC", trust.hash);

    const drip = await json<{ tx: string }>(`${API}/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: user.publicKey() }) });
    if (drip.status !== 200) fail(`faucet: ${show(drip.body)}`);
    else await confirmTx("faucet paid 100 demo USDC", drip.body.tx);
    const startBal = await usdcBal(user.publicKey());
    check(startBal === 1_000_000_000n, `chain says the new account holds ${Number(startBal) / 1e7} USDC`, `balance is ${startBal}`);

    const deposit = 10_000_000n; // 1 USDC
    const clock = await json<{ ledgerSecs: number }>(`${API}/clock`);
    const open = await send((a) => new TransactionBuilder(a, { fee: "1000000", networkPassphrase: TESTNET }).addOperation(
      new Contract(CHANNEL).call("open", sAddr(user.publicKey()), sAddr(provider), sAddr(dep.usdc.contract), sBytes(session.rawPublicKey()), sI128(deposit), sU64(clock.body.ledgerSecs + 3600)),
    ), true);
    const channelId = BigInt(open.value as bigint);
    await confirmTx(`opened channel ${channelId} with 1 USDC`, open.hash);
    check((await usdcBal(user.publicKey())) === startBal - deposit, "the deposit left the user's account on-chain", "user balance did not drop by the deposit");

    const sign = (spent: bigint, nonce: number) => {
      const epochMs = BigInt(Date.now());
      const sig = session.sign(commitmentHash(channelId, spent, BigInt(nonce), epochMs));
      return { spent: spent.toString(), nonce: String(nonce), epochMs: epochMs.toString(), sig: Buffer.from(sig).toString("hex") };
    };
    const infer = (body: unknown) => json<any>(`${API}/provider/infer`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    const unpaid = await infer({ channelId: channelId.toString(), prompt: "hello" });
    check(unpaid.status === 402, "the provider refuses to serve without a signed payment (402)", `unsigned request got ${unpaid.status}`);
    let res = await infer({ channelId: channelId.toString(), prompt: "How is this stream paid for?", state: sign(0n, 1) });
    let nonce = 1, state = sign(BigInt(res.body.owed), nonce), chunks = 1;
    while (res.status === 200 && !res.body.done) {
      res = await infer({ session: res.body.session, state });
      state = sign(BigInt(res.body.owed), ++nonce);
      chunks++;
    }
    check(res.status === 200, `streamed ${res.body.total} tokens in ${chunks} signed chunks, owing ${state.spent} stroops`, `stream failed: ${show(res.body)}`);

    const provBefore = await usdcBal(provider);
    const claim = await json<{ claimTx: string }>(`${API}/provider/claim`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channelId: channelId.toString(), state }) });
    if (claim.status !== 200) fail(`claim: ${show(claim.body)}`);
    else {
      await confirmTx("provider claimed the signed total", claim.body.claimTx);
      const ch = (await simulate(CHANNEL, "get_channel", [sU64(channelId)])).value as { paid: bigint; deposit: bigint };
      check(BigInt(ch.paid) === BigInt(state.spent), `the channel's on-chain record says ${ch.paid} stroops paid`, `on-chain paid ${ch.paid} != signed ${state.spent}`);
      const gained = (await usdcBal(provider)) - provBefore;
      check(gained === BigInt(state.spent), `the provider's on-chain USDC rose by exactly ${gained} stroops`, `provider gained ${gained}, expected ${state.spent}`);

      const opened = (await server.getTransaction(open.hash)) as { ledger: number };
      const ours = (await eventsOf(CHANNEL, opened.ledger)).filter((e) => e.topic[1] && BigInt(scValToNative(e.topic[1])) === channelId).map((e) => String(scValToNative(e.topic[0]!)));
      check(ours.includes("channel_opened") && ours.includes("channel_claimed"), `the contract emitted ${ours.join(" and ")} for channel ${channelId}`, `events for channel ${channelId}: ${ours.join(", ") || "none"}`);

      section("6. Live: the contract itself rejects cheating (simulated as the provider)");
      const attempt = (spent: bigint, n: number, sig: Buffer) => simulate(CHANNEL, "claim", [sU64(channelId), sI128(spent), sU64(BigInt(n)), sU64(BigInt(Date.now())), sBytes(sig)], provider);
      const forger = Keypair.random();
      const forged = await attempt(deposit, nonce + 1, Buffer.from(forger.sign(commitmentHash(channelId, deposit, BigInt(nonce + 1), BigInt(Date.now())))));
      check(!!forged.error, "a claim signed by someone else's key fails on-chain", "a forged signature was accepted");
      const over = await attempt(deposit + 1n, nonce + 1, Buffer.from(session.sign(commitmentHash(channelId, deposit + 1n, BigInt(nonce + 1), BigInt(Date.now())))));
      check(!!over.error, "claiming more than the deposit fails on-chain (Overdrawn)", "an overdrawn claim was accepted");
      const replay = await attempt(BigInt(state.spent), Number(state.nonce), Buffer.from(state.sig, "hex"));
      check(!!replay.error, "replaying the already-claimed signature fails on-chain (StaleNonce)", "a replayed claim was accepted");
    }
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
