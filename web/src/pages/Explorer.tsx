/** Recent events from the three contracts, each linked to its transaction. */
import { AnimatePresence, motion } from "framer-motion";
import { useState } from "react";
import { Empty, ErrorNote, Panel, PageTitle, Skeleton, TxLink } from "../components/ui";
import { api, usePolled } from "../lib/api";
import { ago } from "../lib/format";
import { describe } from "../lib/events";

const filters = ["all", "channel", "forward", "bond"] as const;

export default function Explorer() {
  const events = usePolled(api.events, 6000);
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const rows = (events.data ?? []).filter((e) => filter === "all" || e.contract === filter);

  return (
    <div className="mx-auto max-w-[1360px] px-4 py-8 sm:px-6">
      <PageTitle title="Explorer">Events emitted by the Ampere contracts on testnet, newest first. Every row links to the transaction that produced it.</PageTitle>
      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter by contract">
        {filters.map((f) => (
          <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)}
            className={`min-h-11 rounded-md border px-4 text-sm capitalize transition-colors ${filter === f ? "border-amber-500 text-amber-300" : "border-line text-ink-500 hover:text-ink-300"}`}>
            {f}
          </button>
        ))}
      </div>
      {events.error && <div className="mb-4"><ErrorNote>{events.error}</ErrorNote></div>}
      <Panel>
        {events.data === null ? (
          <div className="space-y-2 p-4">{[0, 1, 2, 3, 4, 5].map((i) => <Skeleton key={i} className="h-10" />)}</div>
        ) : rows.length === 0 ? (
          <Empty title="No events">Nothing from {filter === "all" ? "these contracts" : `the ${filter} contract`} in the RPC's event window yet.</Empty>
        ) : (
          <ul className="divide-y divide-line">
            <AnimatePresence initial={false}>
              {rows.map((e) => (
                <motion.li key={e.id} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }}
                  className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 gap-y-1 px-4 py-3 md:grid-cols-[5rem_13rem_minmax(0,1fr)_6rem_6rem] md:items-baseline">
                  <span className="num hidden text-[10px] uppercase tracking-wider text-ink-500 md:block">{e.contract}</span>
                  <span className={`num text-[11px] uppercase tracking-wider ${e.type.includes("slash") ? "text-slash-500" : "text-ink-100"}`}>{e.type.replace(/_/g, " ")}</span>
                  <span className="num order-last col-span-2 text-xs text-ink-300 md:order-none md:col-span-1">{describe(e)}</span>
                  <span className="num hidden text-right text-[11px] text-ink-500 md:block">{ago(e.at)}</span>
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
