/**
 * Route transition, staged like a player walkout: the screen drops to dark, two spotlights sweep in,
 * the destination's badge slams down with a flash and a shockwave, then everything clears onto the new page.
 */
import { motion } from "framer-motion";
import { useEffect, useState } from "react";
import type { Location } from "react-router-dom";
import { swift } from "./motion";

type Phase = "idle" | "cover" | "reveal";

/** The new page is swapped in under the cover at this point. */
const COVER_MS = 760;
const REVEAL_MS = 600;
const LAND = 0.46; // seconds until the badge lands

const badges: Record<string, { art: string; title: string }> = {
  "/": { art: "logo", title: "ampere" },
  "/terminal": { art: "bolt", title: "terminal" },
  "/market": { art: "coins", title: "market" },
  "/provider": { art: "shield", title: "provider" },
  "/explorer": { art: "blocks", title: "explorer" },
};
// Decode every badge up front, so the first walkout never shows an empty card.
for (const b of Object.values(badges)) for (const src of [`/art/${b.art}.webp`, `/art/title-${b.title}.webp`]) new Image().src = src;

/** Holds the old location on screen until the cover is complete. */
export function useWipe(loc: Location, still: boolean): { shown: Location; phase: Phase } {
  const [shown, setShown] = useState(loc);
  const [phase, setPhase] = useState<Phase>("idle");
  useEffect(() => {
    if (loc.pathname === shown.pathname || still) {
      setShown(loc);
      setPhase((p) => (p === "cover" ? "reveal" : p));
      return;
    }
    setPhase("cover");
    const t = setTimeout(() => {
      setShown(loc);
      setPhase("reveal");
    }, COVER_MS);
    return () => clearTimeout(t);
    // `shown` is deliberately not a dependency: swapping it must not restart the wipe.
  }, [loc, still]);
  useEffect(() => {
    if (phase !== "reveal") return;
    const t = setTimeout(() => setPhase("idle"), REVEAL_MS);
    return () => clearTimeout(t);
  }, [phase]);
  // Query-string changes on the same page apply at once.
  return { shown: loc.pathname === shown.pathname ? loc : shown, phase };
}

const shield = "polygon(50% 0, 100% 9%, 100% 72%, 50% 100%, 0 72%, 0 9%)";
const sparks = Array.from({ length: 16 }, (_, i) => {
  const a = (i / 16) * Math.PI * 2 + (i % 2) * 0.2;
  const r = 170 + (i % 3) * 60;
  return { x: Math.cos(a) * r, y: Math.sin(a) * r, s: 4 + (i % 3) * 2 };
});

function Badge({ art, title }: { art: string; title: string }) {
  return (
    <div className="relative h-[330px] w-[250px] sm:h-[400px] sm:w-[304px]">
      <div className="absolute inset-0" style={{ clipPath: shield, background: "linear-gradient(160deg, #f9f5ff, #c084fc 28%, #6d21c9 62%, #3b0764 80%, #e6c9ff)" }} />
      <div className="absolute inset-[6px] overflow-hidden" style={{ clipPath: shield, background: "radial-gradient(85% 60% at 50% 30%, #6d21c9, #2c0d56 55%, #0e0220)" }}>
        <div className="absolute inset-x-[10%] top-[6%] h-[52%] rounded-full bg-[radial-gradient(closest-side,rgb(220_184_255/0.5),transparent)]" />
        <img src={`/art/${art}.webp`} alt="" className="absolute left-1/2 top-[7%] w-[60%] -translate-x-1/2" />
        <img src={`/art/title-${title}.webp`} alt="" className="absolute left-1/2 top-[57%] w-[92%] -translate-x-1/2" />
        <motion.div className="absolute inset-y-0 left-0 w-1/3 -skew-x-12 bg-gradient-to-r from-transparent via-white/50 to-transparent"
          initial={{ x: "-160%" }} animate={{ x: "420%" }} transition={{ delay: LAND + 0.05, duration: 0.55, ease: "easeInOut" }} />
      </div>
    </div>
  );
}

export function PageWipe({ phase, to }: { phase: Phase; to: string }) {
  if (phase === "idle") return null;
  const badge = badges[to] ?? badges["/"];
  const leaving = phase === "reveal";
  return (
    <motion.div aria-hidden className="pointer-events-none fixed inset-0 z-50 overflow-hidden"
      style={{ background: "radial-gradient(70% 55% at 50% 52%, #3f1776, #190535 55%, #0e0220)" }}
      initial={{ opacity: 0 }} animate={{ opacity: leaving ? 0 : 1 }}
      transition={leaving ? { delay: 0.12, duration: 0.45, ease: [0.4, 0, 0.2, 1] } : { duration: 0.18 }}>
      {[-1, 1].map((side) => (
        <motion.div key={side} className="absolute -bottom-[12%] h-[135%] w-[28vw] min-w-40 origin-bottom blur-2xl"
          style={{ [side < 0 ? "left" : "right"]: "8%", background: "linear-gradient(to top, rgb(240 223 255 / 0.6), rgb(168 85 247 / 0.16) 55%, transparent)" }}
          initial={{ rotate: side * 42, opacity: 0 }} animate={{ rotate: side * 10, opacity: [0, 1, 0.75] }} transition={{ duration: 0.7, ease: swift }} />
      ))}
      <motion.div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,#ffffff,#e6c9ff_28%,rgb(168_85_247/0)_72%)]"
        initial={{ opacity: 0 }} animate={{ opacity: [0, 0, 0.95, 0] }} transition={{ duration: LAND + 0.4, times: [0, LAND / (LAND + 0.4) - 0.02, LAND / (LAND + 0.4) + 0.04, 1] }} />
      <div className="absolute inset-0 flex items-center justify-center">
        <motion.div className="absolute h-48 w-48 rounded-full border-2 border-lilac-400"
          initial={{ scale: 0.3, opacity: 0 }} animate={{ scale: [0.3, 0.3, 4.5], opacity: [0, 0.9, 0] }} transition={{ duration: LAND + 0.55, times: [0, LAND / (LAND + 0.55), 1], ease: "easeOut" }} />
        {sparks.map((s, i) => (
          <motion.span key={i} className="absolute rounded-full bg-lilac-400" style={{ width: s.s, height: s.s }}
            initial={{ x: 0, y: 0, opacity: 0 }} animate={{ x: s.x, y: s.y, opacity: [0, 1, 0] }} transition={{ delay: LAND, duration: 0.6, ease: "easeOut" }} />
        ))}
        <motion.div initial={{ scale: 2.8, opacity: 0, filter: "blur(16px)", y: 0 }}
          animate={leaving ? { scale: 1.3, opacity: 0, filter: "blur(10px)", y: -24 } : { scale: 1, opacity: 1, filter: "blur(0px)", y: 0 }}
          transition={leaving ? { duration: 0.42, ease: [0.4, 0, 1, 1] } : { delay: 0.14, duration: LAND - 0.14, ease: [0.5, 0, 0.75, 0] }}>
          <motion.div animate={leaving ? {} : { scale: [1, 1.07, 1] }} transition={{ delay: LAND, duration: 0.3, ease: "easeOut" }}>
            <Badge art={badge.art} title={badge.title} />
          </motion.div>
        </motion.div>
      </div>
    </motion.div>
  );
}
