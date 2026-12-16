import { motion, useReducedMotion } from "framer-motion";
import { Link } from "react-router-dom";
import { AddressLink, Label, useConfig } from "../components/ui";
import { api, usePolled, type ChainEvent } from "../lib/api";
import { ago, tokens, usdc } from "../lib/format";
import { describe } from "../lib/events";

const paths = [
  "M40 70 H210 L260 120 H400 L450 190 H520",
  "M40 210 H520",
  "M40 350 H210 L260 300 H400 L450 230 H520",
  "M680 190 H750 L800 120 H940 L990 70 H1160",
  "M680 210 H1160",
  "M680 230 H750 L800 300 H940 L990 350 H1160",
];

function Circuit() {
  const still = useReducedMotion();
  return (
    <svg viewBox="0 0 1200 420" className="h-auto w-full" role="img" aria-label="Models on the left feed the Ampere node, which feeds agents on the right">
      {paths.map((d, i) => (
        <g key={d}>
          <motion.path d={d} fill="none" stroke="#ffb300" strokeOpacity={0.35} strokeWidth={1.5}
            initial={{ pathLength: still ? 1 : 0 }} animate={{ pathLength: 1 }}
            transition={{ duration: 1.6, delay: 0.15 + (i % 3) * 0.12 + (i > 2 ? 0.9 : 0), ease: [0.65, 0, 0.35, 1] }} />
          {!still && (
            <motion.path d={d} fill="none" stroke="#c6ff4d" strokeWidth={2.5} strokeLinecap="round"
              pathLength={1} strokeDasharray="0.035 1"
              initial={{ strokeDashoffset: 1.04, opacity: 0 }}
              animate={{ strokeDashoffset: -0.02, opacity: 1 }}
              transition={{ duration: 2.6, delay: 2.4 + i * 0.37, repeat: Infinity, repeatDelay: 0.7, ease: "linear" }} />
          )}
        </g>
      ))}
      {[70, 210, 350].map((y, i) => (
        <g key={y}>
          <rect x={8} y={y - 16} width={32} height={32} rx={3} fill="#15181d" stroke="#3a404b" />
          <circle cx={24} cy={y} r={4} fill="#ffb300" />
          <rect x={1160} y={y - 16} width={32} height={32} rx={3} fill="#15181d" stroke="#3a404b" />
          <path d={`M1170 ${y - 5} l7 5 -7 5 M1179 ${y + 6} h6`} fill="none" stroke={i === 1 ? "#c6ff4d" : "#ffb300"} strokeWidth={2} />
        </g>
      ))}
      <motion.g initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: still ? 0 : 1.3, duration: 0.6 }}>
        <rect x={520} y={130} width={160} height={160} rx={8} fill="#101216" stroke="#ffb300" />
        <path d="M563 252 591 168 h18 l28 84 h-17 l-6 -19 h-28 l-6 19z M591 217 h18 l-9 -29z" fill="#ffb300" />
        {[0, 1, 2, 3].map((n) => (
          <path key={n} d={`M${550 + n * 34} 130 v-16 M${550 + n * 34} 290 v16`} stroke="#ffb300" strokeOpacity={0.6} strokeWidth={1.5} />
        ))}
      </motion.g>
      <g fill="#8d887c" fontSize={13} letterSpacing={2.5} style={{ fontFamily: "var(--font-mono)" }}>
        <text x={8} y={408}>MODELS</text>
        <text x={1192} y={408} textAnchor="end">AGENTS</text>
      </g>
    </svg>
  );
}

function Ticker({ events }: { events: ChainEvent[] | null }) {
  const items = (events ?? []).slice(0, 14);
  if (!items.length) {
    return <div className="border-y border-line py-3 text-center text-xs text-ink-500">{events ? "No contract events in the last week yet." : "Reading the chain…"}</div>;
  }
  const row = (hidden: boolean) => (
    <div className="flex shrink-0" aria-hidden={hidden}>
      {items.map((e) => (
        <span key={e.id} className="num flex items-center gap-3 whitespace-nowrap px-6 text-[11px]">
          <span className={`h-1.5 w-1.5 rounded-full ${e.type.includes("slash") ? "bg-slash-500" : "bg-volt-500"}`} />
          <span className="uppercase tracking-wider text-ink-300">{e.type.replace(/_/g, " ")}</span>
          <span className="text-ink-500">{describe(e)}</span>
          <span className="text-ink-500">{ago(e.at)}</span>
        </span>
      ))}
    </div>
  );
  return (
    <div className="overflow-hidden border-y border-line bg-carbon-900 py-3" aria-label="Recent contract events">
      <div className="flex w-max animate-ticker hover:[animation-play-state:paused]">
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}

const appear = {
  initial: { opacity: 0, y: 24 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, margin: "-80px" },
  transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] as const },
};

function StreamFigure() {
  return (
    <div className="space-y-2">
      {[
        ["nonce 41", "0.0009840"],
        ["nonce 42", "0.0010080"],
        ["nonce 43", "0.0010320"],
        ["nonce 44", "0.0010560"],
      ].map(([n, v], i) => (
        <motion.div key={n} initial={{ opacity: 0, x: -16 }} whileInView={{ opacity: 1, x: 0 }} viewport={{ once: true }} transition={{ delay: 0.2 + i * 0.25 }}
          className="num flex items-center justify-between rounded-md border border-line bg-carbon-900 px-4 py-3 text-xs">
          <span className="text-ink-500">{n}</span>
          <span className={i === 3 ? "text-volt-500" : "text-ink-300"}>{v} USDC</span>
          <span className={i === 3 ? "text-amber-300" : "text-ink-500"}>{i === 3 ? "settles on-chain" : "off-chain"}</span>
        </motion.div>
      ))}
      <p className="pt-1 text-[11px] text-ink-500">Diagram. Only the last signed total is ever submitted.</p>
    </div>
  );
}

function ForwardFigure() {
  const steps = ["Provider lists and locks 110%", "Buyer escrows the full price", "Provider streams the tokens", "Claims prove delivery"];
  return (
    <ol className="relative space-y-6 pl-8">
      <motion.span aria-hidden className="absolute bottom-3 left-[7px] top-3 w-px origin-top bg-amber-500/50" initial={{ scaleY: 0 }} whileInView={{ scaleY: 1 }} viewport={{ once: true }} transition={{ duration: 1.4, ease: [0.65, 0, 0.35, 1] }} />
      {steps.map((s, i) => (
        <motion.li key={s} className="relative text-sm text-ink-300" initial={{ opacity: 0.2 }} whileInView={{ opacity: 1 }} viewport={{ once: true }} transition={{ delay: i * 0.35 }}>
          <span aria-hidden className="absolute -left-8 top-0.5 h-[15px] w-[15px] rounded-sm border border-amber-500 bg-carbon-950" />
          {s}
        </motion.li>
      ))}
    </ol>
  );
}

function SlashFigure() {
  return (
    <div>
      <div className="flex justify-between"><Label>Provider stake</Label><Label>on a missed delivery</Label></div>
      <div className="mt-3 flex h-16 overflow-hidden rounded-md border border-line">
        <motion.div className="bg-amber-500" initial={{ width: "100%" }} whileInView={{ width: "50%" }} viewport={{ once: true, margin: "-60px" }} transition={{ delay: 0.7, duration: 1.2, ease: [0.65, 0, 0.35, 1] }} />
        <div className="flex-1 bg-slash-500" />
      </div>
      <div className="mt-3 flex justify-between text-xs">
        <span className="text-ink-300">back to provider</span>
        <span className="text-slash-500">up to 50% to the buyer</span>
      </div>
    </div>
  );
}

function Feature({ kicker, title, body, figure, flip }: { kicker: string; title: string; body: string; figure: React.ReactNode; flip?: boolean }) {
  return (
    <motion.section {...appear} className="grid items-center gap-10 border-t border-line py-16 md:grid-cols-12 md:py-24">
      <div className={`md:col-span-6 ${flip ? "md:order-2 md:col-start-7" : ""}`}>
        <div className="num text-[11px] uppercase tracking-[0.2em] text-amber-500">{kicker}</div>
        <h2 className="mt-4 font-display text-5xl font-extrabold uppercase leading-[0.9] sm:text-6xl">{title}</h2>
        <p className="mt-5 max-w-lg text-ink-300">{body}</p>
      </div>
      <div className={`md:col-span-5 ${flip ? "md:order-1 md:col-start-1" : "md:col-start-8"}`}>{figure}</div>
    </motion.section>
  );
}

export function Landing() {
  const cfg = useConfig();
  const events = usePolled(api.events, 8000);
  const forwards = usePolled(api.forwards, 10_000);
  const f = forwards.data;
  const stats = [
    ["Forwards created", f ? String(f.length) : null],
    ["Open listings", f ? String(f.filter((x) => x.status === "Listed" && x.deliveryEpoch * 1000 > Date.now()).length) : null],
    ["Tokens proven on-chain", f ? tokens(f.reduce((s, x) => s + BigInt(x.tokensDelivered), 0n)) : null],
    ["Paid to providers", f ? `${usdc(f.reduce((s, x) => s + BigInt(x.paid), 0n))} USDC` : null],
  ] as const;

  return (
    <div>
      <div className="grid-paper">
        <div className="mx-auto max-w-[1360px] px-4 pt-14 sm:px-6 md:pt-20">
          <div className="num text-[11px] uppercase tracking-[0.24em] text-ink-500">The inference exchange · live on Stellar testnet</div>
          <h1 className="mt-5 max-w-5xl font-display font-extrabold uppercase leading-[0.84] tracking-tight text-[clamp(3.25rem,9vw,8rem)]">
            Every token has a price. <span className="text-amber-500">Now it has a market.</span>
          </h1>
          <div className="mt-8 flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
            <p className="max-w-xl text-base text-ink-300 sm:text-lg">Agents pay for inference by the token as it streams, or buy tomorrow's tokens today from providers who lose their stake if they don't deliver.</p>
            <div className="flex flex-wrap gap-3">
              <Link to="/terminal" className="inline-flex min-h-12 items-center rounded-md bg-amber-500 px-6 text-sm font-semibold text-carbon-950 transition-colors hover:bg-amber-400">Open the terminal</Link>
              <Link to="/market" className="inline-flex min-h-12 items-center rounded-md border border-line-strong px-6 text-sm font-semibold transition-colors hover:border-amber-500 hover:text-amber-300">Browse forwards</Link>
            </div>
          </div>
          <div className="pb-6 pt-8 md:pt-4"><Circuit /></div>
        </div>
      </div>

      <Ticker events={events.data} />

      <div className="mx-auto max-w-[1360px] px-4 sm:px-6">
        <dl className="grid grid-cols-2 gap-px bg-line lg:grid-cols-4">
          {stats.map(([label, value]) => (
            <div key={label} className="bg-carbon-950 px-2 py-8 sm:px-6">
              <dt><Label>{label}</Label></dt>
              <dd className="num mt-2 min-h-8 text-lg text-volt-500 sm:text-2xl [overflow-wrap:anywhere]">{value ?? <span className="inline-block h-6 w-20 animate-pulse rounded-md bg-carbon-800" />}</dd>
            </div>
          ))}
        </dl>

        <Feature kicker="01 / Stream" title="Pay per token, as it arrives"
          body="Open a channel once. Every few tokens your client signs a new running total, and the provider only releases the next chunk if the signature covers what it has already served. A whole conversation settles in one Stellar transaction."
          figure={<StreamFigure />} />
        <Feature flip kicker="02 / Forward" title="Buy tomorrow's tokens today"
          body="Providers sell million-token lots at a fixed strike with a delivery date. Your payment sits in a channel that only releases against tokens you have signed for, so the same claims that pay the provider are the proof that it delivered."
          figure={<ForwardFigure />} />
        <Feature kicker="03 / Slash-guarded" title="Miss delivery, lose the stake"
          body="Every listing is backed by 110% of its price in locked USDC. If the delivery date passes short, anyone can settle: the buyer is paid in proportion to the shortfall, up to half the stake. Buyers can also score a provider, and a bad day costs bond."
          figure={<SlashFigure />} />

        <motion.section {...appear} className="border-t border-line py-16">
          <Label>Contracts on Stellar testnet</Label>
          <ul className="mt-4 grid gap-3 sm:grid-cols-3">
            {Object.entries(cfg.contracts).map(([name, id]) => (
              <li key={name} className="flex items-center justify-between rounded-md border border-line px-4 py-3">
                <span className="font-display text-xl font-semibold uppercase tracking-wide">{name}</span>
                <AddressLink address={id} />
              </li>
            ))}
          </ul>
        </motion.section>
      </div>
    </div>
  );
}
