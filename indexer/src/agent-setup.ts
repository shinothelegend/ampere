/** A brand-new testnet buyer for the standards demos: friendbot XLM, a demo-USDC trustline, then the faucet. */
import { Asset, Keypair, Operation, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { dep } from "./chain.js";

export async function freshBuyer(api: string): Promise<Keypair> {
  const secret = process.env.BUYER_SECRET?.trim();
  if (secret) return Keypair.fromSecret(secret);
  const kp = Keypair.random();
  const server = new rpc.Server(dep.rpc);
  const fb = await fetch(`https://friendbot.stellar.org/?addr=${kp.publicKey()}`);
  if (!fb.ok) throw new Error(`friendbot refused (${fb.status})`);
  let acct = null;
  for (let i = 0; !acct; i++) {
    acct = await server.getAccount(kp.publicKey()).catch((e) => (i < 10 ? null : Promise.reject(e)));
    if (!acct) await new Promise((r) => setTimeout(r, 1500));
  }
  const tx = new TransactionBuilder(acct, { fee: "10000", networkPassphrase: dep.passphrase })
    .addOperation(Operation.changeTrust({ asset: new Asset("USDC", dep.accounts.issuer) }))
    .setTimeout(60)
    .build();
  tx.sign(kp);
  const sent = await server.sendTransaction(tx);
  if ((await server.pollTransaction(sent.hash, { attempts: 40 })).status !== "SUCCESS") throw new Error("trustline failed");
  const drip = await fetch(`${api}/faucet`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: kp.publicKey() }) });
  if (!drip.ok) throw new Error(`faucet: ${await drip.text()}`);
  const { tx: dripTx } = (await drip.json()) as { tx: string };
  await server.pollTransaction(dripTx, { attempts: 40 });
  return kp;
}
