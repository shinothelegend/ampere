/** Order book of token-credit forwards, with a buy ticket and the connected wallet's positions. */
import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Keypair } from "@stellar/stellar-sdk";
import { AddressLink, Button, Empty, ErrorNote, Label, Panel, PageTitle, Skeleton, StatusBadge, TxLink, useConfig } from "../components/ui";
import { api, usePolled, type Forward, type ProviderStats } from "../lib/api";
import { duration, forwardPhase, tokens, usdc } from "../lib/format";
import { loadChannels, sAddr, sBytes, sU64, saveChannel } from "../lib/stellar";
import { useLedgerNow } from "../lib/clock";
import { useWallet } from "../lib/wallet";

type Tab = "open" | "mine" | "history";

function Risk({ stats }: { stats: ProviderStats | undefined }) {
  const closed = stats ? stats.settled + stats.slashed : 0;
  let label = "No history", style = "border-line-strong text-ink-500";
  if (stats && closed > 0) {
    if (stats.slashed === 0) [label, style] = ["Clean", "border-lilac-500/50 text-lilac-500"];
    else if (stats.slashed * 4 < closed) [label, style] = ["Some misses", "border-grape-500/50 text-grape-300"];
    else [label, style] = ["High risk", "border-orchid-500/50 text-orchid-500"];
  }
  return (
    <span title={stats ? `${stats.settled} settled, ${stats.slashed} slashed` : undefined} className={`inline-block whitespace-nowrap rounded-full border bg-night-900/60 px-3 py-0.5 text-xs font-semibold ${style}`}>
      {label}
    </span>
  );
}

const listingKinds = [
  ["flash", "1M tokens at 2.00 USDC, 4 minutes"],
  ["hour", "2M tokens at 1.80 USDC, 1 hour"],
  ["day", "5M tokens at 1.50 USDC, 24 hours"],
  ["month", "10M tokens at 1.20 USDC, 30 days"],
] as const;

export default function Market() {
  const cfg = useConfig();
  const wallet = useWallet();
  const now = useLedgerNow();
  const forwards = usePolled(api.forwards, 6000);
  const providers = usePolled(api.providers, 15_000);
  const [tab, setTab] = useState<Tab>("open");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [bought, setBought] = useState<{ tx: string; channelId: string; forwardId: string } | null>(null);
  const [settled, setSettled] = useState<{ tx: string; id: string; status: string } | null>(null);

  const all = forwards.data;
  const live = (f: Forward) => f.status === "Listed" && (now === null || f.deliveryEpoch > now);
  const mine = (f: Forward) => !!wallet.address && f.buyer === wallet.address;
  const rows = (all ?? [])
    .filter((f) => (tab === "open" ? live(f) : tab === "mine" ? mine(f) : !live(f)))
    .sort((a, b) => (tab === "open" ? (BigInt(a.strikePerMillion) < BigInt(b.strikePerMillion) ? -1 : 1) : Number(b.id) - Number(a.id)));
  const selected = (all ?? []).find((f) => f.id === selectedId && live(f)) ?? (tab === "open" ? rows[0] : undefined) ?? null;
  const statsFor = (address: string) => providers.data?.find((p) => p.address === address);

  async function buy(f: Forward) {
    if (!wallet.address) return;
    setBusy("Escrowing USDC and opening your channel");
    setError(null);
    setBought(null);
    try {
      const key = Keypair.random();
      const r = await wallet.call<bigint>(cfg.contracts.forward, "buy_forward", [sAddr(wallet.address), sU64(f.id), sBytes(key.rawPublicKey())]);
      const channelId = r.value.toString();
      saveChannel(cfg, { id: channelId, secret: key.secret(), owner: wallet.address, kind: "forward", forwardId: f.id, openTx: r.hash, state: null });
      setBought({ tx: r.hash, channelId, forwardId: f.id });
      setTab("mine");
      await forwards.refresh();
      setTimeout(() => void forwards.refresh(), 4500); // the server caches forwards for 4s
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function list(kind: string) {
    setBusy("Asking the demo provider to stake and list");
    setError(null);
    try {
      const r = await api.list(kind);
      await forwards.refresh();
      setTab("open");
      setSelectedId(r.forwardId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function settle(f: Forward) {
    setBusy(`Settling forward ${f.id}`);
    setError(null);
    setSettled(null);
    try {
      const r = await api.settle(f.id);
      setSettled({ tx: r.settleTx, id: f.id, status: r.forward.status });
      await Promise.all([forwards.refresh(), wallet.refreshBalance()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  const keys = new Set(loadChannels(cfg).map((c) => c.id));
  const tabs: [Tab, string][] = [["open", "Open listings"], ["mine", "My positions"], ["history", "History"]];

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6">
      <PageTitle title="Market">Inference tokens for later delivery. Each listing is backed by 110% of its price in locked USDC, and pays the buyer, up to what it paid, if the provider misses the date and its dispute window.</PageTitle>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          {error && <ErrorNote>{error}</ErrorNote>}
          <AnimatePresence>
            {bought && (
              <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-lilac-500/40 bg-night-900 p-3 text-sm">
                <span>Forward {bought.forwardId} is yours. Channel {bought.channelId} is open. <TxLink hash={bought.tx}>View transaction</TxLink></span>
                <Link to={`/terminal?channel=${bought.channelId}`} className="btn-grape inline-flex min-h-11 items-center rounded-full px-5 text-sm font-semibold">Draw tokens in the terminal</Link>
              </motion.div>
            )}
            {settled && (
              <motion.div initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} role="status" className="flex flex-wrap items-center gap-3 rounded-md border border-line-strong bg-night-900 p-3 text-sm">
                Forward {settled.id} <StatusBadge status={settled.status} /> <TxLink hash={settled.tx}>View transaction</TxLink>
              </motion.div>
            )}
          </AnimatePresence>

          <Panel>
            <div role="tablist" className="flex gap-1 border-b border-line px-2">
              {tabs.map(([id, label]) => (
                <button key={id} role="tab" type="button" aria-selected={tab === id} onClick={() => setTab(id)}
                  className={`relative min-h-11 px-2 text-xs font-medium sm:px-3 sm:text-sm ${tab === id ? "text-ink-100" : "text-ink-500 hover:text-ink-300"}`}>
                  {label}
                  {tab === id && <motion.span layoutId="market-tab" className="absolute inset-x-2 bottom-0 h-px bg-grape-500" />}
                </button>
              ))}
            </div>

            {all === null ? (
              forwards.error ? <div className="p-4"><ErrorNote>{forwards.error}</ErrorNote></div>
                : <div className="space-y-2 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
            ) : rows.length === 0 ? (
              <Empty art="hourglass" title={tab === "open" ? "No open listings" : tab === "mine" ? "No positions yet" : "No history yet"}>
                {tab === "open" ? "Ask the demo provider to list one from the panel on this page. It takes a few seconds."
                  : tab === "mine" ? (wallet.address ? "Forwards you buy with this wallet appear here." : "Connect a wallet to see the forwards it has bought.")
                  : "Settled, slashed and expired forwards appear here."}
              </Empty>
            ) : (
              <ul className="divide-y divide-line">
                <li aria-hidden className="hidden grid-cols-[minmax(0,1.2fr)_1fr_1fr_1fr_1fr_8.5rem] gap-3 px-4 py-3 text-xs font-semibold text-ink-500 md:grid">
                  <span>Model</span><span className="text-right">Tokens</span><span className="text-right">USDC / 1M</span><span className="text-right">Stake</span><span className="text-right">Due in</span><span className="text-right">{tab === "open" ? "Provider" : "Status"}</span>
                </li>
                {rows.map((f, i) => {
                  const phase = forwardPhase(f, now);
                  const canSettle = phase.settleable;
                  const cells = (
                    <>
                      <span className="min-w-0 truncate text-xs font-semibold first-letter:uppercase">{f.modelId}</span>
                      <span className="num text-right text-xs">{tokens(f.tokensCommitted)}<span className="text-ink-500 md:hidden"> tokens</span></span>
                      <span className="num text-right text-xs text-grape-300">{usdc(f.strikePerMillion)}<span className="text-ink-500 md:hidden"> /1M</span></span>
                      <span className="num hidden text-right text-xs md:block">{usdc(f.stake)}</span>
                      <span className={`num text-right text-xs ${phase.label.startsWith("Dispute") ? "text-lilac-400" : ""}`}>{phase.label}</span>
                      <span className="text-right">{tab === "open" ? <Risk stats={statsFor(f.provider)} /> : <StatusBadge status={f.status} />}</span>
                    </>
                  );
                  const grid = "grid w-full grid-cols-2 items-center gap-x-3 gap-y-1.5 px-4 py-3 text-left md:grid-cols-[minmax(0,1.2fr)_1fr_1fr_1fr_1fr_8.5rem]";
                  return (
                    <motion.li key={`${tab}-${f.id}`} layout="position" initial={{ opacity: 0, x: -18 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.5, delay: Math.min(i, 10) * 0.06 }}>
                      {tab === "open" ? (
                        <button type="button" aria-pressed={selected?.id === f.id} onClick={() => setSelectedId(f.id)} className={`${grid} transition-colors ${selected?.id === f.id ? "bg-night-800 shadow-[inset_2px_0_0_#c084fc]" : "hover:bg-night-850"}`}>{cells}</button>
                      ) : (
                        <div className={grid}>{cells}</div>
                      )}
                      {tab === "mine" && (
                        <div className="flex flex-wrap items-center gap-2 px-4 pb-3">
                          <span className="num text-xs text-ink-500">{tokens(f.tokensDelivered)} of {tokens(f.tokensCommitted)} tokens proven</span>
                          {f.channelId !== null && keys.has(f.channelId) && (
                            <Link to={`/terminal?channel=${f.channelId}`} className="inline-flex min-h-11 items-center rounded-full border border-line-strong px-4 text-xs font-semibold hover:border-grape-400">Open in terminal</Link>
                          )}
                          {canSettle && <Button variant="ghost" className="!text-xs" disabled={!!busy} onClick={() => void settle(f)}>Settle</Button>}
                        </div>
                      )}
                    </motion.li>
                  );
                })}
              </ul>
            )}
          </Panel>
        </div>

        <aside className="min-w-0 space-y-4">
          <Panel className="p-4">
            <Label>Buy ticket</Label>
            {selected ? (
              <>
                <div className="mt-3 flex items-baseline justify-between gap-3">
                  <span className="font-display text-3xl font-extrabold">Forward {selected.id}</span>
                  <Risk stats={statsFor(selected.provider)} />
                </div>
                <dl className="mt-4 space-y-3 text-sm">
                  {[
                    ["You receive", `${tokens(selected.tokensCommitted)} tokens`],
                    ["Price per 1M", `${usdc(selected.strikePerMillion)} USDC`],
                    ["You escrow", `${usdc(selected.notional)} USDC`],
                    ["Provider has locked", `${usdc(selected.stake)} USDC`],
                    ["If delivery falls short", `unused escrow back, plus up to ${usdc(BigInt(selected.stake) / 2n)} USDC of stake, never more than you paid`],
                    ["Delivery due in", now === null ? "…" : duration(selected.deliveryEpoch - now)],
                    ["Then a dispute window of", duration(selected.disputeSecs)],
                  ].map(([k, v]) => (
                    <div key={k} className="flex items-baseline justify-between gap-3">
                      <dt className="text-ink-500">{k}</dt><dd className="num text-right text-xs">{v}</dd>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-3"><dt className="text-ink-500">Provider</dt><dd><AddressLink address={selected.provider} /></dd></div>
                </dl>
                {wallet.address ? (
                  <Button className="mt-5 w-full" disabled={!!busy || wallet.address === selected.provider} onClick={() => void buy(selected)}>Buy for {usdc(selected.notional)} USDC</Button>
                ) : (
                  <Button className="mt-5 w-full" disabled={!!wallet.busy} onClick={() => void wallet.connectDemo()}>{wallet.busy ?? "Use a demo account to buy"}</Button>
                )}
                {wallet.error && <div className="mt-3"><ErrorNote>{wallet.error}</ErrorNote></div>}
              </>
            ) : (
              <p className="mt-3 text-sm text-ink-500">Pick an open listing to see its terms.</p>
            )}
            {busy && (
              <div role="status" className="mt-3 flex items-center gap-2 text-xs text-ink-300">
                <span className="h-2 w-2 animate-pulse rounded-full bg-lilac-500" />{busy}
              </div>
            )}
          </Panel>

          <Panel className="p-4">
            <Label>Demo provider</Label>
            <p className="mt-2 text-xs text-ink-300">Ask it to stake and list a new forward. The 4-minute one has a 2-minute dispute window, short enough to watch a missed delivery get slashed.</p>
            <div className="mt-3 space-y-2">
              {listingKinds.map(([kind, label]) => (
                <Button key={kind} variant="ghost" className="num w-full !justify-start !rounded-md !px-4 !text-left !text-xs" disabled={!!busy} onClick={() => void list(kind)}>{label}</Button>
              ))}
            </div>
          </Panel>
        </aside>
      </div>
    </div>
  );
}
