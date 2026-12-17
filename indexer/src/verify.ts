/**
 * Proves the Ampere deployment is live on Stellar testnet, without trusting this backend.
 *
 *   npm --prefix indexer run verify            read-only: needs no keys and no running backend
 *   npm --prefix indexer run verify -- --live  also pays a real stream as a brand-new user
 *
 * Read-only checks
 *   - the RPC and Horizon servers answer with the testnet passphrase (not mainnet)
 *   - each contract's on-chain WASM hash equals deployments/testnet.json, the GitHub release
 *     that CI built and attested, and (if present) your own rebuild in release-local/
 *   - the USDC contract is the Stellar Asset Contract of the demo asset
 *   - each contract has emitted events recently, and those transactions are on Horizon
 *
 * Live checks (needs the backend at API, default http://localhost:8787/api, or set API=...)
 *   - a fresh account is created by friendbot, which exists only on testnet
 *   - it opens a payment channel on-chain, streams, and the provider claims through the API
 *   - balances, channel state and events are then read back from the chain, not from the API
 *   - forged, overdrawn and replayed claims are rejected by the contract itself
 *   - a second stream is left unclaimed; a stranger's key lands it from the
 *     provider's published states with claim_for and is paid the keeper bounty
 *   - stock x402 and MPP clients each buy one completion with a USDC transfer
 */
import { execFileSync } from "node:child_process";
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
const release = (dep as { release?: string }).release;
const released = new Map<string, string>();
if (release) {
  const url = `https://github.com/shinothelegend/ampere/releases/download/${release}/SHA256SUMS`;
  try {
    const r = await fetch(url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    for (const line of (await r.text()).trim().split("\n")) {
      const [hash, file] = line.trim().split(/\s+\*?/);
      const m = /^ampere-(\w+)\.wasm$/.exec(file ?? "");
      if (m) released.set(m[1], hash);
    }
    info(`release ${release}: ${url}`);
  } catch (e) {
    fail(`could not read the ${release} release checksums (${(e as Error).message})`);
  }
}
for (const [name, id] of Object.entries(contracts)) {
  try {
    const wasm = await server.getContractWasmByContractId(id);
    const onChain = createHash("sha256").update(wasm).digest("hex");
    const recorded = (dep.wasmSha256 as Record<string, string>)[name];
    check(onChain === recorded, `${name} ${id.slice(0, 8)}… runs WASM ${onChain.slice(0, 16)}…, as recorded`, `${name} on-chain WASM ${onChain} != recorded ${recorded}`);
    if (released.size) {
      check(released.get(name) === onChain, `${name}: on-chain WASM is the ${release} release asset GitHub Actions built and attested`, `${name}: on-chain WASM differs from the ${release} release (${released.get(name) ?? "missing"})`);
    }
    // `stellar contract build --out-dir release-local` writes <name>.wasm
    const local = [`${name}.wasm`, `ampere-${name}.wasm`].map((f) => new URL(`../../release-local/${f}`, import.meta.url)).find((u) => existsSync(u));
    if (local) {
      const built = createHash("sha256").update(readFileSync(local)).digest("hex");
      check(built === onChain, `${name}: your own rebuild is byte-identical to what is on-chain`, `${name}: your rebuild ${built.slice(0, 16)}… differs from on-chain`);
    } else info(`${name}: rebuild it yourself to compare: see "Reproduce the build" in docs/VERIFY.md`);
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
    const sendAs = async (who: Keypair, build: (a: Account) => TransactionBuilder, soroban = false) => {
      let acct: Account | null = null;
      for (let i = 0; !acct; i++) {
        // a just-funded account can take a ledger or two to reach the RPC
        acct = await server.getAccount(who.publicKey()).catch((e) => (i < 10 ? null : Promise.reject(e)));
        if (!acct) await new Promise((r) => setTimeout(r, 1500));
      }
      let tx = build(acct).setTimeout(60).build();
      if (soroban) tx = await server.prepareTransaction(tx);
      tx.sign(who);
      const sent = await server.sendTransaction(tx);
      const done = await server.pollTransaction(sent.hash, { attempts: 40 });
      if (done.status !== "SUCCESS") throw new Error(`${sent.hash} ended as ${done.status}`);
      return { hash: sent.hash, value: done.returnValue ? scValToNative(done.returnValue) : undefined };
    };
    const send = (build: (a: Account) => TransactionBuilder, soroban = false) => sendAs(user, build, soroban);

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
    let clock = await json<{ ledgerSecs: number }>(`${API}/clock`);
    for (let i = 0; i < 3 && typeof clock.body.ledgerSecs !== "number"; i++) clock = await json(`${API}/clock`); // ride out an RPC blip
    if (typeof clock.body.ledgerSecs !== "number") throw new Error(`the backend could not read the ledger clock: ${show(clock.body)}`);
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

      section("7. Live: nobody presses settle, and a stranger's keeper gets the provider paid");
      res = await infer({ channelId: channelId.toString(), prompt: "What happens if nobody claims?", state: sign(BigInt(state.spent), ++nonce) });
      state = sign(BigInt(res.body.owed ?? state.spent), ++nonce);
      while (res.status === 200 && !res.body.done) {
        res = await infer({ session: res.body.session, state });
        state = sign(BigInt(res.body.owed), ++nonce);
      }
      // the last chunk's signature reaches the provider with this final request
      if (res.status === 200) res = await infer({ session: res.body.session, state });
      const kq = await json<{ bountyBps: number; pending: { channelId: string; spent: string; nonce: string; epochMs: string; sig: string; unclaimed: string }[] }>(`${API}/keeper`);
      const mine = kq.body.pending?.find((p) => p.channelId === channelId.toString());
      check(!!mine, `GET /api/keeper publishes the unclaimed signed state (${mine?.unclaimed ?? "?"} stroops waiting, bounty ${kq.body.bountyBps / 100}%)`, `channel ${channelId} is not in /api/keeper: ${show(kq.body)}`);
      if (mine) {
        const keeper = Keypair.random();
        await fetch(`https://friendbot.stellar.org/?addr=${keeper.publicKey()}`);
        await sendAs(keeper, (a) => new TransactionBuilder(a, { fee: "10000", networkPassphrase: TESTNET }).addOperation(Operation.changeTrust({ asset: new Asset("USDC", dep.accounts.issuer) })));
        const [provPre, keepPre] = [await usdcBal(provider), await usdcBal(keeper.publicKey())];
        const landed = await sendAs(keeper, (a) => new TransactionBuilder(a, { fee: "1000000", networkPassphrase: TESTNET }).addOperation(
          new Contract(CHANNEL).call("claim_for", sAddr(keeper.publicKey()), sU64(channelId), sI128(BigInt(mine.spent)), sU64(BigInt(mine.nonce)), sU64(BigInt(mine.epochMs)), sBytes(Buffer.from(mine.sig, "hex"))),
        ), true);
        await confirmTx(`a fresh account ${keeper.publicKey().slice(0, 6)}… landed it with claim_for`, landed.hash);
        const unclaimed = BigInt(mine.unclaimed);
        const bounty = (unclaimed * BigInt(kq.body.bountyBps)) / 10_000n;
        const [provGain, keepGain] = [(await usdcBal(provider)) - provPre, (await usdcBal(keeper.publicKey())) - keepPre];
        check(keepGain === bounty, `the keeper was paid its bounty, ${keepGain} stroops, by the contract`, `keeper gained ${keepGain}, expected ${bounty}`);
        check(provGain === unclaimed - bounty, `the provider was paid the other ${provGain} stroops without signing anything`, `provider gained ${provGain}, expected ${unclaimed - bounty}`);
        const after = await json<{ pending: { channelId: string }[] }>(`${API}/keeper`);
        check(!after.body.pending.some((p) => p.channelId === channelId.toString()), "the state is no longer listed as claimable", "the claimed state is still listed");
      }
    }
  }
}

if (live) {
  section("8. Live: stock x402 and MPP clients pay per request");
  const tsx = new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url);
  for (const [name, script] of [["x402 (@x402/fetch + @x402/stellar)", "x402-agent.ts"], ["MPP charge (@stellar/mpp)", "mpp-agent.ts"]] as const) {
    const run = () => execFileSync(process.execPath, [tsx.pathname.replace(/^\/(\w:)/, "$1"), new URL(script, import.meta.url).pathname.replace(/^\/(\w:)/, "$1"), "Say hello"], {
      env: { ...process.env, API }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000,
    });
    try {
      let out: string;
      try {
        out = run();
      } catch (e) {
        info(`${name}: first try failed (${String((e as { stderr?: string }).stderr ?? e).split("\n").find((l) => /Error/.test(l))?.trim() ?? "see stderr"}), retrying once`);
        out = run();
      }
      const got402 = /without payment: HTTP 402/.test(out);
      const tx = /\/tx\/([0-9a-f]{64})/.exec(out)?.[1];
      check(got402 && /with payment: HTTP 200/.test(out) && !!tx, `${name}: 402 without payment, 200 after paying 0.01 USDC`, `${name} failed:\n${out}`);
      if (tx) await confirmTx(`  ${name} payment`, tx);
    } catch (e) {
      const err = String((e as { stderr?: string }).stderr || (e as Error).message);
      fail(`${name} client failed twice: ${err.split("\n").filter((l) => /Error|error:/.test(l)).slice(0, 3).join(" | ") || err.slice(-300)}`);
    }
  }
}

console.log(failures ? `\n${failures} check(s) failed.` : "\nAll checks passed.");
process.exit(failures ? 1 : 0);
