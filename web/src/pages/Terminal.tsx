/** The flagship: stream a completion and watch it being paid for, one signed state at a time. */
import { AnimatePresence, motion } from "framer-motion";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Keypair } from "@stellar/stellar-sdk";
import { Button, Empty, ErrorNote, Label, Panel, PageTitle, Stat, StatusBadge, TxLink, useConfig } from "../components/ui";
import { api, HttpError, usePolled, type ClaimResponse, type InferResponse, type SignedState } from "../lib/api";
import { STROOPS, duration, forwardPhase, tokens as fmtTokens, usdc, usdcFixed } from "../lib/format";
import { loadChannels, readContract, sAddr, sBytes, sI128, sU32, sU64, saveChannel, signState, type StoredChannel } from "../lib/stellar";
import { useLedgerNow } from "../lib/clock";
import { useWallet } from "../lib/wallet";

interface OnChain {
  deposit: bigint;
  paid: bigint;
  deadline: bigint;
  status: string[];
}

interface Meter {
  tokens: number;
  spent: bigint;
  ms: number;
  signatures: number;
}

type Mode = "prompt" | "part" | "rest" | "cheat";

/** The one-click demo, step by step. Each step starts once the previous one's result has rendered. */
type DemoStep = "account" | "channel" | "stream" | "settle" | "done";
const demoSteps: [DemoStep, string][] = [
  ["account", "Fund a demo account"],
  ["channel", "Deposit 1 USDC into a channel"],
  ["stream", "Stream, signing every chunk"],
  ["settle", "Claim the last signature on-chain"],
];

const examples = ["How is this stream paid for?", "What happens if I close this tab halfway through?", "Why would an agent buy tokens in advance?"];

function useTypewriter(target: string) {
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (shown > target.length) return setShown(target.length);
    if (shown === target.length) return;
    const t = setTimeout(() => setShown((n) => n + Math.max(1, Math.ceil((target.length - n) / 40))), 16);
    return () => clearTimeout(t);
  }, [shown, target]);
  return target.slice(0, shown);
}

/** The bond contract's MIN_ATTEST_SPEND: 0.1 USDC, in stroops. */
const MIN_SCORE_SPEND = 1_000_000n;

export default function Terminal() {
  const cfg = useConfig();
  const wallet = useWallet();
  const now = useLedgerNow();
  const [params, setParams] = useSearchParams();
  const [stored, setStored] = useState<StoredChannel[]>(() => loadChannels(cfg));
  const mine = useMemo(() => stored.filter((c) => c.owner === wallet.address), [stored, wallet.address]);
  const channel = mine.find((c) => c.id === params.get("channel")) ?? mine[0] ?? null;

  const [chain, setChain] = useState<OnChain | null>(null);
  const forwards = usePolled(api.forwards, 8000);
  const forward = forwards.data?.find((f) => f.channelId === channel?.id) ?? null;

  const [prompt, setPrompt] = useState(examples[0]);
  const [output, setOutput] = useState("");
  const [running, setRunning] = useState(false);
  const [meter, setMeter] = useState<Meter>({ tokens: 0, spent: 0n, ms: 0, signatures: 0 });
  const [log, setLog] = useState<SignedState[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const [outstanding, setOutstanding] = useState<bigint | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [claim, setClaim] = useState<ClaimResponse | null>(null);
  const [settleTx, setSettleTx] = useState<string | null>(null);
  const [rated, setRated] = useState<string | null>(null);
  const stop = useRef(false);
  const shown = useTypewriter(output);
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    scroller.current?.scrollTo(0, scroller.current.scrollHeight);
  }, [shown]);

  const id = channel?.id ?? null;
  const refreshChain = useCallback(async () => {
    if (id === null) return setChain(null);
    try {
      setChain(await readContract<OnChain>(cfg, cfg.contracts.channel, "get_channel", [sU64(id)]));
    } catch {
      /* keep the last good read; the next poll retries */
    }
  }, [cfg, id]);
  useEffect(() => {
    setChain(null);
    setOutput(""); setLog([]); setClaim(null); setSettleTx(null); setRated(null); setError(null); setRefused(null); setOutstanding(null);
    setMeter({ tokens: 0, spent: 0n, ms: 0, signatures: 0 });
    void refreshChain();
    const t = setInterval(() => void refreshChain(), 10_000);
    return () => clearInterval(t);
  }, [refreshChain]);
  useEffect(() => () => { stop.current = true; }, []);

  const signed = BigInt(channel?.state?.spent ?? 0);
  const unclaimed = chain && signed > chain.paid ? signed - chain.paid : 0n;
  const open = chain?.status[0] === "Open" && now !== null && Number(chain.deadline) > now;
  const price = BigInt(forward?.strikePerMillion ?? cfg.spotPerMillion);

  async function run(mode: Mode): Promise<boolean> {
    if (!channel) return false;
    let ok = true;
    stop.current = false;
    setRunning(true);
    setError(null); setRefused(null); setOutstanding(null); setClaim(null);
    setOutput("");
    setMeter({ tokens: 0, spent: 0n, ms: 0, signatures: 0 });
    let current = channel;
    const startSpent = [BigInt(current.state?.spent ?? 0), chain?.paid ?? 0n].reduce((a, b) => (a > b ? a : b));
    let nonce = BigInt(current.state?.nonce ?? 0);
    const t0 = performance.now();
    let served = 0, signatures = 0;
    try {
      // The provider only starts a run for someone who can sign for the channel's current total.
      let opening = current.state;
      if (!opening || BigInt(opening.spent) < startSpent) {
        opening = await signState(cfg, current, startSpent.toString(), ++nonce);
        current = { ...current, state: opening };
        saveChannel(cfg, current);
      }
      let res: InferResponse = await api.infer(
        mode === "part" || mode === "rest"
          ? { channelId: current.id, batch: mode, state: opening }
          : { channelId: current.id, prompt, state: opening },
      );
      for (;;) {
        served += res.tokens;
        const text = res.text;
        setOutput((o) => o + text);
        if (mode === "cheat") {
          const short = await signState(cfg, current, (BigInt(res.owed) - 1n).toString(), nonce + 1n);
          try {
            await api.infer({ session: res.session, state: short });
            setError("The provider accepted an underpaid state. That should not happen.");
          } catch (e) {
            setRefused(e instanceof Error ? e.message : String(e));
          }
          // The first chunk was delivered, so sign for it properly or the next run is refused.
          current = { ...current, state: await signState(cfg, current, res.owed, (nonce += 2n)) };
          saveChannel(cfg, current);
          break;
        }
        const state = await signState(cfg, current, res.owed, ++nonce);
        current = { ...current, state };
        saveChannel(cfg, current);
        signatures++;
        setLog((l) => [state, ...l].slice(0, 40));
        setMeter({ tokens: served, spent: BigInt(res.owed) - startSpent, ms: performance.now() - t0, signatures });
        if (res.done || stop.current) break;
        res = await api.infer({ session: res.session, state });
      }
    } catch (e) {
      ok = false;
      if (e instanceof HttpError && e.status === 402 && e.owed && BigInt(e.owed) > BigInt(current.state?.spent ?? 0)) {
        setOutstanding(BigInt(e.owed));
      } else {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      setStored(loadChannels(cfg));
      setRunning(false);
    }
    return ok;
  }

  async function payOutstanding() {
    if (!channel || outstanding === null) return;
    const nonce = BigInt(channel.state?.nonce ?? 0) + 1n;
    saveChannel(cfg, { ...channel, state: await signState(cfg, channel, outstanding.toString(), nonce) });
    setStored(loadChannels(cfg));
    setOutstanding(null);
  }

  async function openSpot(): Promise<string | null> {
    if (!wallet.address) return null;
    setBusy("Opening a 1 USDC channel on testnet");
    setError(null);
    try {
      const key = Keypair.random();
      const { ledgerSecs } = await api.clock();
      const r = await wallet.call<bigint>(cfg.contracts.channel, "open", [
        sAddr(wallet.address), sAddr(cfg.provider), sAddr(cfg.usdc.contract), sBytes(key.rawPublicKey()), sI128(STROOPS), sU64(ledgerSecs + 86_400),
      ]);
      const ch: StoredChannel = { id: r.value.toString(), secret: key.secret(), owner: wallet.address, kind: "spot", openTx: r.hash, state: null };
      saveChannel(cfg, ch);
      setStored(loadChannels(cfg));
      setParams({ channel: ch.id });
      return ch.id;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(null);
    }
  }

  async function settle(): Promise<boolean> {
    if (!channel?.state) return false;
    setBusy("Provider is submitting your last signature");
    setError(null);
    try {
      setClaim(await api.claim(channel.id, channel.state));
      await Promise.all([refreshChain(), forwards.refresh(), wallet.refreshBalance()]);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    } finally {
      setBusy(null);
    }
  }

  // ---- the whole demo in one click ----
  const [demo, setDemo] = useState<DemoStep | null>(null);
  const [demoChannel, setDemoChannel] = useState<string | null>(null);
  const demoRunning = useRef<DemoStep | null>(null);
  useEffect(() => {
    if (!demo || demo === "done" || demoRunning.current || wallet.busy || busy || running) return;
    const step = demo;
    const go = (job: Promise<boolean>, next: DemoStep) => {
      demoRunning.current = step;
      void job.then((ok) => {
        demoRunning.current = null;
        setDemo(ok ? next : null);
      });
    };
    if (step === "account") {
      if (wallet.address) setDemo("channel");
      else go(wallet.connectDemo().then(() => true, () => false), "channel");
    } else if (step === "channel") {
      if (!wallet.address) {
        setDemo(null); // the demo account could not be created; wallet.error says why
        return;
      }
      go(openSpot().then((id) => (setDemoChannel(id), id !== null)), "stream");
    } else if (step === "stream") {
      if (channel?.id === demoChannel) go(run("prompt"), "settle");
    } else if (step === "settle") {
      if (channel?.id === demoChannel && channel.state) go(settle(), "done");
    }
  });
  const demoBusy = !!demo && demo !== "done";
  const demoAt = demo ? (demo === "done" ? demoSteps.length : demoSteps.findIndex(([k]) => k === demo)) : -1;
  const startDemo = () => {
    setError(null);
    setDemo(wallet.address ? "channel" : "account");
  };

  async function closeForward() {
    if (!forward) return;
    setBusy("Settling the forward on testnet");
    setError(null);
    try {
      setSettleTx((await api.settle(forward.id)).settleTx);
      await Promise.all([forwards.refresh(), wallet.refreshBalance()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function reclaim() {
    if (!channel) return;
    setBusy("Returning your unused deposit");
    setError(null);
    try {
      await wallet.call(cfg.contracts.channel, "timeout_refund", [sU64(channel.id)]);
      await refreshChain();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function rate(score: number) {
    if (!channel) return;
    setBusy("Recording your score on testnet");
    setError(null);
    try {
      setRated((await wallet.call(cfg.contracts.bond, "attest", [sU64(channel.id), sU32(score)])).hash);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/#21\b/.test(msg) ? "Scores open once a channel has paid 0.1 USDC." : /#20\b/.test(msg) ? "A provider cannot score itself." : /#4\b/.test(msg) ? "This channel has already been scored." : msg);
    } finally {
      setBusy(null);
    }
  }

  const secs = meter.ms / 1000;
  const perSec = secs > 0.2 ? Math.round(meter.tokens / secs) : 0;
  const usdcPerSec = meter.ms > 200 ? (meter.spent * 1000n) / BigInt(Math.round(meter.ms)) : 0n;
  const phase = forward ? forwardPhase(forward, now) : null;
  const settleable = !!phase?.settleable;

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6">
      <PageTitle title="Terminal">
        Every chunk below is released against a signature made in this browser. Nothing touches the chain until you press settle.
      </PageTitle>

      {demo && (
        <Panel className="mb-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label>{demo === "done" ? "The whole demo, done on testnet" : "Running the whole demo"}</Label>
            {demo === "done" && <Button variant="ghost" className="!min-h-9 !px-4 !text-xs" onClick={() => setDemo(null)}>Dismiss</Button>}
          </div>
          <ol className="mt-3 grid gap-2 sm:grid-cols-4">
            {demoSteps.map(([k, label], i) => {
              const state = i < demoAt ? "done" : i === demoAt ? "now" : "next";
              return (
                <li key={k} aria-current={state === "now" ? "step" : undefined}
                  className={`flex items-center gap-2 rounded-md border px-3 py-2 text-xs ${state === "done" ? "border-lilac-500/40 text-ink-100" : state === "now" ? "border-grape-500 text-ink-100" : "border-line text-ink-500"}`}>
                  <span className={`h-2 w-2 shrink-0 rounded-full ${state === "done" ? "bg-lilac-500" : state === "now" ? "animate-pulse bg-grape-400" : "bg-night-600"}`} />
                  {label}
                </li>
              );
            })}
          </ol>
          {demo === "done" && claim && (
            <p className="mt-3 text-xs text-ink-300">
              {meter.signatures} signatures paid for {meter.tokens} tokens off-chain; one transaction moved {usdc(claim.paid)} USDC to the provider: <TxLink hash={claim.claimTx} />. Try to underpay next, or score the provider.
            </p>
          )}
        </Panel>
      )}

      {!wallet.address ? (
        <Panel>
          <Empty title="No wallet connected" art="bolt">
            You need a testnet account to open a payment channel. A demo account takes about 20 seconds.
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Button disabled={!!wallet.busy || demoBusy} onClick={startDemo}>{demoBusy ? "Running the demo" : "Run the whole demo"}</Button>
              <Button variant="ghost" disabled={!!wallet.busy || demoBusy} onClick={() => void wallet.connectDemo()}>{wallet.busy && !demo ? wallet.busy : "Just a demo account"}</Button>
              <Button variant="ghost" disabled={!!wallet.busy || demoBusy} onClick={() => void wallet.connectFreighter()}>Connect Freighter</Button>
            </div>
            {wallet.error && <div className="mt-4"><ErrorNote>{wallet.error}</ErrorNote></div>}
          </Empty>
        </Panel>
      ) : !channel ? (
        <Panel>
          <Empty title="Open your first channel" art="coins">
            Deposit 1 demo USDC into a payment channel with the provider and pay as you go, or buy a forward and draw tokens at its strike.
            <div className="mt-5 flex flex-wrap justify-center gap-3">
              <Button disabled={!!busy || demoBusy} onClick={() => void openSpot()}>{busy ?? "Open a 1 USDC channel"}</Button>
              <Button variant="ghost" disabled={!!busy || demoBusy} onClick={startDemo}>Run the whole demo</Button>
              <Link to="/market" className="inline-flex min-h-11 items-center rounded-full border border-line-strong bg-night-900/60 px-5 text-sm font-semibold hover:border-grape-400">Buy a forward instead</Link>
            </div>
            {error && <div className="mt-4"><ErrorNote>{error}</ErrorNote></div>}
          </Empty>
        </Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div className="min-w-0 space-y-4">
            <Panel className="grid grid-cols-2 gap-x-4 gap-y-5 p-4 sm:grid-cols-4 sm:p-5">
              <Stat label="Tokens per second" value={perSec.toLocaleString("en-US")} live={running} />
              <Stat label="USDC per second" value={usdcFixed(usdcPerSec)} live={running} />
              <Stat label="Spent this run" value={usdcFixed(meter.spent)} live={meter.spent > 0n} />
              <Stat label="Signatures" value={meter.signatures.toLocaleString("en-US")} live={running} />
            </Panel>

            <Panel>
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <Label>{cfg.model.label}</Label>
                <span className="flex items-center gap-2 text-xs font-semibold text-ink-500">
                  <span className={`h-2 w-2 rounded-full ${running ? "animate-pulse bg-lilac-500" : "bg-night-600"}`} />
                  {running ? "Streaming" : "Idle"}
                </span>
              </div>
              <div ref={scroller} className="h-64 overflow-y-auto whitespace-pre-wrap p-4 text-base leading-7 sm:h-80 sm:p-5" aria-live="polite">
                {shown || <span className="text-ink-500">The response will stream here.</span>}
                {(running || shown.length < output.length) && <span className="ml-0.5 inline-block h-4 w-2 translate-y-0.5 bg-lilac-500" />}
              </div>
              {refused && (
                <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="mx-4 mb-4 rounded-md border border-orchid-500/40 bg-orchid-900 p-3">
                  <Label>Provider refused to continue</Label>
                  <p className="mt-2 text-xs text-ink-100 first-letter:uppercase [overflow-wrap:anywhere]">{refused}</p>
                </motion.div>
              )}
              <div className="border-t border-line p-3 sm:p-4">
                <label htmlFor="prompt" className="sr-only">Prompt</label>
                <textarea id="prompt" value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} maxLength={2000} disabled={running}
                  className="w-full resize-none rounded-md border border-line-strong bg-night-950 p-3 text-base text-ink-100 placeholder:text-ink-500 focus:border-grape-500 disabled:text-ink-500" placeholder="Ask something" />
                <div className="mt-1 flex flex-wrap gap-x-4">
                  {examples.map((x) => (
                    <button key={x} type="button" disabled={running} onClick={() => setPrompt(x)} className="min-h-11 text-left text-xs text-ink-500 hover:text-grape-300 disabled:hover:text-ink-500">{x}</button>
                  ))}
                </div>
                <div className="mt-2 flex flex-wrap gap-2">
                  {running ? (
                    <Button variant="ghost" onClick={() => { stop.current = true; }}>Stop</Button>
                  ) : (
                    <>
                      <Button disabled={!open || !prompt.trim() || !!busy || demoBusy} onClick={() => void run("prompt")}>Run</Button>
                      <Button variant="danger" disabled={!open || !prompt.trim() || !!busy || demoBusy} onClick={() => void run("cheat")}>Try to underpay</Button>
                      <Button variant="ghost" disabled={!!busy || demoBusy} onClick={startDemo} title="Opens a fresh 1 USDC channel, streams an answer and settles it">Run the whole demo</Button>
                    </>
                  )}
                </div>
                {forward && !running && (
                  <div className="mt-4 rounded-md border border-line p-3">
                    <Label>Bulk delivery (simulated workload)</Label>
                    <p className="mt-2 text-xs text-ink-300">A lot is a million tokens. Draw it down in ten signed blocks to see a full delivery, or take 40% and let the provider miss its date.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button variant="ghost" disabled={!open || !!busy} onClick={() => void run("part")}>Draw 40%</Button>
                      <Button variant="ghost" disabled={!open || !!busy} onClick={() => void run("rest")}>Draw everything left</Button>
                    </div>
                  </div>
                )}
              </div>
            </Panel>

            {error && <ErrorNote>{error}</ErrorNote>}
            {outstanding !== null && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-grape-500/50 bg-night-900 p-3 text-sm">
                <span>The provider has served tokens on this channel that are not signed for yet. Sign for a total of <span className="num text-xs text-grape-300">{usdcFixed(outstanding)} USDC</span> to keep going.</span>
                <Button onClick={() => void payOutstanding()}>Sign for it</Button>
              </div>
            )}

            <Panel>
              <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
                <Label>Signed channel states</Label>
                <Label>{meter.signatures ? `${meter.signatures} this run` : "Off-chain"}</Label>
              </div>
              {log.length === 0 ? (
                <p className="px-4 py-6 text-sm text-ink-500">Each chunk you pay for adds a line here: the new total and the ed25519 signature.</p>
              ) : (
                <ul className="max-h-56 divide-y divide-line overflow-y-auto">
                  <AnimatePresence initial={false}>
                    {log.map((s) => (
                      <motion.li key={s.nonce} layout initial={{ opacity: 0, backgroundColor: "rgba(192,132,252,0.28)" }} animate={{ opacity: 1, backgroundColor: "rgba(192,132,252,0)" }} transition={{ duration: 0.8 }}
                        className="num grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-4 px-4 py-2 text-xs">
                        <span className="text-ink-100">{usdcFixed(BigInt(s.spent))}</span>
                        <span className="truncate text-right uppercase text-ink-500">{s.sig}</span>
                      </motion.li>
                    ))}
                  </AnimatePresence>
                </ul>
              )}
            </Panel>
          </div>

          <aside className="min-w-0 space-y-4">
            <Panel className="p-4">
              <label htmlFor="channel" className="block"><Label>Payment channel</Label></label>
              <select id="channel" value={channel.id} disabled={running || !!busy} onChange={(e) => setParams({ channel: e.target.value })}
                className="num mt-2 min-h-11 w-full rounded-md border border-line-strong bg-night-950 px-3 text-sm">
                {mine.map((c) => (
                  <option key={c.id} value={c.id}>{c.kind === "forward" ? `Forward ${c.forwardId}, channel ${c.id}` : `Pay as you go, channel ${c.id}`}</option>
                ))}
              </select>
              <dl className="mt-4 space-y-3 text-sm">
                {[
                  ["Price", `${usdc(price)} USDC / 1M`],
                  ["Deposit", chain ? `${usdc(chain.deposit)} USDC` : "…"],
                  ["Claimed on-chain", chain ? `${usdc(chain.paid)} USDC` : "…"],
                  ["Signed, not yet claimed", chain ? `${usdc(unclaimed)} USDC` : "…"],
                  [open ? "Closes in" : "Deadline", chain && now !== null ? duration(Number(chain.deadline) - now) : "…"],
                ].map(([k, v]) => (
                  <div key={k} className="flex items-baseline justify-between gap-3">
                    <dt className="text-ink-500">{k}</dt>
                    <dd className="num text-right text-xs">{v}</dd>
                  </div>
                ))}
              </dl>
              <div className="mt-3 flex items-center justify-between text-xs text-ink-500">
                <span>Opened in</span><TxLink hash={channel.openTx} />
              </div>
              {chain?.status[0] === "Open" && now !== null && now > Number(chain.deadline) && chain.deposit > chain.paid && (
                <Button className="mt-4 w-full" disabled={!!busy} onClick={() => void reclaim()}>Reclaim {usdc(chain.deposit - chain.paid)} USDC</Button>
              )}
              {chain?.status[0] === "Refunded" && <p className="mt-4 text-xs text-ink-500">This channel is closed and its unused deposit has been returned to you.</p>}
              <Button variant="ghost" className="mt-4 w-full" disabled={running || !!busy} onClick={() => void openSpot()}>Open another 1 USDC channel</Button>
            </Panel>

            <Panel className="p-4">
              <Label>Settlement</Label>
              <p className="mt-2 text-xs text-ink-300">The provider submits your latest signature and the contract pays it the difference since the last claim. One transaction.</p>
              <Button className="mt-3 w-full" disabled={running || !!busy || unclaimed === 0n} onClick={() => void settle()}>
                {unclaimed > 0n ? `Settle ${usdc(unclaimed)} USDC` : "Nothing to settle"}
              </Button>
              {busy && (
                <div role="status" className="mt-3 flex items-center gap-2 text-xs text-ink-300">
                  <span className="h-2 w-2 animate-pulse rounded-full bg-lilac-500" />{busy}
                </div>
              )}
              {claim && (
                <motion.div initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="mt-3 space-y-2 rounded-md border border-lilac-500/40 p-3 text-xs">
                  <div className="flex justify-between gap-2"><span className="text-ink-300">Paid {usdc(claim.paid)} USDC</span><TxLink hash={claim.claimTx} /></div>
                  {claim.receiptTx && (
                    <div className="flex justify-between gap-2"><span className="text-ink-300">{fmtTokens(claim.tokensDelivered ?? 0)} tokens proven</span><TxLink hash={claim.receiptTx} /></div>
                  )}
                </motion.div>
              )}
              {chain && chain.paid > 0n && (
                <div className="mt-5 border-t border-line pt-4">
                  <Label>Score this provider</Label>
                  {rated ? (
                    <p className="mt-2 text-xs text-ink-300">Recorded on-chain in <TxLink hash={rated} /></p>
                  ) : (
                    <>
                      <p className="mt-2 text-xs text-ink-300">One score per channel, weighted by what you paid. A day that averages under 60 costs the provider bond, and the people who scored it low share what is slashed.</p>
                      {chain.paid < MIN_SCORE_SPEND ? (
                        <p className="mt-2 text-xs text-ink-500">This channel has paid {usdc(chain.paid)} USDC. Scores open at {usdc(MIN_SCORE_SPEND)} USDC, so nobody can sway a provider's average with a crowd of tiny channels.</p>
                      ) : (
                        <div className="mt-3 grid grid-cols-3 gap-2">
                          {([["Poor", 20], ["Fine", 70], ["Great", 95]] as const).map(([label, score]) => (
                            <Button key={label} variant="ghost" className="!px-1" disabled={running || !!busy} onClick={() => void rate(score)}>{label}</Button>
                          ))}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </Panel>

            {forward && (
              <Panel className="p-4">
                <div className="flex items-center justify-between"><Label>Forward {forward.id}</Label><StatusBadge status={forward.status} /></div>
                <div className="num mt-3 text-sm">{fmtTokens(forward.tokensDelivered)} <span className="text-ink-500">/ {fmtTokens(forward.tokensCommitted)} tokens proven</span></div>
                <div className="mt-2 h-2 overflow-hidden rounded-sm bg-night-800">
                  <motion.div className="h-full bg-lilac-500" animate={{ width: `${Number((BigInt(forward.tokensDelivered) * 1000n) / BigInt(forward.tokensCommitted)) / 10}%` }} />
                </div>
                <dl className="mt-4 space-y-2 text-sm">
                  <div className="flex justify-between"><dt className="text-ink-500">Stake at risk</dt><dd className="num text-xs">{usdc(forward.stake)} USDC</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-500">Delivery due</dt><dd className="num text-xs">{now === null ? "…" : duration(forward.deliveryEpoch - now)}</dd></div>
                  <div className="flex justify-between"><dt className="text-ink-500">Dispute window</dt><dd className="num text-xs">{duration(forward.disputeSecs)} after delivery</dd></div>
                </dl>
                {(forward.status === "Sold" || forward.status === "Delivered") && (
                  <>
                    <Button variant="ghost" className="mt-4 w-full" disabled={running || !!busy || !settleable} onClick={() => void closeForward()}>Settle the forward</Button>
                    {!settleable && <p className="mt-2 text-xs text-ink-500">{phase?.label.startsWith("Dispute") ? `The provider can still land payments it holds for ${phase.label.slice(8)}. Then anyone can settle, and a short delivery is slashed.` : "Opens when the full amount is claimed, or once the delivery date and dispute window have passed."}</p>}
                  </>
                )}
                {settleTx && <p className="mt-3 text-xs text-ink-300">Settled in <TxLink hash={settleTx} /></p>}
              </Panel>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
