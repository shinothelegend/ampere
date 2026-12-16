import { MotionConfig, motion, useReducedMotion } from "framer-motion";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { PageWipe, useWipe } from "./components/PageWipe";
import { Button, ConfigCtx, ErrorNote, Skeleton, useConfig } from "./components/ui";
import { WalletMenu } from "./components/WalletMenu";
import { Weather } from "./components/Weather";
import { api, type Config } from "./lib/api";
import { useTheme } from "./lib/theme";
import { WalletProvider } from "./lib/wallet";
import { Landing } from "./pages/Landing";

const Terminal = lazy(() => import("./pages/Terminal"));
const Market = lazy(() => import("./pages/Market"));
const Provider = lazy(() => import("./pages/Provider"));
const Explorer = lazy(() => import("./pages/Explorer"));

const links = [
  ["/terminal", "Terminal"],
  ["/market", "Market"],
  ["/provider", "Provider"],
  ["/explorer", "Explorer"],
] as const;

function Mark() {
  return (
    <Link to="/" className="flex min-h-11 items-center gap-1.5 rounded-full pr-2" aria-label="Ampere home">
      <img src="/art/logo.webp" alt="" width={44} height={44} className="h-11 w-11" />
      <span className="font-script text-[2rem] font-bold leading-none">Ampere</span>
    </Link>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const light = theme === "light";
  return (
    <button type="button" onClick={() => setTheme(light ? "dark" : "light")} aria-label={light ? "Switch to dark mode" : "Switch to light mode"} title={light ? "Dark mode" : "Light mode"}
      className="pointer-events-auto flex size-11 shrink-0 items-center justify-center rounded-full text-ink-300 transition-[color,transform] hover:text-ink-100 active:scale-90">
      <svg aria-hidden viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        {light ? (
          <path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z" />
        ) : (
          <>
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" />
          </>
        )}
      </svg>
    </button>
  );
}

function useWide() {
  const query = "(min-width: 768px)";
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setWide(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return wide;
}

function NavLinks({ className, glass }: { className: string; glass?: boolean }) {
  return (
    <nav aria-label="Main" data-glass={glass || undefined} className={className}>
      {links.map(([to, label]) => (
        <NavLink key={to} to={to} className={({ isActive }) => `relative flex min-h-11 items-center justify-center rounded-full text-xs font-semibold transition-colors md:px-3.5 md:text-sm lg:px-5 ${isActive ? "text-white" : "text-ink-300 hover:text-ink-100"}`}>
          {({ isActive }) => (
            <>
              {isActive && <motion.span layoutId="nav-pill" aria-hidden className="btn-grape absolute inset-0 rounded-full" transition={{ type: "spring", stiffness: 380, damping: 32 }} />}
              <span className="relative">{label}</span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  );
}

function Footer() {
  const cfg = useConfig();
  return (
    <footer className="border-t border-line">
      <div className="mx-auto flex max-w-[1360px] flex-col gap-4 px-4 py-8 text-xs text-ink-500 md:flex-row md:items-center md:justify-between sm:px-6">
        <span className="max-w-md">Ampere runs on Stellar testnet. The USDC here is a demo asset with no value.</span>
        <nav aria-label="Contracts" className="flex flex-wrap items-center gap-x-5">
          {Object.entries(cfg.contracts).map(([name, id]) => (
            <a key={name} href={`${cfg.explorer}/contract/${id}`} target="_blank" rel="noreferrer"
              className="inline-flex min-h-11 items-center font-semibold text-ink-300 underline decoration-line-strong underline-offset-4 hover:text-grape-300">
              {name.charAt(0).toUpperCase() + name.slice(1)} contract
            </a>
          ))}
        </nav>
        <span>Built for Stellar Hacks: Full Orbit</span>
      </div>
    </footer>
  );
}

function Shell() {
  const loc = useLocation();
  const still = !!useReducedMotion();
  const { shown, phase } = useWipe(loc, still);
  const wide = useWide();
  useEffect(() => {
    window.scrollTo(0, 0); // braces matter: newer Chrome returns a Promise here, which React would treat as a cleanup
  }, [shown.pathname]);
  return (
    <div className="grain flex min-h-dvh flex-col">
      <Weather />
      <PageWipe phase={phase} to={loc.pathname} />
      <a href="#main" className="btn-grape sr-only rounded-full focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:px-4 focus:py-2">Skip to content</a>
      <header className="pointer-events-none sticky top-0 z-40 px-3 pt-3 sm:px-6">
        {wide ? (
          <div data-glass className="glass-pill pointer-events-auto mx-auto flex max-w-[1120px] items-center gap-3 rounded-full py-1.5 pl-2 pr-2">
            <Mark />
            <NavLinks className="mx-auto flex gap-1" />
            <ThemeToggle />
            <WalletMenu />
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <div data-glass className="glass-pill pointer-events-auto flex items-center justify-between rounded-full py-1 pl-1.5 pr-1.5">
              <Mark />
              <div className="flex items-center gap-1">
                <ThemeToggle />
                <WalletMenu />
              </div>
            </div>
            <NavLinks glass className="glass-pill pointer-events-auto grid grid-cols-4 rounded-full p-1" />
          </div>
        )}
      </header>
      <main id="main" className="flex-1">
        <div key={shown.pathname}>
            <Suspense fallback={<div className="mx-auto max-w-[1360px] space-y-4 px-4 py-10 sm:px-6"><Skeleton className="h-14 w-64" /><Skeleton className="h-72 w-full" /></div>}>
              <Routes location={shown}>
                <Route path="/" element={<Landing />} />
                <Route path="/terminal" element={<Terminal />} />
                <Route path="/market" element={<Market />} />
                <Route path="/provider" element={<Provider />} />
                <Route path="/explorer" element={<Explorer />} />
                <Route path="*" element={<Landing />} />
              </Routes>
            </Suspense>
        </div>
      </main>
      <Footer />
    </div>
  );
}

export function App() {
  const [cfg, setCfg] = useState<Config | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    api.config().then(setCfg, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  if (error) {
    return (
      <div className="mx-auto max-w-md px-6 py-24">
        <h1 className="font-display text-4xl font-extrabold">Ampere is offline</h1>
        <div className="my-5"><ErrorNote>{error}</ErrorNote></div>
        <Button onClick={load}>Try again</Button>
      </div>
    );
  }
  if (!cfg) {
    return <div className="flex min-h-dvh items-center justify-center" role="status"><span className="text-sm font-semibold text-ink-300">Connecting to the grid</span></div>;
  }
  return (
    <MotionConfig reducedMotion="user">
      <ConfigCtx.Provider value={cfg}>
        <WalletProvider cfg={cfg}>
          <BrowserRouter>
            <Shell />
          </BrowserRouter>
        </WalletProvider>
      </ConfigCtx.Provider>
    </MotionConfig>
  );
}
