/**
 * "Verified on-chain": the WASM each contract runs, hashed from the RPC, next
 * to the hash of the release GitHub Actions built and attested. Every value
 * links somewhere a visitor can check without trusting this server.
 */
import { api, usePolled, type ContractProof } from "../lib/api";
import { AddressLink, ErrorNote, Label, Panel, Skeleton } from "./ui";

const hash = (h: string | null) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "unavailable");

function Check({ ok }: { ok: boolean }) {
  return (
    <svg aria-hidden viewBox="0 0 20 20" className={`h-4 w-4 shrink-0 ${ok ? "text-lilac-500" : "text-orchid-500"}`} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      {ok ? <path d="M4.5 10.5 8 14l7.5-8" /> : <path d="M6 6l8 8M14 6l-8 8" />}
    </svg>
  );
}

function Row({ c }: { c: ContractProof }) {
  return (
    <li className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-3 gap-y-1 px-4 py-3 md:grid-cols-[1.25rem_6rem_8rem_minmax(0,1fr)_minmax(0,1fr)] md:items-baseline">
      <Check ok={c.matches} />
      <span className="text-sm font-semibold capitalize">{c.name}</span>
      <span className="col-start-2 md:col-start-auto"><AddressLink address={c.id} /></span>
      <span className="num col-start-2 text-xs text-ink-300 md:col-start-auto" title={c.onChain ?? undefined}><span className="text-ink-500">on-chain </span>{hash(c.onChain)}</span>
      <span className="num col-start-2 text-xs text-ink-300 md:col-start-auto" title={c.released ?? c.recorded}><span className="text-ink-500">release </span>{hash(c.released ?? c.recorded)}</span>
    </li>
  );
}

export function Verified({ className = "" }: { className?: string }) {
  const p = usePolled(api.verify, 300_000);
  const proof = p.data;
  const all = proof ? proof.contracts.every((c) => c.matches) : false;
  const links = proof
    ? ([
        proof.releaseUrl && ["Release " + proof.release, proof.releaseUrl],
        proof.checksumsUrl && ["SHA256SUMS", proof.checksumsUrl],
        ["Build attestations", proof.attestationsUrl],
        ["Release workflow", proof.workflowUrl],
        ["Contract source", proof.sourceUrl],
      ].filter(Boolean) as [string, string][])
    : [];
  return (
    <Panel className={className}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-line px-4 py-3">
        <Label>Verified on-chain</Label>
        {proof && (
          <span className={`text-xs font-semibold ${all ? "text-lilac-500" : "text-orchid-500"}`}>
            {all ? `All ${proof.contracts.length} contracts run the ${proof.release ?? "recorded"} build` : "A contract does not match its release"}
          </span>
        )}
      </div>
      {p.error && !proof ? (
        <div className="p-4"><ErrorNote>{p.error}</ErrorNote></div>
      ) : !proof ? (
        <div className="space-y-2 p-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-8" />)}</div>
      ) : (
        <>
          <ul className="divide-y divide-line">{proof.contracts.map((c) => <Row key={c.name} c={c} />)}</ul>
          <div className="border-t border-line px-4 py-3">
            <p className="text-xs text-ink-300">
              Each hash on the left is read from {proof.network} just now. The hash on the right is the WASM that GitHub Actions built from the tagged source and signed a provenance attestation for. Rebuilding with the pinned toolchain gives the same bytes; <code className="num text-ink-100">npm --prefix indexer run verify</code> checks all of it from your machine.
            </p>
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2">
              {links.map(([label, href]) => (
                <a key={href} href={href} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-xs font-semibold text-grape-300 underline decoration-grape-500/40 underline-offset-4 hover:decoration-grape-300 md:min-h-0">{label}</a>
              ))}
            </div>
          </div>
        </>
      )}
    </Panel>
  );
}
