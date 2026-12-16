/** Shared instrument-panel primitives. */
import { createContext, useContext, type ButtonHTMLAttributes, type ReactNode } from "react";
import type { Config } from "../lib/api";
import { short } from "../lib/format";

export const ConfigCtx = createContext<Config | null>(null);
export function useConfig(): Config {
  const c = useContext(ConfigCtx);
  if (!c) throw new Error("useConfig outside ConfigCtx");
  return c;
}

const variants = {
  primary: "bg-amber-500 text-carbon-950 hover:bg-amber-400 disabled:bg-carbon-700 disabled:text-ink-500",
  ghost: "border border-line-strong text-ink-100 hover:border-amber-500 hover:text-amber-300 disabled:border-line disabled:text-ink-700",
  danger: "border border-slash-500/50 text-slash-500 hover:bg-slash-900 disabled:border-line disabled:text-ink-700",
};

export function Button({ variant = "primary", className = "", ...p }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return (
    <button
      type="button"
      {...p}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-4 text-sm font-semibold transition-colors disabled:cursor-not-allowed ${variants[variant]} ${className}`}
    />
  );
}

export function Panel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <section className={`min-w-0 rounded-lg border border-line bg-carbon-900 ${className}`}>{children}</section>;
}

export function Label({ children }: { children: ReactNode }) {
  return <div className="num text-[10px] uppercase tracking-[0.14em] text-ink-500">{children}</div>;
}

export function Stat({ label, value, unit, live }: { label: string; value: ReactNode; unit?: string; live?: boolean }) {
  return (
    <div className="min-w-0">
      <Label>{label}</Label>
      <div className={`num mt-1.5 truncate text-lg ${live ? "text-volt-500" : "text-ink-100"}`}>
        {value}
        {unit && <span className="ml-1.5 text-[11px] text-ink-500">{unit}</span>}
      </div>
    </div>
  );
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  const cfg = useConfig();
  return (
    <a href={`${cfg.explorer}/tx/${hash}`} target="_blank" rel="noreferrer" className="num text-xs text-amber-300 underline decoration-amber-500/40 underline-offset-4 hover:decoration-amber-300">
      {children ?? short(hash)}
    </a>
  );
}

export function AddressLink({ address }: { address: string }) {
  const cfg = useConfig();
  const kind = address.startsWith("C") ? "contract" : "account";
  return (
    <a href={`${cfg.explorer}/${kind}/${address}`} target="_blank" rel="noreferrer" title={address} className="num text-xs text-ink-300 underline decoration-line-strong underline-offset-4 hover:text-amber-300">
      {short(address)}
    </a>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`animate-pulse rounded-md bg-carbon-800 ${className}`} />;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <div className="font-display text-2xl font-semibold uppercase tracking-wide text-ink-300">{title}</div>
      {children && <div className="mx-auto mt-2 max-w-md text-sm text-ink-500">{children}</div>}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="rounded-md border border-slash-500/40 bg-slash-900 px-3 py-2 text-sm text-ink-100 [overflow-wrap:anywhere]">
      {children}
    </div>
  );
}

const statusStyle: Record<string, string> = {
  Listed: "border-amber-500/50 text-amber-300",
  Sold: "border-volt-500/50 text-volt-500",
  Delivered: "border-volt-500/50 text-volt-500",
  Settled: "border-ok-500/50 text-ok-500",
  Slashed: "border-slash-500/50 text-slash-500",
};

export function StatusBadge({ status }: { status: string }) {
  return (
    <span className={`num inline-block whitespace-nowrap rounded-sm border px-1.5 py-0.5 text-[10px] uppercase tracking-wider ${statusStyle[status] ?? "border-line-strong text-ink-500"}`}>
      {status}
    </span>
  );
}

export function PageTitle({ title, children }: { title: string; children: ReactNode }) {
  return (
    <header className="mb-6">
      <h1 className="font-display text-5xl font-extrabold uppercase leading-none tracking-tight sm:text-6xl">{title}</h1>
      <p className="mt-3 max-w-2xl text-sm text-ink-300">{children}</p>
    </header>
  );
}
