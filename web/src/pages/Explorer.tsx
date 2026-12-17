/** Recent events from the three contracts, each linked to its transaction. */
import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { Empty, ErrorNote, Panel, PageTitle, Skeleton, TxLink } from "../components/ui";
import { api, usePolled } from "../lib/api";
import { ago } from "../lib/format";
import { describe } from "../lib/events";
import { Verified } from "../components/Verified";

const filters = [["all", "All"], ["channel", "Channel"], ["forward", "Forward"], ["bond", "Bond"], ["enforcement", "Slashes and payouts"]] as const;
type Filter = (typeof filters)[number][0];
/** Where the contracts moved money because someone broke a promise, or paid someone for enforcing one. */
const enforcement = new Set(["stake_slashed", "forward_stake_slashed", "bond_slashed", "quality_payout", "keeper_paid"]);

export default function Explorer() {
  const events = usePolled(api.events, 6000);
  const [filter, setFilter] = useState<Filter>("all");
  const rows = (events.data ?? []).filter((e) => filter === "all" || (filter === "enforcement" ? enforcement.has(e.type) : e.contract === filter));

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6">
      <PageTitle title="Explorer">Events emitted by the Ampere contracts on testnet, newest first. Every row links to the transaction that produced it.</PageTitle>
      <Verified className="mb-6" />
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter events">
        {filters.map(([f, label]) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
            className={`min-h-11 rounded-full border px-5 text-sm font-semibold transition-colors ${filter === f ? "btn-grape border-transparent" : "border-line text-ink-300 hover:border-grape-400"}`}>
            {label}
          </button>
        ))}
      </div>
      {events.error && <div className="mb-4"><ErrorNote>{events.error}</ErrorNote></div>}
      <Panel>
        {events.data === null ? (
          <div className="space-y-2 p-4">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : rows.length === 0 ? (
          <Empty title={filter === "enforcement" ? "Nothing enforced yet" : "No events"}>
            {filter === "enforcement"
              ? "Slashes, quality payouts and keeper bounties appear here when a contract moves money to enforce a promise."
              : `Nothing from ${filter === "all" ? "these contracts" : `the ${filter} contract`} in the RPC's event window yet.`}
          </Empty>
        ) : (
          <ul className="divide-y divide-line">
            <AnimatePresence mode="popLayout">
              {rows.map((e, i) => (
                <motion.li key={`${filter}-${e.id}`} layout="position" initial={{ opacity: 0, x: -18 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.45, delay: Math.min(i, 12) * 0.045 }}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[5.5rem_13rem_minmax(0,1fr)_5.5rem_7rem] md:items-baseline">
                  <span className="hidden text-xs font-semibold capitalize text-ink-500 md:block">{e.contract}</span>
                  <span className={`text-xs font-bold first-letter:uppercase ${e.type.includes("slash") ? "text-orchid-500" : enforcement.has(e.type) ? "text-lilac-400" : "text-ink-100"}`}>{e.type.replace(/_/g, " ")}</span>
                  <span className="num order-last col-span-2 text-xs text-ink-300 md:order-none md:col-span-1">{describe(e)}</span>
                  <span className="num hidden text-right text-xs text-ink-500 md:block">{ago(e.at)}</span>
                  <span className="text-right"><TxLink hash={e.tx} /></span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </Panel>
    </div>
  );
}
