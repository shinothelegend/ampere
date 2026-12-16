import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair } from "@stellar/stellar-sdk";

process.env.SESSION_SECRET = "test-only";
const { commitmentHash } = await import("./chain.js");
const { costOf, openSession, sealSession, verifyState, ApiError } = await import("./provider.js");

const kp = Keypair.random();
const signed = (ch: bigint, spent: bigint, nonce = 1n, ms = 5n) => ({
  spent: String(spent),
  nonce: String(nonce),
  epochMs: String(ms),
  sig: Buffer.from(kp.sign(Buffer.from(commitmentHash(ch, spent, nonce, ms)))).toString("hex"),
});

test("cost rounds up to the next stroop", () => {
  assert.equal(costOf(0n, 20_000_000n), 0n);
  assert.equal(costOf(1n, 20_000_000n), 20n);
  assert.equal(costOf(1n, 1n), 1n);
  assert.equal(costOf(1_000_000n, 20_000_000n), 20_000_000n);
});

test("a correctly signed state verifies", () => {
  assert.equal(verifyState(7n, kp.rawPublicKey(), signed(7n, 1234n)).spent, 1234n);
});

test("tampered spend is refused", () => {
  assert.throws(() => verifyState(7n, kp.rawPublicKey(), { ...signed(7n, 1234n), spent: "1" }), ApiError);
});

test("a signature for another channel is refused", () => {
  assert.throws(() => verifyState(8n, kp.rawPublicKey(), signed(7n, 1234n)), ApiError);
});

test("a signature from another key is refused", () => {
  assert.throws(() => verifyState(7n, Keypair.random().rawPublicKey(), signed(7n, 1234n)), ApiError);
});

test("malformed states are refused", () => {
  assert.throws(() => verifyState(7n, kp.rawPublicKey(), { ...signed(7n, 1n), sig: "zz" }), ApiError);
  assert.throws(() => verifyState(7n, kp.rawPublicKey(), { ...signed(7n, 1n), spent: "-4" }), ApiError);
});

const session = { ch: "1", price: "20000000", base: "0", served: 12, total: 100, prompt: "hi", id: "a", exp: Date.now() + 10_000 };

test("session tokens round-trip", () => {
  assert.deepEqual(openSession(sealSession(session)), session);
});

test("a client cannot rewrite what it owes", () => {
  const [, mac] = sealSession(session).split(".");
  const forged = Buffer.from(JSON.stringify({ ...session, served: 0 })).toString("base64url");
  assert.throws(() => openSession(`${forged}.${mac}`), ApiError);
});

test("expired sessions are refused", () => {
  assert.throws(() => openSession(sealSession({ ...session, exp: Date.now() - 1 })), ApiError);
});
