import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Meter, PaymentRequired, Superseded } from "./meter.js";

test("a fresh channel owes what it has already paid on-chain", () => {
  const m = new Meter("C1");
  assert.equal(m.owed("1", 0n), 0n);
  assert.equal(m.owed("1", 500n), 500n);
});

test("a signature that paid for one run cannot pay for a second", () => {
  const m = new Meter("C1");
  assert.equal(m.open("1", 0n, 0n), 0n);
  m.record("1", 3564n); // first run served and signed for
  m.record("1", 3780n); // second run's first chunk
  assert.throws(() => m.resume("1", 0n, 3780n, 3564n), PaymentRequired);
});

test("a new run is refused until served tokens are signed for", () => {
  const m = new Meter("C1");
  m.record("1", 216n);
  assert.throws(() => m.open("1", 0n, 0n), PaymentRequired);
  assert.equal(m.open("1", 0n, 216n), 216n);
});

test("an older run cannot continue after a newer one has started", () => {
  const m = new Meter("C1");
  m.record("1", 216n);
  m.record("1", 432n);
  assert.throws(() => m.resume("1", 0n, 216n, 432n), Superseded);
  assert.doesNotThrow(() => m.resume("1", 0n, 432n, 432n));
});

test("channels are metered independently", () => {
  const m = new Meter("C1");
  m.record("1", 999n);
  assert.equal(m.open("2", 0n, 0n), 0n);
});

test("the record never goes down", () => {
  const m = new Meter("C1");
  m.record("1", 500n);
  m.record("1", 100n);
  assert.equal(m.owed("1", 0n), 500n);
});

test("the record survives a restart, but not a redeployment", () => {
  const dir = mkdtempSync(join(tmpdir(), "ampere-meter-"));
  try {
    const file = join(dir, "owed.json");
    new Meter("C1", file).record("7", 1234n);
    assert.equal(new Meter("C1", file).owed("7", 0n), 1234n);
    assert.equal(new Meter("C2", file).owed("7", 0n), 0n);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
