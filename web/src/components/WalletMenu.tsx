import { AnimatePresence, motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { usdc as fmt } from "../lib/format";
import { useWallet } from "../lib/wallet";
import { AddressLink, Button, ErrorNote, Label } from "./ui";

export function WalletMenu() {
  const w = useWallet();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div ref={ref} className="relative">
      <Button variant={w.address ? "ghost" : "primary"} aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((v) => !v)}>
        {w.address ? (
          <span className="num flex items-center gap-2 text-xs">
            <span aria-hidden className="h-6 w-6 rounded-full bg-gradient-to-br from-lilac-400 via-grape-400 to-grape-700" />
            {w.usdc === null ? "…" : fmt(w.usdc / 100_000n * 100_000n)} USDC
          </span>
        ) : "Connect"}
      </Button>
      <AnimatePresence>
        {open && (
          <motion.div role="dialog" aria-label="Wallet" initial={{ opacity: 0, y: -4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }} transition={{ duration: 0.16 }}
            className="absolute right-0 z-50 mt-2 w-[min(20rem,calc(100vw-2rem))] surface rounded-lg p-4 backdrop-blur-xl">
            {w.address ? (
              <div className="space-y-4">
                <div>
                  <Label>{w.kind === "demo" ? "Demo account, key stays in this browser" : "Freighter on testnet"}</Label>
                  <div className="mt-1.5"><AddressLink address={w.address} /></div>
                </div>
                <div>
                  <Label>Balance</Label>
                  <div className="num mt-1.5 text-2xl text-lilac-500">{w.usdc === null ? "…" : fmt(w.usdc)}<span className="ml-2 text-xs text-ink-500">Demo USDC</span></div>
                </div>
                <div className="flex gap-2">
                  <Button className="flex-1" disabled={!!w.busy} onClick={() => void w.topUp()}>Get 100 USDC</Button>
                  <Button variant="ghost" onClick={() => { w.disconnect(); setOpen(false); }}>Disconnect</Button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-ink-300">Everything here runs on Stellar testnet. A demo account is created, funded and given 100 demo USDC in about 20 seconds.</p>
                <Button className="w-full" disabled={!!w.busy} onClick={() => void w.connectDemo()}>Use a demo account</Button>
                <Button className="w-full" variant="ghost" disabled={!!w.busy} onClick={() => void w.connectFreighter()}>Connect Freighter</Button>
              </div>
            )}
            {w.busy && (
              <div role="status" className="mt-3 flex items-center gap-2 text-xs text-ink-300">
                <span className="h-2 w-2 animate-pulse rounded-full bg-lilac-500" />{w.busy}
              </div>
            )}
            {w.error && <div className="mt-3"><ErrorNote>{w.error}</ErrorNote></div>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
