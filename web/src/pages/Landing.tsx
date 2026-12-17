import { motion, useReducedMotion, useScroll, useTransform, type MotionValue } from "framer-motion";
import { useRef, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Script, useConfig } from "../components/ui";
import { CountUp, Reveal, swift } from "../components/motion";
import { TokenField, WORD_RATIO, bolt, dust, hourglass, shield, word, type Shape } from "../components/TokenField";
import { api, usePolled } from "../lib/api";
import { describe } from "../lib/events";
import { ago, tokens, usdc } from "../lib/format";
import { Verified } from "../components/Verified";

// Each shape fills the element with the matching data-shape, so the layout below places it.
const storyShapes: Shape[] = [word("AMPERE", "hero-word"), bolt("right", "art-stream"), hourglass("left", "art-forward"), shield("right", "art-slash")];
const finaleShapes: Shape[] = [dust, word("AMPERE", "finale-word")];

/** Room for the particle wordmark: as wide as the column, as tall as the word's ink. */
const Wordmark = ({ name }: { name: string }) => <div aria-hidden data-shape={name} className="w-full" style={{ aspectRatio: WORD_RATIO }} />;
const frame = "mx-auto w-full max-w-[1600px] px-4 sm:px-6 lg:px-10";

const chapters = [
  {
    key: "stream", title: <>Pay per token, <Script>as it arrives</Script></>, side: "left",
    body: "Open a channel once. Every few tokens your client signs a new running total, and the provider only releases the next chunk if that signature covers what it has already served. A whole conversation settles in one Stellar transaction.",
    to: "/terminal", cta: "Stream some tokens",
  },
  {
    key: "forward", title: <>Buy tomorrow's tokens <Script>today</Script></>, side: "right",
    body: "Providers sell million-token lots at a fixed price with a delivery date. Your payment sits in a channel that only releases against tokens you have signed for, so the claims that pay the provider are also the proof that it delivered.",
    to: "/market", cta: "Browse forwards",
  },
  {
    key: "slash", title: <>Miss delivery, <Script>lose the stake</Script></>, side: "left",
    body: "Every listing is backed by 110% of its price in locked USDC. If the delivery date passes short, anyone can settle: the buyer is paid in proportion to the shortfall, up to half the stake.",
    to: "/provider", cta: "See what providers risk",
  },
];

const primary = "btn-grape group inline-flex min-h-12 items-center gap-3 rounded-full px-7 text-sm font-semibold transition-[filter,transform] hover:brightness-115 active:scale-[0.97]";
const ghost = "inline-flex min-h-12 items-center rounded-full border border-line-strong bg-night-900/60 px-7 text-sm font-semibold transition-[background-color,border-color,transform] hover:border-grape-400 hover:bg-night-700/60 active:scale-[0.97]";
const Arrow = () => <span aria-hidden className="transition-transform duration-300 group-hover:translate-x-1.5">→</span>;
const headline = "font-display text-[clamp(2.6rem,5.2vw,5.8rem)] font-extrabold leading-[1]";

/** One layer of copy in the pinned story. It is fully present at `at` and gone half a step either side. */
function Scene({ progress, at, className, children }: { progress: MotionValue<number>; at: number; className: string; children: ReactNode }) {
  const off = useTransform(progress, (p) => p - at);
  const opacity = useTransform(off, [-0.5, -0.2, 0.2, 0.5], [0, 1, 1, 0]);
  const y = useTransform(off, [-0.5, -0.2, 0.2, 0.5], [90, 0, 0, -90]);
  const visibility = useTransform(off, (d) => (Math.abs(d) < 0.5 ? "visible" : "hidden"));
  return (
    <motion.div style={{ opacity, y, visibility }} className={`pointer-events-none absolute inset-0 flex ${className}`}>
      {children}
    </motion.div>
  );
}

/** The newest contract event, linked to the public explorer: proof that this runs on testnet. */
function LiveProof() {
  const cfg = useConfig();
  const latest = usePolled(api.events, 15_000).data?.[0];
  return (
    <a href={latest ? `${cfg.explorer}/tx/${latest.tx}` : `${cfg.explorer}/contract/${cfg.contracts.channel}`} target="_blank" rel="noreferrer"
      className="pointer-events-auto group inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-line bg-night-900/55 px-4 py-2.5 text-xs backdrop-blur-sm transition-[border-color] hover:border-grape-400 sm:rounded-full">
      <span aria-hidden className="relative flex size-2"><span className="absolute inset-0 animate-ping rounded-full bg-grape-300/70" /><span className="relative size-2 rounded-full bg-grape-300" /></span>
      <span className="font-semibold text-ink-100">Live on Stellar testnet</span>
      {latest ? (
        <>
          <span className="num text-ink-300">{describe(latest)}</span>
          <span className="num text-ink-500">{ago(latest.at)}</span>
        </>
      ) : <span className="text-ink-500">Reading the latest contract event</span>}
      <span className="font-semibold text-grape-300 underline decoration-grape-500/40 underline-offset-4 group-hover:decoration-grape-300">Verify on stellar.expert</span>
    </a>
  );
}

function HeroCopy() {
  return (
    <div className="mt-5 md:mt-7">
      <p className="font-display text-[clamp(2.1rem,4.4vw,5rem)] font-extrabold leading-[1.04]">
        Every token has a price.{" "}<span className="sm:block">Now it has <Script>a market</Script></span>
      </p>
      <div className="mt-7 flex flex-col items-start gap-4 md:mt-9">
        <div className="pointer-events-auto flex flex-wrap gap-3">
          <Link to="/terminal" className={`${primary} lg:min-h-14 lg:px-8 lg:text-base`}>Open the terminal <Arrow /></Link>
          <Link to="/market" className={`${ghost} lg:min-h-14 lg:px-8 lg:text-base`}>Browse forwards</Link>
        </div>
        <LiveProof />
      </div>
    </div>
  );
}

function Story() {
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end end"] });
  const progress = useTransform(scrollYProgress, (v) => v * (storyShapes.length - 1));
  const hint = useTransform(progress, [0, 0.12], [1, 0]);

  return (
    <div ref={ref} className="relative h-[520svh]">
      <div className="sticky top-0 h-svh overflow-hidden">
        <div className="absolute inset-0">
          <TokenField intro shapes={storyShapes} progress={() => progress.get()} />
        </div>

        <Scene progress={progress} at={0} className="items-center">
          <div className={`${frame} pb-[calc(2svh+6rem)] pt-20 md:pb-8 md:pt-24`}>
            <Wordmark name="hero-word" />
            <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 1.5, duration: 0.9, ease: swift }}>
              <HeroCopy />
            </motion.div>
            <motion.p aria-hidden style={{ opacity: hint }} className="mt-8 hidden text-xs font-semibold text-ink-500 md:block">
              <span className="inline-block animate-nudge">Scroll to break it down</span>
            </motion.p>
          </div>
        </Scene>

        {chapters.map((c, i) => (
          <Scene key={c.key} progress={progress} at={i + 1} className="items-stretch">
            <div className={`${frame} grid grid-rows-[minmax(0,1fr)_auto] gap-6 pb-[calc(2svh+6.5rem)] pt-36 md:pb-12 md:pt-24 lg:grid-cols-2 lg:grid-rows-1 lg:items-center lg:gap-16 lg:pt-28`}>
              <div aria-hidden data-shape={`art-${c.key}`} className={`h-full min-h-0 w-full lg:h-[min(76svh,46rem)] ${c.side === "left" ? "lg:order-2" : ""}`} />
              <div className={`pointer-events-auto max-w-xl lg:max-w-[44rem] ${c.side === "right" ? "lg:justify-self-end" : ""}`}>
                <h2 className={headline}>{c.title}</h2>
                <p className="mt-4 text-sm text-ink-300 sm:text-base lg:mt-7 lg:text-xl lg:leading-relaxed">{c.body}</p>
                <Link to={c.to} className={`${primary} mt-6 lg:mt-10 lg:min-h-14 lg:px-8 lg:text-base`}>{c.cta} <Arrow /></Link>
              </div>
            </div>
          </Scene>
        ))}
      </div>
    </div>
  );
}

/** What the page shows when the visitor asks for reduced motion: the same content, standing still. */
function StillStory() {
  return (
    <div className="mx-auto max-w-[1360px] px-4 sm:px-6">
      <div className="py-16">
        <div aria-hidden className="text-grape text-center font-display text-[21vw] font-extrabold leading-none xl:text-[17rem]">AMPERE</div>
        <div className="mt-8"><HeroCopy /></div>
      </div>
      {chapters.map((c) => (
        <section key={c.key} className="border-t border-line py-14">
          <h2 className={headline}>{c.title}</h2>
          <p className="mt-4 max-w-xl text-ink-300">{c.body}</p>
          <Link to={c.to} className={`${primary} mt-6`}>{c.cta} <Arrow /></Link>
        </section>
      ))}
    </div>
  );
}

const sides = [
  { art: "bolt", title: "You run agents", body: "Give them a channel and a budget. They pay for each answer as it streams and stop paying the moment it stops.", to: "/terminal", cta: "Open the terminal" },
  { art: "coins", title: "You run models", body: "Sell capacity before you serve it. Post a bond, list a forward and get paid as your tokens are delivered.", to: "/provider", cta: "Become a provider" },
  { art: "blocks", title: "You want proof", body: "Every channel, sale, claim and slash is a contract event on Stellar. Read them as they land.", to: "/explorer", cta: "See the activity" },
];

function Sides() {
  return (
    <section className="py-16 md:py-28">
      <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between md:gap-12">
        <h2 className={headline}>Pick your <Script>side</Script></h2>
        <p className="max-w-md text-ink-300 md:pb-2 md:text-lg">The same three contracts on Stellar testnet. Start from the part of the app built for what you do.</p>
      </div>
      <div className="mt-10 grid gap-5 md:mt-14 md:grid-cols-3">
        {sides.map((s, i) => (
          <Reveal key={s.art} delay={i * 0.12} className="h-full">
            <Link to={s.to} className="surface group flex h-full flex-col rounded-lg p-6 transition-[border-color,transform] duration-500 hover:-translate-y-1 hover:border-grape-400">
              <div className="rounded-md bg-[radial-gradient(closest-side,rgb(168_85_247/0.35),transparent)]">
                <img src={`/art/${s.art}.webp`} alt="" width={240} height={240} loading="lazy" style={{ animationDelay: `${i * -2}s` }} className="mx-auto h-52 w-52 animate-float" />
              </div>
              <h3 className="mt-4 font-display text-3xl font-bold">{s.title}</h3>
              <p className="mt-2 flex-1 text-sm text-ink-300">{s.body}</p>
              <span className="mt-5 inline-flex min-h-11 items-center gap-2 text-sm font-bold text-grape-300">{s.cta} <Arrow /></span>
            </Link>
          </Reveal>
        ))}
      </div>
    </section>
  );
}

function SoFar() {
  const f = usePolled(api.forwards, 10_000).data;
  const stats = [
    ["Forwards created", f ? String(f.length) : null],
    ["Open listings", f ? String(f.filter((x) => x.status === "Listed" && x.deliveryEpoch * 1000 > Date.now()).length) : null],
    ["Tokens proven on-chain", f ? tokens(f.reduce((s, x) => s + BigInt(x.tokensDelivered), 0n)) : null],
    ["Paid to providers", f ? `${usdc(f.reduce((s, x) => s + BigInt(x.paid), 0n))} USDC` : null],
  ] as const;
  return (
    <section className="surface mb-16 grid items-center gap-6 rounded-[32px] p-6 md:mb-28 md:p-10 lg:grid-cols-[minmax(0,0.75fr)_minmax(0,1fr)]">
      <Reveal>
        <img src="/art/hourglass.webp" alt="A purple glass hourglass" width={340} height={340} loading="lazy" className="mx-auto h-56 w-56 animate-float md:h-80 md:w-80" />
      </Reveal>
      <div>
        <h2 className={headline}>Live on testnet <Script>right now</Script></h2>
        <dl className="mt-8 grid gap-4 sm:grid-cols-2">
          {stats.map(([label, value], i) => (
            <Reveal key={label} delay={i * 0.08}>
              <div className="h-full rounded-md border border-line bg-gradient-to-br from-night-700/70 to-night-900/70 p-5">
                <dt className="text-xs font-semibold text-ink-500">{label}</dt>
                <dd className="num mt-2 min-h-9 font-display text-3xl !font-bold text-ink-100 [overflow-wrap:anywhere]">{value ? <CountUp value={value} /> : <span className="inline-block h-7 w-20 animate-pulse rounded-md bg-night-800" />}</dd>
              </div>
            </Reveal>
          ))}
        </dl>
      </div>
    </section>
  );
}

/** The tokens come back together at the bottom of the page. */
function Finale() {
  const ref = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start end", "end end"] });
  const progress = useTransform(scrollYProgress, [0.1, 0.7], [0, 1]);
  return (
    <div ref={ref} className="relative flex h-svh min-h-[600px] items-center">
      {!still && <div className="absolute inset-0"><TokenField shapes={finaleShapes} progress={() => progress.get()} /></div>}
      <div className={`${frame} relative pb-24 pt-24 md:pb-10`}>
        {still ? <div aria-hidden className="text-grape font-display text-[17.5vw] font-extrabold leading-none min-[1600px]:text-[17rem]">AMPERE</div> : <Wordmark name="finale-word" />}
        <div className="mt-6 flex flex-col gap-6 md:mt-8 xl:flex-row xl:items-end xl:justify-between">
          <Reveal><p className="max-w-3xl font-display text-[clamp(2rem,4.2vw,4.5rem)] font-extrabold leading-[1.02]">Put a price on your <Script>next token</Script></p></Reveal>
          <Reveal delay={0.12} className="flex flex-wrap gap-3">
            <Link to="/terminal" className={`${primary} lg:min-h-14 lg:px-8 lg:text-base`}>Open the terminal <Arrow /></Link>
            <Link to="/explorer" className={`${ghost} lg:min-h-14 lg:px-8 lg:text-base`}>See the activity</Link>
          </Reveal>
        </div>
      </div>
    </div>
  );
}

export function Landing() {
  const still = useReducedMotion();
  return (
    <div>
      <h1 className="sr-only">Ampere, the inference exchange. Every token has a price. Now it has a market.</h1>
      {still ? <StillStory /> : <Story />}
      <div className={frame}>
        <Sides />
        <SoFar />
        <section className="mb-16 md:mb-28">
          <Reveal><h2 className={headline}>Check the code <Script>yourself</Script></h2></Reveal>
          <Verified className="mt-8" />
        </section>
      </div>
      <Finale />
    </div>
  );
}
