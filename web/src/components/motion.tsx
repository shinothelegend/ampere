/** Shared motion primitives: scroll reveals, masked headlines and counting numbers. */
import { animate, motion, useInView, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";

export const swift = [0.22, 1, 0.36, 1] as const;

export function Reveal({ children, delay = 0, className = "" }: { children: ReactNode; delay?: number; className?: string }) {
  return (
    <motion.div className={className} initial={{ opacity: 0, y: 36 }} whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -60px 0px" }} transition={{ duration: 0.8, delay, ease: swift }}>
      {children}
    </motion.div>
  );
}

/** A headline whose words rise out of a mask, one after another. Screen readers get the plain text. */
export function RiseText({ text, delay = 0, by = "word" }: { text: string; delay?: number; by?: "word" | "letter" }) {
  const parts = by === "letter" ? [...text] : text.split(" ");
  return (
    <>
      <span className="sr-only">{text}</span>
      <motion.span aria-hidden initial="down" whileInView="up" viewport={{ once: true }}
        transition={{ delayChildren: delay, staggerChildren: by === "letter" ? 0.045 : 0.07 }}>
        {parts.map((part, i) => (
          <span key={i}>
            <span className="inline-block overflow-hidden pb-[0.06em] align-bottom">
              <motion.span className="inline-block" variants={{ down: { y: "110%" }, up: { y: 0 } }} transition={{ duration: 0.75, ease: swift }}>
                {part}
              </motion.span>
            </span>
            {by === "word" && i < parts.length - 1 ? " " : ""}
          </span>
        ))}
      </motion.span>
    </>
  );
}

/** Counts up to the number at the start of `value` the first time it is on screen. */
export function CountUp({ value }: { value: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const seen = useInView(ref, { once: true });
  const still = useReducedMotion();
  const match = /^([\d,]+(?:\.\d+)?)(.*)$/.exec(value);
  const digits = match?.[1] ?? null;
  const [shown, setShown] = useState(still || !digits ? (digits ?? "") : "0");
  useEffect(() => {
    if (!digits) return;
    if (still) return setShown(digits);
    if (!seen) return;
    const decimals = digits.split(".")[1]?.length ?? 0;
    const run = animate(0, Number(digits.replace(/,/g, "")), {
      duration: 1.6,
      ease: swift,
      onUpdate: (v) => setShown(v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })),
      onComplete: () => setShown(digits),
    });
    return () => run.stop();
  }, [digits, seen, still]);
  if (!match) return <>{value}</>;
  return <span ref={ref}>{shown}{match[2]}</span>;
}
