/** The MPP `stellar` charge method, client side: wraps global fetch so 402 challenges are paid automatically. */
import { Mppx, stellar } from "@stellar/mpp/charge/client";

export function installMppFetch(secretKey: string, rpcUrl: string, log: (step: string) => void) {
  Mppx.create({ methods: [stellar.charge({ secretKey, rpcUrl, onProgress: (e: { type: string }) => log(e.type) })] });
}
