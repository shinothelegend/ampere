/** Provider dashboard: leaderboard, bond management, listings, scores and slash history. */
import { motion } from "framer-motion";
import { useState, type FormEvent } from "react";
import { AddressLink, Button, Empty, ErrorNote, Label, Panel, PageTitle, Skeleton, Stat, StatusBadge, TxLink, useConfig } from "../components/ui";
import { api, usePolled } from "../lib/api";
import { LOT, ago, parseUsdc, tokens, usdc } from "../lib/format";
import { describe } from "../lib/events";
import { readContract, sAddr, sI128, sStr, sU64 } from "../lib/stellar";
import { useWallet } from "../lib/wallet";

const input = "num min-h-11 w-full min-w-0 rounded-md border border-line-strong bg-night-950 px-3 text-sm text-ink-100 placeholder:text-ink-500 focus:border-grape-500";

export default function Provider() {
  const cfg = useConfig();
  const wallet = useWallet();
  const providers = usePolled(api.providers, 10_000);
  const forwards = usePolled(api.forwards, 8000);
  const events = usePolled(api.events, 8000);
  const [picked, setPicked] = useState<string | null>(null);
  const address = picked ?? cfg.provider;
  const isMe = address === wallet.address;
  const bond = usePolled(() => readContract<{ total: bigint; locked: bigint }>(cfg, cfg.contracts.bond, "bond_of", [sAddr(address)]).then((b) => ({ ...b, address })), 10_000);
  const acct = bond.data?.address === address ? bond.data : null;

  const [amount, setAmount] = useState("");
  const [form, setForm] = useState({ model: "", lots: "1", strike: "", hours: "24", dispute: "3600" });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function act(label: string, job: () => Promise<{ hash: string }>) {
    setBusy(label);
    setError(null);
    setDone(null);
    try {
      setDone((await job()).hash);
      await Promise.all([bond.refresh(), forwards.refresh(), providers.refresh()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  function moveBond(method: "post_bond" | "withdraw_bond") {
    const v = parseUsdc(amount);
    if (!v) return setError("Enter an amount in USDC, for example 25 or 12.5.");
    void act(method === "post_bond" ? "Posting bond" : "Withdrawing bond", () => wallet.call(cfg.contracts.bond, method, [sAddr(address), sI128(v)]));
  }

  function list(e: FormEvent) {
    e.preventDefault();
    const strike = parseUsdc(form.strike);
    if (!form.model.trim()) return setError("Enter the model you are selling tokens for.");
    if (!/^[1-9]\d{0,5}$/.test(form.lots)) return setError("Lots must be a whole number, 1 or more.");
    if (!strike) return setError("Enter a price per million tokens in USDC, for example 1.5.");
    if (!/^[1-9]\d{0,3}$/.test(form.hours)) return setError("Delivery must be a whole number of hours, 1 or more.");
    void act("Staking and listing", async () => {
      const { ledgerSecs } = await api.clock();
      return wallet.call(cfg.contracts.forward, "list_forward", [sAddr(address), sStr(form.model.trim()), sU64(BigInt(form.lots) * LOT), sI128(strike), sU64(ledgerSecs + Number(form.hours) * 3600), sU64(BigInt(form.dispute))]);
    });
  }

  const listings = (forwards.data ?? []).filter((f) => f.provider === address);
  const listingIds = new Set(listings.map((f) => f.id));
  const stats = providers.data?.find((p) => p.address === address);
  const evs = events.data ?? [];
  const slashes = evs.filter((e) => (e.type === "bond_slashed" && e.topic === address) || (e.type === "stake_slashed" && e.topic !== null && listingIds.has(e.topic)));
  const scores = evs.filter((e) => e.type === "attested" && e.topic === address);
  const addresses = [...new Set([cfg.provider, ...(wallet.address ? [wallet.address] : []), ...(providers.data ?? []).map((p) => p.address)])];

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6">
      <PageTitle title="Provider">What a provider has at stake, what it has promised, and how that has gone. All of it is read from the contracts.</PageTitle>

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Choose a provider">
        {addresses.map((a) => (
          <button key={a} type="button" aria-pressed={a === address} onClick={() => setPicked(a)}
            className={`min-h-11 rounded-full border px-5 text-xs font-semibold transition-colors ${a === address ? "border-grape-500 text-grape-300" : "border-line text-ink-500 hover:text-ink-300"}`}>
            {a === wallet.address ? "My account" : a === cfg.provider ? "Demo provider" : `${a.slice(0, 4)}…${a.slice(-4)}`}
          </button>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="min-w-0 space-y-4">
          <Panel className="grid grid-cols-2 gap-x-4 gap-y-5 p-4 sm:grid-cols-4 sm:p-5">
            {acct ? (
              <>
                <Stat label="Bond" value={usdc(acct.total)} unit="USDC" />
                <Stat label="Locked" value={usdc(acct.locked)} unit="USDC" />
                <Stat label="Free" value={usdc(acct.total - acct.locked)} unit="USDC" live />
                <Stat label="Tokens proven" value={stats ? tokens(stats.tokensDelivered) : providers.data ? "0" : "…"} />
              </>
            ) : (
              [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)
            )}
          </Panel>

          <Panel>
            <div className="border-b border-line px-4 py-3"><Label>Forwards</Label></div>
            {forwards.data === null ? (
              <div className="space-y-2 p-4"><Skeleton className="h-10" /><Skeleton className="h-10" /></div>
            ) : listings.length === 0 ? (
              <Empty title="Nothing listed" art="shield">{isMe ? "Post bond, then list your first forward with the form on this page." : "This provider has not listed any forwards."}</Empty>
            ) : (
              <ul className="divide-y divide-line">
                {listings.map((f) => (
                  <li key={f.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
                    <span className="min-w-0 basis-2/3 truncate text-xs font-semibold first-letter:uppercase sm:flex-1 sm:basis-0">{f.modelId}</span>
                    <span className="num text-xs">{tokens(f.tokensDelivered)} / {tokens(f.tokensCommitted)}</span>
                    <span className="num text-xs text-grape-300">{usdc(f.strikePerMillion)} /1M</span>
                    <StatusBadge status={f.status} />
                    {isMe && f.status === "Listed" && (
                      <Button variant="ghost" className="!text-xs" disabled={!!busy} onClick={() => void act(`Cancelling forward ${f.id}`, () => wallet.call(cfg.contracts.forward, "cancel_forward", [sU64(f.id)]))}>Cancel</Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <div className="grid gap-4 md:grid-cols-2">
            <Panel>
              <div className="flex items-center justify-between border-b border-line px-4 py-3">
                <Label>Buyer scores</Label>
                {stats && stats.attestations.count > 0 && <span className="num text-xs">Today {stats.attestations.averageScore}/100</span>}
              </div>
              {scores.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-ink-500">No buyer has scored this provider recently.</p>
              ) : (
                <ul className="divide-y divide-line">
                  {scores.slice(0, 12).map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"><span className="num text-ink-300">{describe(e)}</span><TxLink hash={e.tx}>{ago(e.at)}</TxLink></li>
                  ))}
                </ul>
              )}
            </Panel>
            <Panel>
              <div className="border-b border-line px-4 py-3"><Label>Slash history</Label></div>
              {slashes.length === 0 ? (
                <p className="px-4 py-8 text-center text-sm text-ink-500">{stats && stats.slashed > 0 ? `${stats.slashed} slashed forwards, older than the event window.` : "Never slashed."}</p>
              ) : (
                <ul className="divide-y divide-line">
                  {slashes.slice(0, 12).map((e) => (
                    <li key={e.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-xs"><span className="num text-orchid-500">{describe(e)}</span><TxLink hash={e.tx}>{ago(e.at)}</TxLink></li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>

          <Panel>
            <div className="border-b border-line px-4 py-3"><Label>Leaderboard by tokens proven on-chain</Label></div>
            {providers.data === null ? (
              providers.error ? <div className="p-4"><ErrorNote>{providers.error}</ErrorNote></div> : <div className="p-4"><Skeleton className="h-10" /></div>
            ) : (
              <ul className="divide-y divide-line">
                {[...providers.data].sort((a, b) => (BigInt(a.tokensDelivered) < BigInt(b.tokensDelivered) ? 1 : -1)).map((p, i) => (
                  <motion.li key={p.address} layout initial={{ opacity: 0, x: -18 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ duration: 0.5, delay: Math.min(i, 8) * 0.07 }} className="flex flex-wrap items-center gap-x-5 gap-y-1 px-4 py-3">
                    <span className="min-w-0 flex-1"><AddressLink address={p.address} /></span>
                    <span className="num text-xs">{tokens(p.tokensDelivered)} tokens</span>
                    <span className="num text-xs text-lilac-500">{p.settled} settled</span>
                    <span className="num text-xs text-orchid-500">{p.slashed} slashed</span>
                  </motion.li>
                ))}
              </ul>
            )}
          </Panel>
        </div>

        <aside className="min-w-0 space-y-4">
          {isMe ? (
            <>
              <Panel className="p-4">
                <label htmlFor="amount"><Label>Move bond</Label></label>
                <input id="amount" className={`${input} mt-2`} inputMode="decimal" placeholder="Amount in USDC" value={amount} onChange={(e) => setAmount(e.target.value)} />
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <Button disabled={!!busy} onClick={() => moveBond("post_bond")}>Post</Button>
                  <Button variant="ghost" disabled={!!busy} onClick={() => moveBond("withdraw_bond")}>Withdraw</Button>
                </div>
              </Panel>
              <Panel className="p-4">
                <form onSubmit={list} noValidate>
                  <Label>List a forward</Label>
                  <div className="mt-3 space-y-3">
                    {([
                      ["model", "Model", "Llama-3.3-70b"],
                      ["lots", "Lots of 1M tokens", "1"],
                      ["strike", "USDC per 1M tokens", "1.50"],
                      ["hours", "Deliver within, hours", "24"],
                    ] as const).map(([key, label, placeholder]) => (
                      <label key={key} className="block">
                        <span className="text-xs text-ink-300">{label}</span>
                        <input className={`${input} mt-1`} value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
                      </label>
                    ))}
                    <label className="block">
                      <span className="text-xs text-ink-300">Dispute window</span>
                      <select className={`${input} mt-1`} value={form.dispute} onChange={(e) => setForm({ ...form, dispute: e.target.value })}>
                        <option value="600">10 minutes</option>
                        <option value="3600">1 hour</option>
                        <option value="86400">24 hours</option>
                      </select>
                    </label>
                  </div>
                  <p className="mt-3 text-xs text-ink-500">Listing locks 110% of the total price from your free bond until the forward settles. After the delivery date you have the dispute window to land payments you hold before a short delivery can be slashed.</p>
                  <Button type="submit" className="mt-3 w-full" disabled={!!busy}>Stake and list</Button>
                </form>
              </Panel>
            </>
          ) : (
            <Panel className="p-4">
              <Label>Be a provider</Label>
              <p className="mt-2 text-sm text-ink-300">
                {wallet.address ? "Switch to My account to post a bond and list forwards of your own." : "Connect a wallet to post a bond and list forwards of your own. The contracts are permissionless."}
              </p>
              {wallet.address
                ? <Button className="mt-4 w-full" onClick={() => setPicked(wallet.address)}>Go to my account</Button>
                : <Button className="mt-4 w-full" disabled={!!wallet.busy} onClick={() => void wallet.connectDemo()}>{wallet.busy ?? "Use a demo account"}</Button>}
            </Panel>
          )}
          {busy && (
            <div role="status" className="flex items-center gap-2 text-xs text-ink-300"><span className="h-2 w-2 animate-pulse rounded-full bg-lilac-500" />{busy}</div>
          )}
          {error && <ErrorNote>{error}</ErrorNote>}
          {done && <p className="text-xs text-ink-300">Done. <TxLink hash={done}>View transaction</TxLink></p>}
        </aside>
      </div>
    </div>
  );
}
