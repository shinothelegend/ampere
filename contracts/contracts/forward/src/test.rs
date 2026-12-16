#![cfg(test)]
//! Unit tests for `forward` against mock `channel` and `bond` contracts that
//! record exactly what `forward` asks of them. The same flows run against the
//! real WASM binaries in the `integration` crate.

use super::*;
use ampere_shared::{Channel, ChannelStatus, ClaimRecord};
use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error,
    testutils::{Address as _, Ledger},
    Address, BytesN, Env, String,
};

const USDC: i128 = 1_0000000;
const T0: u64 = 1_000_000;
const EPOCH: u64 = T0 + 3_600;
const MODEL_TOKENS: u64 = 5 * LOT_TOKENS; // 5M tokens
const STRIKE: i128 = 4 * USDC; // 4 USDC per 1M
const NOTIONAL: i128 = 20 * USDC;
const STAKE: i128 = 22 * USDC; // 110%
const DISPUTE: u64 = 600; // 10 minute dispute window
const SETTLE_AT: u64 = EPOCH + DISPUTE + 1;

// ---------- mocks ----------

#[contract]
pub struct MockChannel;

#[contractimpl]
impl MockChannel {
    pub fn open(
        env: Env,
        funder: Address,
        recipient: Address,
        token: Address,
        commitment_key: BytesN<32>,
        amount: i128,
        deadline: u64,
    ) -> u64 {
        let id: u64 = env.storage().instance().get(&0u32).unwrap_or(0);
        env.storage().instance().set(&0u32, &(id + 1));
        env.storage().persistent().set(
            &(1u32, id),
            &Channel {
                id,
                funder,
                recipient,
                token,
                commitment_key,
                deposit: amount,
                paid: 0,
                deadline,
                status: ChannelStatus::Open,
            },
        );
        id
    }
    pub fn get_channel(env: Env, channel_id: u64) -> Channel {
        env.storage()
            .persistent()
            .get(&(1u32, channel_id))
            .expect("no channel")
    }
    pub fn get_claim(env: Env, channel_id: u64) -> ClaimRecord {
        match env.storage().persistent().get(&(2u32, channel_id)) {
            Some(c) => c,
            None => panic_with_error!(&env, soroban_sdk::Error::from_contract_error(9)),
        }
    }
    /// test helper: pretend the provider claimed up to `spent`
    pub fn set_claim(env: Env, channel_id: u64, spent: i128) {
        env.storage().persistent().set(
            &(2u32, channel_id),
            &ClaimRecord {
                channel_id,
                spent,
                nonce: 1,
                epoch_ms: 1,
                state_hash: BytesN::from_array(&env, &[0u8; 32]),
                claimed_at: 1,
            },
        );
    }
    /// test helper: make the channel disagree with the forward
    pub fn tamper_deposit(env: Env, channel_id: u64) {
        let mut ch: Channel = env
            .storage()
            .persistent()
            .get(&(1u32, channel_id))
            .expect("no channel");
        ch.deposit += 1;
        env.storage().persistent().set(&(1u32, channel_id), &ch);
    }
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BondRec {
    pub provider: Address,
    pub amount: i128,
    /// 1 locked, 2 released, 3 slashed
    pub state: u32,
    pub slash_bps: i128,
    pub paid_to: Option<Address>,
    pub cap: i128,
}

#[contract]
pub struct MockBond;

#[contractimpl]
impl MockBond {
    pub fn lock_for_forward(env: Env, provider: Address, forward_id: u64, amount: i128) {
        env.storage().persistent().set(
            &forward_id,
            &BondRec {
                provider,
                amount,
                state: 1,
                slash_bps: 0,
                paid_to: None,
                cap: 0,
            },
        );
    }
    pub fn release_forward(env: Env, forward_id: u64) {
        let mut r: BondRec = env
            .storage()
            .persistent()
            .get(&forward_id)
            .expect("no lock");
        assert_eq!(r.state, 1, "not locked");
        r.state = 2;
        env.storage().persistent().set(&forward_id, &r);
    }
    pub fn slash_forward(
        env: Env,
        forward_id: u64,
        buyer: Address,
        slash_bps: i128,
        buyer_cap: i128,
    ) -> i128 {
        let mut r: BondRec = env
            .storage()
            .persistent()
            .get(&forward_id)
            .expect("no lock");
        assert_eq!(r.state, 1, "not locked");
        r.state = 3;
        r.slash_bps = slash_bps;
        r.paid_to = Some(buyer);
        r.cap = buyer_cap;
        env.storage().persistent().set(&forward_id, &r);
        (r.amount * slash_bps / 10_000).min(buyer_cap)
    }
    pub fn rec(env: Env, forward_id: u64) -> BondRec {
        env.storage()
            .persistent()
            .get(&forward_id)
            .expect("no lock")
    }
}

// ---------- fixture ----------

struct F<'a> {
    env: Env,
    fwd: ForwardContractClient<'a>,
    chan: MockChannelClient<'a>,
    bond: MockBondClient<'a>,
    token: Address,
    provider: Address,
    buyer: Address,
}

fn setup<'a>() -> F<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = T0);
    let token = Address::generate(&env);
    let chan_id = env.register(MockChannel, ());
    let bond_id = env.register(MockBond, ());
    let fwd_id = env.register(
        ForwardContract,
        (token.clone(), chan_id.clone(), bond_id.clone()),
    );
    F {
        fwd: ForwardContractClient::new(&env, &fwd_id),
        chan: MockChannelClient::new(&env, &chan_id),
        bond: MockBondClient::new(&env, &bond_id),
        provider: Address::generate(&env),
        buyer: Address::generate(&env),
        token,
        env,
    }
}

fn model(f: &F) -> String {
    String::from_str(&f.env, "llama-3-70b")
}

fn list(f: &F) -> u64 {
    f.fwd.list_forward(
        &f.provider,
        &model(f),
        &MODEL_TOKENS,
        &STRIKE,
        &EPOCH,
        &DISPUTE,
    )
}

fn key(f: &F) -> BytesN<32> {
    BytesN::from_array(&f.env, &[5u8; 32])
}

fn sold(f: &F) -> (u64, u64) {
    let id = list(f);
    let ch = f.fwd.buy_forward(&f.buyer, &id, &key(f));
    (id, ch)
}

fn at(f: &F, ts: u64) {
    f.env.ledger().with_mut(|l| l.timestamp = ts);
}

// ---------- listing ----------

#[test]
fn list_records_terms_and_locks_110_percent_stake() {
    let f = setup();
    let id = list(&f);
    let fw = f.fwd.get_forward(&id);
    assert_eq!(fw.notional, NOTIONAL);
    assert_eq!(fw.stake, STAKE);
    assert_eq!(fw.status, ForwardStatus::Listed);
    assert_eq!(fw.buyer, None);
    assert_eq!(fw.tokens_delivered, 0);
    let rec = f.bond.rec(&id);
    assert_eq!(
        (rec.provider, rec.amount, rec.state),
        (f.provider.clone(), STAKE, 1)
    );
    assert_eq!(f.fwd.forward_count(), 1);
    assert_eq!(list(&f), 1, "ids increment");
    let _ = &f.token;
}

#[test]
fn list_rejects_bad_terms() {
    let f = setup();
    let m = model(&f);
    let try_list = |tokens: u64, strike: i128, epoch: u64, m: &String| {
        f.fwd
            .try_list_forward(&f.provider, m, &tokens, &strike, &epoch, &DISPUTE)
    };
    assert_eq!(
        try_list(0, STRIKE, EPOCH, &m),
        Err(Ok(ForwardError::InvalidLot))
    );
    assert_eq!(
        try_list(500_000, STRIKE, EPOCH, &m),
        Err(Ok(ForwardError::InvalidLot))
    );
    assert_eq!(
        try_list(1_500_000, STRIKE, EPOCH, &m),
        Err(Ok(ForwardError::InvalidLot))
    );
    assert_eq!(
        try_list(LOT_TOKENS, 0, EPOCH, &m),
        Err(Ok(ForwardError::InvalidPrice))
    );
    assert_eq!(
        try_list(LOT_TOKENS, -1, EPOCH, &m),
        Err(Ok(ForwardError::InvalidPrice))
    );
    assert_eq!(
        try_list(LOT_TOKENS, STRIKE, T0, &m),
        Err(Ok(ForwardError::InvalidEpoch))
    );
    assert_eq!(
        try_list(LOT_TOKENS, STRIKE, T0 - 1, &m),
        Err(Ok(ForwardError::InvalidEpoch))
    );
    let empty = String::from_str(&f.env, "");
    assert_eq!(
        try_list(LOT_TOKENS, STRIKE, EPOCH, &empty),
        Err(Ok(ForwardError::InvalidModel))
    );
    assert_eq!(f.fwd.forward_count(), 0, "nothing was created");
}

#[test]
fn list_overflow_is_an_error_not_a_wrap() {
    let f = setup();
    let r = f.fwd.try_list_forward(
        &f.provider,
        &model(&f),
        &(3 * LOT_TOKENS),
        &(i128::MAX / 2),
        &EPOCH,
        &DISPUTE,
    );
    assert_eq!(r, Err(Ok(ForwardError::Overflow)));
}

#[test]
fn list_requires_provider_auth() {
    let f = setup();
    list(&f);
    assert_eq!(f.env.auths()[0].0, f.provider);
}

#[test]
fn cancel_frees_stake_only_while_listed() {
    let f = setup();
    let id = list(&f);
    f.fwd.cancel_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Cancelled);
    assert_eq!(f.bond.rec(&id).state, 2);
    assert_eq!(
        f.fwd.try_cancel_forward(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
    assert_eq!(
        f.fwd.try_buy_forward(&f.buyer, &id, &key(&f)),
        Err(Ok(ForwardError::WrongStatus))
    );

    let (sold_id, _) = sold(&f);
    assert_eq!(
        f.fwd.try_cancel_forward(&sold_id),
        Err(Ok(ForwardError::WrongStatus))
    );
    assert_eq!(
        f.fwd.try_cancel_forward(&99),
        Err(Ok(ForwardError::ForwardNotFound))
    );
}

// ---------- buying ----------

#[test]
fn buy_opens_a_channel_funded_with_the_notional_and_dead_at_the_epoch() {
    let f = setup();
    let (id, ch_id) = sold(&f);
    assert_eq!(
        f.env.auths()[0].0,
        f.buyer,
        "the buyer authorised the purchase"
    );
    let ch = f.chan.get_channel(&ch_id);
    assert_eq!(ch.funder, f.buyer);
    assert_eq!(ch.recipient, f.provider);
    assert_eq!(ch.token, f.token);
    assert_eq!(ch.deposit, NOTIONAL);
    assert_eq!(
        ch.deadline,
        EPOCH + DISPUTE,
        "claims stop when the dispute window closes"
    );
    assert_eq!(ch.commitment_key, key(&f));

    let fw = f.fwd.get_forward(&id);
    assert_eq!(fw.status, ForwardStatus::Sold);
    assert_eq!(fw.buyer, Some(f.buyer.clone()));
    assert_eq!(fw.channel_id, Some(ch_id));
}

#[test]
fn buy_guards() {
    let f = setup();
    let id = list(&f);
    assert_eq!(
        f.fwd.try_buy_forward(&f.provider, &id, &key(&f)),
        Err(Ok(ForwardError::SelfDeal))
    );
    assert_eq!(
        f.fwd.try_buy_forward(&f.buyer, &42, &key(&f)),
        Err(Ok(ForwardError::ForwardNotFound))
    );
    f.fwd.buy_forward(&f.buyer, &id, &key(&f));
    let other = Address::generate(&f.env);
    assert_eq!(
        f.fwd.try_buy_forward(&other, &id, &key(&f)),
        Err(Ok(ForwardError::WrongStatus)),
        "a forward sells once"
    );
    // too late to buy
    let id2 = list(&f);
    at(&f, EPOCH);
    assert_eq!(
        f.fwd.try_buy_forward(&f.buyer, &id2, &key(&f)),
        Err(Ok(ForwardError::DeliveryLate))
    );
}

// ---------- receipts ----------

#[test]
fn receipt_needs_a_claim_and_a_sold_forward() {
    let f = setup();
    let id = list(&f);
    assert_eq!(
        f.fwd.try_submit_delivery_receipt(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
    f.fwd.buy_forward(&f.buyer, &id, &key(&f));
    assert_eq!(
        f.fwd.try_submit_delivery_receipt(&id),
        Err(Ok(ForwardError::ReceiptUnverifiable)),
        "no claim yet"
    );
}

#[test]
fn receipt_converts_channel_spend_into_tokens_at_the_strike() {
    let f = setup();
    let (id, ch) = sold(&f);
    // 5 USDC at 4 USDC per 1M tokens = 1.25M tokens
    f.chan.set_claim(&ch, &(5 * USDC));
    assert_eq!(f.fwd.submit_delivery_receipt(&id), 1_250_000);
    let fw = f.fwd.get_forward(&id);
    assert_eq!(fw.tokens_delivered, 1_250_000);
    assert_eq!(fw.status, ForwardStatus::Sold);

    f.chan.set_claim(&ch, &NOTIONAL);
    assert_eq!(f.fwd.submit_delivery_receipt(&id), MODEL_TOKENS);
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Delivered);
}

#[test]
fn receipt_is_monotonic_and_floors() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &(10 * USDC));
    assert_eq!(f.fwd.submit_delivery_receipt(&id), 2_500_000);
    // a lower claim can never lower what was proven
    f.chan.set_claim(&ch, &USDC);
    assert_eq!(f.fwd.submit_delivery_receipt(&id), 2_500_000);
    // one stroop of spend is 0.25 token: floors to zero extra tokens
    f.chan.set_claim(&ch, &(10 * USDC + 1));
    assert_eq!(f.fwd.submit_delivery_receipt(&id), 2_500_000);
}

#[test]
fn receipt_rejects_a_channel_that_does_not_match() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &USDC);
    f.chan.tamper_deposit(&ch);
    assert_eq!(
        f.fwd.try_submit_delivery_receipt(&id),
        Err(Ok(ForwardError::ReceiptUnverifiable))
    );
}

#[test]
fn spend_beyond_the_commitment_is_capped() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &(NOTIONAL * 3));
    assert_eq!(f.fwd.submit_delivery_receipt(&id), MODEL_TOKENS);
}

// ---------- settlement ----------

#[test]
fn full_delivery_settles_early_and_releases_stake() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &NOTIONAL);
    f.fwd.settle_forward(&id); // well before the epoch
    let fw = f.fwd.get_forward(&id);
    assert_eq!(fw.status, ForwardStatus::Settled);
    assert_eq!(fw.tokens_delivered, MODEL_TOKENS);
    assert_eq!(f.bond.rec(&id).state, 2);
    assert_eq!(
        f.fwd.try_settle_forward(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
}

#[test]
fn short_delivery_cannot_settle_before_the_epoch() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &(5 * USDC));
    assert_eq!(
        f.fwd.try_settle_forward(&id),
        Err(Ok(ForwardError::DeliveryNotDue))
    );
    at(&f, EPOCH); // the epoch second itself still accepts claims
    assert_eq!(
        f.fwd.try_settle_forward(&id),
        Err(Ok(ForwardError::DeliveryNotDue))
    );
    assert_eq!(f.bond.rec(&id).state, 1, "stake untouched");
}

#[test]
fn zero_delivery_slashes_fifty_percent_but_a_buyer_who_paid_nothing_gets_nothing() {
    let f = setup();
    let (id, _) = sold(&f);
    at(&f, SETTLE_AT);
    f.fwd.settle_forward(&id);
    let fw = f.fwd.get_forward(&id);
    assert_eq!(fw.status, ForwardStatus::Slashed);
    assert_eq!(fw.tokens_delivered, 0);
    let rec = f.bond.rec(&id);
    assert_eq!((rec.state, rec.slash_bps), (3, 5_000));
    assert_eq!(rec.paid_to, Some(f.buyer.clone()));
    assert_eq!(
        rec.amount * rec.slash_bps / 10_000,
        11 * USDC,
        "50% of 22 USDC stake is taken from the provider"
    );
    assert_eq!(
        rec.cap, 0,
        "the buyer never signed for anything, so it is owed nothing"
    );
}

#[test]
fn partial_delivery_slashes_in_proportion_to_the_shortfall() {
    let f = setup();
    let (id, ch) = sold(&f);
    // 60% delivered => 40% shortfall => 50% * 40% = 20% of stake
    f.chan.set_claim(&ch, &(12 * USDC));
    at(&f, SETTLE_AT);
    f.fwd.settle_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).tokens_delivered, 3_000_000);
    assert_eq!(f.bond.rec(&id).slash_bps, 2_000);
    assert_eq!(
        f.bond.rec(&id).cap,
        12 * USDC,
        "buyer payout capped at what it paid"
    );
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Slashed);
}

#[test]
fn a_short_delivery_waits_out_the_dispute_window() {
    let f = setup();
    let (id, ch) = sold(&f);
    at(&f, EPOCH + 1);
    assert_eq!(
        f.fwd.try_settle_forward(&id),
        Err(Ok(ForwardError::DeliveryNotDue))
    );
    // During the window the provider lands the signatures it still holds.
    f.chan.set_claim(&ch, &NOTIONAL);
    at(&f, EPOCH + DISPUTE);
    f.fwd.settle_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Settled);
    assert_eq!(f.bond.rec(&id).state, 2, "stake released, nothing slashed");
}

#[test]
fn the_dispute_window_must_be_one_minute_to_one_day() {
    let f = setup();
    for bad in [0, MIN_DISPUTE_SECS - 1, MAX_DISPUTE_SECS + 1] {
        assert_eq!(
            f.fwd.try_list_forward(
                &f.provider,
                &model(&f),
                &MODEL_TOKENS,
                &STRIKE,
                &EPOCH,
                &bad
            ),
            Err(Ok(ForwardError::InvalidDispute))
        );
    }
    f.fwd.list_forward(
        &f.provider,
        &model(&f),
        &MODEL_TOKENS,
        &STRIKE,
        &EPOCH,
        &MIN_DISPUTE_SECS,
    );
    assert_eq!(f.fwd.get_forward(&0).dispute_secs, MIN_DISPUTE_SECS);
}

#[test]
fn a_negligible_shortfall_is_not_a_slash() {
    let f = setup();
    let (id, ch) = sold(&f);
    // 1 token short of 5,000,000: shortfall_bps floors to 0
    f.chan.set_claim(&ch, &(NOTIONAL - 1));
    at(&f, SETTLE_AT);
    f.fwd.settle_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Settled);
    assert_eq!(
        f.bond.rec(&id).state,
        3,
        "bond saw a zero-bps slash that frees the lock"
    );
    assert_eq!(f.bond.rec(&id).slash_bps, 0);
}

#[test]
fn settle_uses_the_channels_claim_even_without_a_prior_receipt() {
    let f = setup();
    let (id, ch) = sold(&f);
    f.chan.set_claim(&ch, &(12 * USDC)); // nobody called submit_delivery_receipt
    at(&f, SETTLE_AT);
    f.fwd.settle_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).tokens_delivered, 3_000_000);
}

#[test]
fn settle_guards() {
    let f = setup();
    let id = list(&f);
    assert_eq!(
        f.fwd.try_settle_forward(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
    assert_eq!(
        f.fwd.try_settle_forward(&7),
        Err(Ok(ForwardError::ForwardNotFound))
    );
}

// ---------- expiry ----------

#[test]
fn unsold_listing_expires_after_the_epoch_and_frees_stake() {
    let f = setup();
    let id = list(&f);
    assert_eq!(
        f.fwd.try_expire_forward(&id),
        Err(Ok(ForwardError::DeliveryNotDue))
    );
    at(&f, EPOCH);
    assert_eq!(
        f.fwd.try_expire_forward(&id),
        Err(Ok(ForwardError::DeliveryNotDue))
    );
    at(&f, EPOCH + 1);
    f.fwd.expire_forward(&id);
    assert_eq!(f.fwd.get_forward(&id).status, ForwardStatus::Expired);
    assert_eq!(f.bond.rec(&id).state, 2);
    assert_eq!(
        f.fwd.try_expire_forward(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
}

#[test]
fn a_sold_forward_cannot_be_expired_to_dodge_the_slash() {
    let f = setup();
    let (id, _) = sold(&f);
    at(&f, EPOCH + 1);
    assert_eq!(
        f.fwd.try_expire_forward(&id),
        Err(Ok(ForwardError::WrongStatus))
    );
}

#[test]
fn bump_only_works_on_existing_forwards() {
    let f = setup();
    let id = list(&f);
    f.fwd.bump(&id);
    assert_eq!(f.fwd.try_bump(&5), Err(Ok(ForwardError::ForwardNotFound)));
}
