import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { BrowserRouter, Link, NavLink, Route, Routes, useLocation } from "react-router-dom";
import { Button, ConfigCtx, ErrorNote, Skeleton } from "./components/ui";
import { WalletMenu } from "./components/WalletMenu";
import { api, type Config } from "./lib/api";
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
    <Link to="/" className="flex min-h-11 items-center gap-2.5" aria-label="Ampere home">
      <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden>
        <path d="M4 28 14 4h4l10 24h-5.2l-2-5.2h-9.6L9.2 28zm9-10h6l-3-8z" fill="#ffb300" />
        <circle cx="28" cy="5" r="3" fill="#c6ff4d" />
      </svg>
      <span className="font-display text-2xl font-extrabold uppercase tracking-wide">Ampere</span>
    </Link>
  );
}

function Shell() {
  const loc = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0); // braces matter: newer Chrome returns a Promise here, which React would treat as a cleanup
  }, [loc.pathname]);
  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-amber-500 focus:px-4 focus:py-2 focus:text-carbon-950">Skip to content</a>
      <header className="sticky top-0 z-40 border-b border-line bg-carbon-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center gap-x-8 px-4 py-2 sm:px-6">
          <Mark />
          <nav aria-label="Main" className="order-last -mx-1 flex w-full justify-between md:order-none md:w-auto md:justify-start md:gap-1">
            {links.map(([to, label]) => (
              <NavLink key={to} to={to} className={({ isActive }) => `relative flex min-h-11 items-center px-2 text-sm font-medium transition-colors sm:px-3 ${isActive ? "text-ink-100" : "text-ink-500 hover:text-ink-300"}`}>
                {({ isActive }) => (
                  <>
                    {label}
                    {isActive && <motion.span layoutId="nav-wire" className="absolute inset-x-2 bottom-1 h-px bg-amber-500 sm:inset-x-3" />}
                  </>
                )}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto"><WalletMenu /></div>
        </div>
      </header>
      <main id="main" className="flex-1">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div key={loc.pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.22 }}>
            <Suspense fallback={<div className="mx-auto max-w-[1360px] space-y-4 px-4 py-10 sm:px-6"><Skeleton className="h-14 w-64" /><Skeleton className="h-72 w-full" /></div>}>
              <Routes location={loc}>
                <Route path="/" element={<Landing />} />
                <Route path="/terminal" element={<Terminal />} />
                <Route path="/market" element={<Market />} />
                <Route path="/provider" element={<Provider />} />
                <Route path="/explorer" element={<Explorer />} />
                <Route path="*" element={<Landing />} />
              </Routes>
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto flex max-w-[1360px] flex-col gap-2 px-4 py-6 text-xs text-ink-500 sm:flex-row sm:justify-between sm:px-6">
          <span>Ampere runs on Stellar testnet. The USDC here is a demo asset with no value.</span>
          <span>Built for Stellar Hacks: Full Orbit</span>
        </div>
      </footer>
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
        <h1 className="font-display text-4xl font-extrabold uppercase">Ampere is offline</h1>
        <div className="my-5"><ErrorNote>{error}</ErrorNote></div>
        <Button onClick={load}>Try again</Button>
      </div>
    );
  }
  if (!cfg) {
    return <div className="flex min-h-dvh items-center justify-center" role="status"><span className="num text-xs uppercase tracking-[0.2em] text-ink-500">Connecting to the grid</span></div>;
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
