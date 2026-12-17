/**
 * The MPP `stellar` charge method, server side. Lives in its own package so it
 * runs on the stellar-sdk version @stellar/mpp 0.7 is built for. Everything
 * crossing this boundary is a plain string or a web Request/Response.
 */
import { Mppx, Store, stellar } from "@stellar/mpp/charge/server";

export interface MppChargeConfig {
  /** HMAC key for the challenges this server issues. */
  secretKey: string;
  recipient: string;
  currency: string;
  rpcUrl: string;
}

export type MppResult = { status: 402; challenge: Response } | { status: 200; withReceipt: (r: Response) => Response };

export function mppCharge(cfg: MppChargeConfig) {
  const mppx = Mppx.create({
    secretKey: cfg.secretKey,
    methods: [
      stellar.charge({
        recipient: cfg.recipient,
        currency: cfg.currency,
        network: "stellar:testnet",
        rpcUrl: cfg.rpcUrl,
        // No feePayer: the buyer signs the whole transaction and pays its own fee. The
        // sponsored path of @stellar/mpp 0.7.1 reads the latest ledger header, which
        // stellar-sdk 15 cannot parse on today's testnet.
        store: Store.memory(),
      }),
    ],
  });
  return (request: Request, amount: string, description: string) =>
    mppx.charge({ amount, description })(request) as Promise<MppResult>;
}
