//! End-to-end tests over the compiled WASM of `channel`, `bond` and `forward`
//! with a real Stellar Asset Contract as USDC. Nothing is mocked except auth
//! (`mock_all_auths`); the nested auth tree is exercised for real on testnet.

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env, String,
};

mod channel {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/channel.wasm");
}
mod bond {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/bond.wasm");
}
mod forward {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/forward.wasm");
}

const USDC: i128 = 1_0000000;
const LOT: u64 = 1_000_000;
const T0: u64 = 10 * 86_400 + 100; // inside bond epoch 10
const EPOCH: u64 = T0 + 3_600;
const TOKENS: u64 = 5 * LOT;
const STRIKE: i128 = 4 * USDC;
const NOTIONAL: i128 = 20 * USDC;
const STAKE: i128 = 22 * USDC;
const BOND: i128 = 100 * USDC;
const DISPUTE: u64 = 600;
const AFTER_DISPUTE: u64 = EPOCH + DISPUTE + 1;

struct World<'a> {
    env: Env,
    token: TokenClient<'a>,
    chan: channel::Client<'a>,
    bond: bond::Client<'a>,
    fwd: forward::Client<'a>,
    provider: Address,
    buyer: Address,
    key: SigningKey,
}

fn world<'a>() -> World<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = T0);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = TokenClient::new(&env, &sac.address());
    let mint = StellarAssetClient::new(&env, &sac.address());

    let chan_id = env.register(channel::WASM, ());
    let bond_id = env.register(bond::WASM, (admin.clone(), sac.address(), chan_id.clone()));
    let fwd_id = env.register(
        forward::WASM,
        (sac.address(), chan_id.clone(), bond_id.clone()),
    );
    let chan = channel::Client::new(&env, &chan_id);
    let bond = bond::Client::new(&env, &bond_id);
    let fwd = forward::Client::new(&env, &fwd_id);
    bond.set_forward(&fwd_id);

    let provider = Address::generate(&env);
    let buyer = Address::generate(&env);
    mint.mint(&provider, &(1_000 * USDC));
    mint.mint(&buyer, &(1_000 * USDC));
    bond.post_bond(&provider, &BOND);

    World {
        env,
        token,
        chan,
        bond,
        fwd,
        provider,
        buyer,
        key: SigningKey::from_bytes(&[3u8; 32]),
    }
}

impl World<'_> {
    fn list(&self) -> u64 {
        self.fwd.list_forward(
            &self.provider,
            &String::from_str(&self.env, "llama-3-70b"),
            &TOKENS,
            &STRIKE,
            &EPOCH,
            &DISPUTE,
        )
    }
    fn buy(&self, id: u64) -> u64 {
        let pk = BytesN::from_array(&self.env, self.key.verifying_key().as_bytes());
        self.fwd.buy_forward(&self.buyer, &id, &pk)
    }
    /// The buyer signs a cumulative state; the provider claims it.
    fn stream(&self, channel_id: u64, spent: i128, nonce: u64) {
        let ms = 1_700_000_000_000 + nonce;
        let hash = self.chan.commitment_hash(&channel_id, &spent, &nonce, &ms);
        let sig = BytesN::from_array(&self.env, &self.key.sign(&hash.to_array()).to_bytes());
        self.chan.claim(&channel_id, &spent, &nonce, &ms, &sig);
    }
    fn at(&self, ts: u64) {
        self.env.ledger().with_mut(|l| l.timestamp = ts);
    }
}

#[test]
fn full_delivery_end_to_end() {
    let w = world();
    let buyer0 = w.token.balance(&w.buyer);
    let prov0 = w.token.balance(&w.provider);

    let id = w.list();
    assert_eq!(
        w.bond.bond_of(&w.provider).locked,
        STAKE,
        "110% stake locked in bond"
    );

    let ch = w.buy(id);
    assert_eq!(
        w.token.balance(&w.buyer),
        buyer0 - NOTIONAL,
        "escrow left the buyer"
    );
    assert_eq!(
        w.token.balance(&w.chan.address),
        NOTIONAL,
        "and sits in the channel"
    );

    // stream in three increments, receipts follow the signed spend
    w.stream(ch, 5 * USDC, 1);
    assert_eq!(w.fwd.submit_delivery_receipt(&id), 1_250_000);
    w.stream(ch, 12 * USDC, 7);
    assert_eq!(w.fwd.submit_delivery_receipt(&id), 3_000_000);
    w.stream(ch, NOTIONAL, 9);
    assert_eq!(w.fwd.submit_delivery_receipt(&id), TOKENS);
    assert_eq!(
        w.fwd.get_forward(&id).status,
        forward::ForwardStatus::Delivered
    );

    w.fwd.settle_forward(&id);
    assert_eq!(
        w.fwd.get_forward(&id).status,
        forward::ForwardStatus::Settled
    );
    assert_eq!(
        w.token.balance(&w.provider),
        prov0 + NOTIONAL,
        "provider earned the notional"
    );
    assert_eq!(w.bond.bond_of(&w.provider).locked, 0, "stake released");
    assert_eq!(w.bond.free_of(&w.provider), BOND);
    assert_eq!(w.token.balance(&w.buyer), buyer0 - NOTIONAL);
}

#[test]
fn zero_delivery_slashes_half_the_stake_but_a_buyer_that_never_signed_gains_nothing() {
    let w = world();
    let buyer0 = w.token.balance(&w.buyer);
    let id = w.list();
    let ch = w.buy(id);

    // The channel has no claim at all. This is the real `NoClaim` error path:
    // forward must read it as "nothing delivered", not as a failure.
    w.at(EPOCH + 1);
    assert!(
        w.fwd.try_settle_forward(&id).is_err(),
        "the dispute window is still open"
    );
    w.at(AFTER_DISPUTE);
    w.fwd.settle_forward(&id);
    let fw = w.fwd.get_forward(&id);
    assert_eq!(fw.status, forward::ForwardStatus::Slashed);
    assert_eq!(fw.tokens_delivered, 0);

    // The provider loses half its stake. The buyer refused (or never needed)
    // to sign for anything, so refusing to sign is worth nothing to it: the
    // slash is burned instead of paid out.
    let slashed = STAKE / 2;
    assert_eq!(w.bond.bond_of(&w.provider).total, BOND - slashed);
    assert_eq!(w.bond.bond_of(&w.provider).locked, 0);
    assert_eq!(w.bond.burned(), slashed);
    assert_eq!(w.token.balance(&w.buyer), buyer0 - NOTIONAL);

    // escrow comes back through the channel's own refund path, in full
    assert_eq!(w.chan.timeout_refund(&ch), NOTIONAL);
    assert_eq!(w.token.balance(&w.buyer), buyer0);
    assert_eq!(w.token.balance(&w.chan.address), 0);
}

#[test]
fn griefing_by_refusing_to_sign_is_never_profitable() {
    // Whatever share of the stake is slashed, a buyer ends up with at most
    // what it put in plus what it paid: it cannot turn a forward into profit
    // by withholding signatures.
    for paid in [0, 1, USDC, 5 * USDC, 12 * USDC] {
        let w = world();
        let buyer0 = w.token.balance(&w.buyer);
        let id = w.list();
        let ch = w.buy(id);
        if paid > 0 {
            w.stream(ch, paid, 1);
        }
        w.at(AFTER_DISPUTE);
        w.fwd.settle_forward(&id);
        w.chan.timeout_refund(&ch);
        let gain = w.token.balance(&w.buyer) - buyer0;
        assert!(
            gain <= 0,
            "paid {paid}: buyer gained {gain} net of what it paid"
        );
    }
}

#[test]
fn partial_delivery_slashes_in_proportion() {
    let w = world();
    let buyer0 = w.token.balance(&w.buyer);
    let prov0 = w.token.balance(&w.provider);
    let id = w.list();
    let ch = w.buy(id);
    w.stream(ch, 12 * USDC, 4); // 60% delivered

    w.at(AFTER_DISPUTE);
    w.fwd.settle_forward(&id);
    // 40% shortfall => 20% of the 22 USDC stake
    let slashed = STAKE * 2_000 / 10_000;
    assert_eq!(
        w.fwd.get_forward(&id).status,
        forward::ForwardStatus::Slashed
    );
    assert_eq!(w.bond.bond_of(&w.provider).total, BOND - slashed);

    assert_eq!(w.chan.timeout_refund(&ch), NOTIONAL - 12 * USDC);
    // buyer: paid 12 for 60% of the tokens, got 4.4 compensation
    assert_eq!(w.token.balance(&w.buyer), buyer0 - 12 * USDC + slashed);
    assert_eq!(w.token.balance(&w.provider), prov0 + 12 * USDC);
}

#[test]
fn signatures_held_by_the_provider_can_land_during_the_dispute_window() {
    let w = world();
    let id = w.list();
    let ch = w.buy(id);
    w.at(EPOCH + DISPUTE); // last second of the window
    w.stream(ch, NOTIONAL, 3);
    w.fwd.settle_forward(&id);
    assert_eq!(
        w.fwd.get_forward(&id).status,
        forward::ForwardStatus::Settled
    );
    assert_eq!(w.bond.free_of(&w.provider), BOND);
}

#[test]
fn provider_cannot_claim_after_the_dispute_window() {
    let w = world();
    let id = w.list();
    let ch = w.buy(id);
    w.at(AFTER_DISPUTE);
    let hash = w.chan.commitment_hash(&ch, &NOTIONAL, &1, &1);
    let sig = BytesN::from_array(&w.env, &w.key.sign(&hash.to_array()).to_bytes());
    assert!(w.chan.try_claim(&ch, &NOTIONAL, &1, &1, &sig).is_err());
    w.fwd.settle_forward(&id);
    assert_eq!(w.fwd.get_forward(&id).tokens_delivered, 0);
}

#[test]
fn unsold_listing_expires_and_frees_the_stake() {
    let w = world();
    let id = w.list();
    assert_eq!(w.bond.free_of(&w.provider), BOND - STAKE);
    w.at(EPOCH + 1);
    w.fwd.expire_forward(&id);
    assert_eq!(w.bond.free_of(&w.provider), BOND);
}

#[test]
fn stake_must_be_backed_by_real_bond() {
    let w = world();
    // a second provider who never posted a bond cannot list
    let broke = Address::generate(&w.env);
    let r = w.fwd.try_list_forward(
        &broke,
        &String::from_str(&w.env, "m"),
        &TOKENS,
        &STRIKE,
        &EPOCH,
        &DISPUTE,
    );
    assert!(r.is_err());
    assert_eq!(w.fwd.forward_count(), 0);
}

#[test]
fn only_the_forward_contract_can_move_locked_stake() {
    let w = world();
    let id = w.list();
    // Without mocked auth, an outsider calling the bond directly must fail.
    let outsider_env = &w.env;
    outsider_env.set_auths(&[]);
    assert!(w.bond.try_release_forward(&id).is_err());
    assert!(w
        .bond
        .try_slash_forward(&id, &w.buyer, &10_000, &i128::MAX)
        .is_err());
    assert_eq!(w.bond.bond_of(&w.provider).locked, STAKE);

    // Control: the identical call goes through once auth is granted, so the
    // failures above were about authorization and nothing else.
    w.env.mock_all_auths();
    w.bond.release_forward(&id);
    assert_eq!(w.bond.bond_of(&w.provider).locked, 0);
}

#[test]
fn bond_reads_the_real_channel_for_quality_attestations() {
    let w = world();
    let id = w.list();
    let ch = w.buy(id);
    w.stream(ch, 10 * USDC, 1); // the buyer has genuinely paid the provider 10 USDC

    // the buyer scores the provider 10/100 through the real channel
    w.bond.attest(&ch, &10);
    let s = w.bond.epoch_summary(&w.provider, &10);
    assert_eq!((s.count, s.weight_sum, s.average_score), (1, 10 * USDC, 10));

    // a second attestation for the same channel is refused
    assert!(w.bond.try_attest(&ch, &90).is_err());

    // next epoch: anyone can trigger the slash; 20% of free bond goes to the buyer.
    // (22 USDC is locked behind the forward, so free bond is 78.)
    let buyer_before = w.token.balance(&w.buyer);
    w.at(T0 + 86_400);
    let free = w.bond.free_of(&w.provider);
    let paid = w.bond.revoke_stake(&w.provider, &10);
    // 20% of the bond would be 20 USDC, but the payout is capped at the 10 USDC
    // this buyer actually paid the provider.
    assert_eq!(paid, (BOND * 2_000 / 10_000).min(free).min(10 * USDC));
    assert_eq!(paid, 10 * USDC);
    // Payouts are pulled, so no list of payees can grow without bound.
    assert_eq!(w.token.balance(&w.buyer), buyer_before);
    assert_eq!(w.bond.claim_quality_payout(&ch), paid);
    assert_eq!(w.token.balance(&w.buyer), buyer_before + paid);
}

#[test]
fn a_keeper_claims_for_an_offline_provider_and_earns_the_bounty() {
    let w = world();
    w.chan.set_keeper_bounty(&w.provider, &100); // 1%
    let id = w.list();
    let ch = w.buy(id);
    let prov0 = w.token.balance(&w.provider);
    let keeper = Address::generate(&w.env);
    let ms = 1_700_000_000_001;
    let hash = w.chan.commitment_hash(&ch, &NOTIONAL, &1, &ms);
    let sig = BytesN::from_array(&w.env, &w.key.sign(&hash.to_array()).to_bytes());
    w.chan.claim_for(&keeper, &ch, &NOTIONAL, &1, &ms, &sig);
    assert_eq!(w.token.balance(&keeper), NOTIONAL / 100);
    assert_eq!(
        w.token.balance(&w.provider),
        prov0 + NOTIONAL - NOTIONAL / 100
    );
    // and the keeper's claim is the delivery proof like any other
    w.fwd.settle_forward(&id);
    assert_eq!(
        w.fwd.get_forward(&id).status,
        forward::ForwardStatus::Settled
    );
}

#[test]
fn two_forwards_lock_stake_independently() {
    let w = world();
    let a = w.list();
    let b = w.list();
    assert_eq!(w.bond.bond_of(&w.provider).locked, 2 * STAKE);
    w.at(EPOCH + 1);
    w.fwd.expire_forward(&a);
    assert_eq!(w.bond.bond_of(&w.provider).locked, STAKE);
    w.fwd.expire_forward(&b);
    assert_eq!(w.bond.bond_of(&w.provider).locked, 0);
}
