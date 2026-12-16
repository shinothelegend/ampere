/** Shared UI primitives. */
import { motion } from "framer-motion";
import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode } from "react";
import { swift } from "./motion";
import type { Config } from "../lib/api";
import { short } from "../lib/format";

export const ConfigCtx = createContext<Config | null>(null);
export function useConfig(): Config {
  const c = useContext(ConfigCtx);
  if (!c) throw new Error("useConfig outside ConfigCtx");
  return c;
}

const variants = {
  primary: "btn-grape hover:brightness-115 disabled:bg-none disabled:bg-night-700 disabled:text-ink-500 disabled:shadow-none disabled:hover:brightness-100",
  ghost: "border border-line-strong bg-night-900/60 text-ink-100 hover:border-grape-400 hover:bg-night-700/60 disabled:border-line disabled:text-ink-700",
  danger: "border border-orchid-500/50 text-orchid-500 hover:bg-orchid-900 disabled:border-line disabled:text-ink-700",
};

export function Button({ variant = "primary", className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition-[color,background-color,border-color,filter,transform] duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:active:scale-100 ${variants[variant]} ${className}`}
    />
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <motion.section initial={{ opacity: 0, y: 28 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }} transition={{ duration: 0.7, ease: swift }}
      className={`surface min-w-0 rounded-lg ${className}`}>
      {children}
    </motion.section>
  );
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="text-xs font-semibold text-ink-500 first-letter:uppercase">{children}</div>;
}

export function Stat({ label, value, unit, live }: { label: string; value: ReactNode; unit?: string; live?: boolean }) {
  return (
    <div className="min-w-0">
      <Label>{label}</Label>
      <div className={`num mt-1.5 truncate text-lg ${live ? "text-lilac-500" : "text-ink-100"}`}>
        {value}
        {unit && <span className="ml-1.5 text-xs text-ink-500">{unit}</span>}
      </div>
    </div>
  );
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  const cfg = useConfig();
  return (
    <a href={`${cfg.explorer}/tx/${hash}`} target="_blank" rel="noreferrer" className="num text-xs text-grape-300 underline decoration-grape-500/40 underline-offset-4 hover:decoration-grape-300">
      {children ?? short(hash).toUpperCase()}
    </a>
  );
}

export function AddressLink({ address }: { address: string }) {
  const cfg = useConfig();
  const kind = address.startsWith("C") ? "contract" : "account";
  return (
    <a href={`${cfg.explorer}/${kind}/${address}`} target="_blank" rel="noreferrer" title={address} className="num text-xs text-ink-300 underline decoration-line-strong underline-offset-4 hover:text-grape-300">
      {short(address)}
    </a>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-night-800 ${className}`} />;
}

export function Empty({ title, art = "blocks", children }: { title: string; art?: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-10 text-center">
      <img src={`/art/${art}.webp`} alt="" width={160} height={160} loading="lazy" className="mx-auto h-40 w-40 animate-float" />
      <div className="mt-2 font-display text-2xl font-bold text-ink-100">{title}</div>
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-ink-500">{children}</div>}
    </div>
  );
}

/** A highlighted word or phrase: cursive, a lighter purple, with a hand-drawn underline. */
export function Script({ children }: { children: ReactNode }) {
  return (
    <span className="relative inline-block font-script text-[1.12em] font-bold leading-[0.95]">
      <span className="text-grape px-[0.06em]">{children}</span>
      <svg aria-hidden viewBox="0 0 200 12" preserveAspectRatio="none" className="absolute -bottom-[0.1em] left-0 h-[0.18em] w-full overflow-visible text-grape-400">
        <motion.path d="M3 9 C 55 2, 135 2, 197 6" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth={3} vectorEffect="non-scaling-stroke"
          initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={{ once: true }} transition={{ delay: 0.5, duration: 0.9, ease: swift }} />
      </svg>
    </span>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-md border border-orchid-500/40 bg-orchid-900 px-3 py-2 text-sm text-ink-100 first-letter:uppercase [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}

const statusStyle: Record<string, string> = {
  Listed: "border-grape-500/50 text-grape-300",
  Sold: "border-lilac-500/50 text-lilac-500",
  Delivered: "border-lilac-500/50 text-lilac-500",
  Settled: "border-lilac-500/50 text-lilac-500",
  Slashed: "border-orchid-500/50 text-orchid-500",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-full border bg-night-900/60 px-3 py-0.5 text-xs font-semibold ${statusStyle[status] ?? "border-line-strong text-ink-500"}`}>
      {status}
    </span>
  );
}

export function PageTitle({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="mb-8">
      <h1>
        <span className="sr-only">{title}</span>
        <motion.img src={`/art/title-${title.toLowerCase()}.webp`} alt="" aria-hidden
          className="-ml-2 h-24 w-auto max-w-full object-contain object-left sm:h-36"
          initial={{ opacity: 0, y: 28, rotate: -3 }} animate={{ opacity: 1, y: 0, rotate: 0 }} transition={{ delay: 0.1, duration: 0.9, ease: swift }} />
      </h1>
      <motion.p className="mt-3 max-w-2xl text-base text-ink-300" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.45, duration: 0.7, ease: swift }}>{children}</motion.p>
    </header>
  );
}
