/** Ledger close time in unix seconds, synced once and ticked locally. Countdowns use this, not the device clock. */
import { useEffect, useState } from "react";
import { api } from "./api";

let offset: number | null = null;

export function useLedgerNow(): number | null {
  const [now, setNow] = useState<number | null>(offset === null ? null : Math.floor(Date.now() / 1000) + offset);
  useEffect(() => {
    let live = true;
    const tick = () => {
      if (live && offset !== null) setNow(Math.floor(Date.now() / 1000) + offset);
    };
    const sync = () =>
      api.clock().then(({ ledgerSecs }) => {
        offset = ledgerSecs - Math.floor(Date.now() / 1000);
        tick();
      }, () => undefined);
    void sync();
    const t = setInterval(tick, 1000);
    const s = setInterval(() => void sync(), 30_000);
    return () => {
      live = false;
      clearInterval(t);
      clearInterval(s);
    };
  }, []);
  return now;
}
