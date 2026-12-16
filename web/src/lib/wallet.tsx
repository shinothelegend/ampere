/** One wallet interface over two backends: Freighter, or a throwaway testnet key kept in this browser. */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Keypair, TransactionBuilder, type xdr } from "@stellar/stellar-sdk";
import { api, type Config } from "./api";
import { addTrustline, balances, friendbot, invokeContract, type SignXdr, type TxResult } from "./stellar";

type Kind = "demo" | "freighter";

interface WalletState {
  address: string | null;
  kind: Kind | null;
  usdc: bigint | null;
  /** Human-readable step while connecting or topping up, null when idle. */
  busy: string | null;
  error: string | null;
  connectDemo: () => Promise<void>;
  connectFreighter: () => Promise<void>;
  topUp: () => Promise<void>;
  disconnect: () => void;
  refreshBalance: () => Promise<void>;
  call: <T>(contractId: string, method: string, args: xdr.ScVal[]) => Promise<TxResult<T>>;
}

const Ctx = createContext<WalletState | null>(null);
const DEMO_KEY = "ampere.demo.secret";
const KIND_KEY = "ampere.wallet.kind";

function signerFor(cfg: Config, kind: Kind, address: string): SignXdr {
  if (kind === "demo") {
    return async (raw) => {
      const secret = localStorage.getItem(DEMO_KEY);
      if (!secret) throw new Error("The demo key is gone from this browser. Connect again.");
      const tx = TransactionBuilder.fromXDR(raw, cfg.passphrase);
      tx.sign(Keypair.fromSecret(secret));
      return tx.toXDR();
    };
  }
  return async (raw) => {
    const f = await import("@stellar/freighter-api");
    const r = await f.signTransaction(raw, { networkPassphrase: cfg.passphrase, address });
    if (r.error) throw new Error(r.error.message ?? "Freighter did not sign the transaction.");
    return r.signedTxXdr;
  };
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function WalletProvider({ cfg, children }: { cfg: Config; children: ReactNode }) {
  const [address, setAddress] = useState<string | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [usdc, setUsdc] = useState<bigint | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const saved = localStorage.getItem(KIND_KEY);
    const secret = localStorage.getItem(DEMO_KEY);
    if (saved === "demo" && secret) {
      setKind("demo");
      setAddress(Keypair.fromSecret(secret).publicKey());
    } else if (saved === "freighter") {
      void import("@stellar/freighter-api").then(async (f) => {
        const r = await f.getAddress();
        if (!r.error && r.address) {
          setKind("freighter");
          setAddress(r.address);
        }
      });
    }
  }, []);

  const refreshBalance = useCallback(async () => {
    if (!address) return setUsdc(null);
    try {
      setUsdc((await balances(cfg, address)).usdc);
    } catch {
      /* keep the last known balance */
    }
  }, [cfg, address]);

  useEffect(() => {
    void refreshBalance();
    const t = setInterval(() => void refreshBalance(), 12_000);
    return () => clearInterval(t);
  }, [refreshBalance]);

  const prepare = useCallback(async (k: Kind, addr: string, alwaysDrip: boolean) => {
    let b = await balances(cfg, addr);
    if (!b.exists) {
      setBusy("Funding the account with testnet XLM");
      await friendbot(addr);
      b = await balances(cfg, addr);
    }
    if (b.usdc === null) {
      setBusy(k === "freighter" ? "Approve the USDC trustline in Freighter" : "Adding the USDC trustline");
      await addTrustline(cfg, addr, signerFor(cfg, k, addr));
      b = { exists: true, usdc: 0n };
    }
    if (alwaysDrip || b.usdc === 0n) {
      setBusy("Sending 100 demo USDC");
      await api.faucet(addr);
      b = await balances(cfg, addr);
    }
    setUsdc(b.usdc);
  }, [cfg]);

  const connect = useCallback(async (k: Kind, getAddr: () => Promise<string>) => {
    setError(null);
    setBusy(k === "freighter" ? "Waiting for Freighter" : "Creating a demo account");
    try {
      const addr = await getAddr();
      await prepare(k, addr, false);
      localStorage.setItem(KIND_KEY, k);
      setKind(k);
      setAddress(addr);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
    }
  }, [prepare]);

  const value = useMemo<WalletState>(() => ({
    address, kind, usdc, busy, error,
    refreshBalance,
    connectDemo: () => connect("demo", async () => {
      let secret = localStorage.getItem(DEMO_KEY);
      if (!secret) {
        secret = Keypair.random().secret();
        localStorage.setItem(DEMO_KEY, secret);
      }
      return Keypair.fromSecret(secret).publicKey();
    }),
    connectFreighter: () => connect("freighter", async () => {
      const f = await import("@stellar/freighter-api");
      const c = await f.isConnected();
      if (c.error || !c.isConnected) throw new Error("Freighter was not found in this browser. Install it, or use the demo account.");
      const a = await f.requestAccess();
      if (a.error || !a.address) throw new Error(a.error?.message ?? "Freighter did not share an address.");
      const n = await f.getNetworkDetails();
      if (!n.error && n.networkPassphrase !== cfg.passphrase) throw new Error("Freighter is on a different network. Switch it to Testnet and try again.");
      return a.address;
    }),
    topUp: async () => {
      if (!address || !kind) return;
      setError(null);
      try {
        await prepare(kind, address, true);
      } catch (e) {
        setError(message(e));
      } finally {
        setBusy(null);
      }
    },
    disconnect: () => {
      localStorage.removeItem(KIND_KEY);
      setKind(null);
      setAddress(null);
      setUsdc(null);
      setError(null);
    },
    call: async <T,>(contractId: string, method: string, args: xdr.ScVal[]) => {
      if (!address || !kind) throw new Error("Connect a wallet first.");
      const res = await invokeContract<T>(cfg, address, signerFor(cfg, kind, address), contractId, method, args);
      void refreshBalance();
      return res;
    },
  }), [address, kind, usdc, busy, error, refreshBalance, connect, prepare, cfg]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet(): WalletState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
