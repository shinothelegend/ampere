#![cfg(test)]
//! Unit tests for `bond` against a mock `channel`. The mock only serves
//! `get_channel`, which is the one read `bond` makes; an unknown id panics,
//! exactly like the real channel's `ChannelNotFound` surfaces to a caller.
//! Tests against the real channel WASM live in the `integration` crate.

use super::*;
use soroban_sdk::{
    contract, contractimpl,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env,
};

use ampere_shared::{Channel, ChannelStatus};

#[contract]
pub struct MockChannel;

#[contractimpl]
impl MockChannel {
    pub fn put(env: Env, ch: Channel) {
        env.storage().persistent().set(&ch.id, &ch);
    }
    pub fn get_channel(env: Env, channel_id: u64) -> Channel {
        env.storage()
            .persistent()
            .get(&channel_id)
            .expect("channel not found")
    }
}

const USDC: i128 = 1_0000000; // 1 USDC in stroops
const EPOCH_START: u64 = 10 * EPOCH_SECS + 100; // inside epoch 10
const PROVIDER_FUNDS: i128 = 10_000 * USDC;
const BOND: i128 = 1_000 * USDC;

struct F<'a> {
    env: Env,
    bond: BondContractClient<'a>,
    chan: MockChannelClient<'a>,
    token: TokenClient<'a>,
    token_admin: StellarAssetClient<'a>,
    admin: Address,
    provider: Address,
    forward: Address,
    channels: u64,
}

fn setup<'a>() -> F<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = EPOCH_START);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin.clone());
    let token = TokenClient::new(&env, &sac.address());
    let token_admin = StellarAssetClient::new(&env, &sac.address());

    let chan_id = env.register(MockChannel, ());
    let chan = MockChannelClient::new(&env, &chan_id);
    let bond_id = env.register(BondContract, (admin.clone(), sac.address(), chan_id));
    let bond = BondContractClient::new(&env, &bond_id);

    let provider = Address::generate(&env);
    token_admin.mint(&provider, &PROVIDER_FUNDS);
    let forward = Address::generate(&env);

    F {
        env,
        bond,
        chan,
        token,
        token_admin,
        admin,
        provider,
        forward,
        channels: 0,
    }
}

/// Provider posts the standard bond.
fn funded(f: &F) {
    f.bond.post_bond(&f.provider, &BOND);
}

fn wire_forward(f: &F) {
    f.bond.set_forward(&f.forward);
}

/// A buyer whose channel to the provider has paid `paid` stroops.
/// Returns (buyer, channel_id).
fn buyer_with_paid(f: &mut F, paid: i128) -> (Address, u64) {
    buyer_with_paid_in(f, paid, &f.token.address.clone())
}

fn buyer_with_paid_in(f: &mut F, paid: i128, token: &Address) -> (Address, u64) {
    let id = f.channels;
    f.channels += 1;
    let buyer = Address::generate(&f.env);
    f.chan.put(&Channel {
        id,
        funder: buyer.clone(),
        recipient: f.provider.clone(),
        token: token.clone(),
        commitment_key: BytesN::from_array(&f.env, &[0u8; 32]),
        deposit: paid + 5 * USDC,
        paid,
        deadline: EPOCH_START + 7 * 24 * 60 * 60,
        status: ChannelStatus::Open,
    });
    (buyer, id)
}

fn next_epoch(f: &F) {
    f.env.ledger().with_mut(|l| l.timestamp += EPOCH_SECS);
}

const E: u64 = 10; // the epoch EPOCH_START falls in

// ---------- bond posting ----------

#[test]
fn post_and_withdraw_move_real_tokens() {
    let f = setup();
    assert_eq!(f.bond.post_bond(&f.provider, &BOND), BOND);
    assert_eq!(f.token.balance(&f.provider), PROVIDER_FUNDS - BOND);
    assert_eq!(f.token.balance(&f.bond.address), BOND);
    assert_eq!(
        f.bond.bond_of(&f.provider),
        BondAccount {
            total: BOND,
            locked: 0
        }
    );

    assert_eq!(f.bond.withdraw_bond(&f.provider, &(300 * USDC)), 700 * USDC);
    assert_eq!(f.token.balance(&f.provider), PROVIDER_FUNDS - 700 * USDC);
}

#[test]
fn post_and_withdraw_validate_amounts() {
    let f = setup();
    funded(&f);
    assert_eq!(
        f.bond.try_post_bond(&f.provider, &0),
        Err(Ok(BondError::InvalidAmount))
    );
    assert_eq!(
        f.bond.try_withdraw_bond(&f.provider, &-1),
        Err(Ok(BondError::InvalidAmount))
    );
    assert_eq!(
        f.bond.try_withdraw_bond(&f.provider, &(BOND + 1)),
        Err(Ok(BondError::InsufficientBond))
    );
}

// ---------- attestations ----------

#[test]
fn attest_records_weight_and_requires_funder_auth() {
    let mut f = setup();
    let (buyer, cid) = buyer_with_paid(&mut f, 40 * USDC);
    f.bond.attest(&cid, &80);
    assert_eq!(f.env.auths()[0].0, buyer);

    let s = f.bond.epoch_summary(&f.provider, &E);
    assert_eq!(s.count, 1);
    assert_eq!(s.weight_sum, 40 * USDC);
    assert_eq!(s.average_score, 80);
    assert!(!s.slashed);
}

#[test]
fn attest_rejects_bad_inputs() {
    let mut f = setup();
    let (_, cid) = buyer_with_paid(&mut f, 10 * USDC);
    assert_eq!(
        f.bond.try_attest(&cid, &101),
        Err(Ok(BondError::InvalidScore))
    );
    assert_eq!(
        f.bond.try_attest(&999, &50),
        Err(Ok(BondError::UnknownChannel))
    );

    f.bond.attest(&cid, &50);
    assert_eq!(
        f.bond.try_attest(&cid, &50),
        Err(Ok(BondError::DuplicateAttestation))
    );
}

#[test]
fn channel_with_no_spend_cannot_attest() {
    let mut f = setup();
    let (_, cid) = buyer_with_paid(&mut f, 0);
    assert_eq!(f.bond.try_attest(&cid, &0), Err(Ok(BondError::NoSpend)));
}

#[test]
fn channel_in_another_token_cannot_attest() {
    let mut f = setup();
    let other_admin = Address::generate(&f.env);
    let other = f
        .env
        .register_stellar_asset_contract_v2(other_admin)
        .address();
    let (_, cid) = buyer_with_paid_in(&mut f, 10 * USDC, &other);
    assert_eq!(f.bond.try_attest(&cid, &0), Err(Ok(BondError::WrongToken)));
}

#[test]
fn an_epoch_never_fills_up() {
    // Regression: epochs used to hold a list capped at 64 entries, so 64 cheap
    // attestations could lock real buyers out and block a slash. Totals now.
    let mut f = setup();
    funded(&f);
    for _ in 0..150 {
        let (_, cid) = buyer_with_paid(&mut f, MIN_ATTEST_SPEND);
        f.bond.attest(&cid, &90);
    }
    let (_, harmed) = buyer_with_paid(&mut f, 500 * USDC);
    f.bond.attest(&harmed, &0);
    let s = f.bond.epoch_summary(&f.provider, &E);
    assert_eq!(s.count, 151);
    assert_eq!(s.harmed_weight, 500 * USDC);
    next_epoch(&f);
    assert_eq!(f.bond.revoke_stake(&f.provider, &E), 200 * USDC);
    assert_eq!(f.bond.claim_quality_payout(&harmed), 200 * USDC);
}

#[test]
fn dust_channels_cannot_attest() {
    let mut f = setup();
    let (_, cid) = buyer_with_paid(&mut f, MIN_ATTEST_SPEND - 1);
    assert_eq!(
        f.bond.try_attest(&cid, &0),
        Err(Ok(BondError::SpendTooSmall))
    );
    let (_, ok) = buyer_with_paid(&mut f, MIN_ATTEST_SPEND);
    f.bond.attest(&ok, &0);
}

#[test]
fn a_provider_cannot_score_itself_through_its_own_channel() {
    let mut f = setup();
    let id = f.channels;
    f.channels += 1;
    f.chan.put(&Channel {
        id,
        funder: f.provider.clone(),
        recipient: f.provider.clone(),
        token: f.token.address.clone(),
        commitment_key: BytesN::from_array(&f.env, &[0u8; 32]),
        deposit: 100 * USDC,
        paid: 50 * USDC,
        deadline: EPOCH_START + 7 * 24 * 60 * 60,
        status: ChannelStatus::Open,
    });
    assert_eq!(f.bond.try_attest(&id, &100), Err(Ok(BondError::SelfAttest)));
}

#[test]
fn payouts_wait_for_the_slash_and_are_paid_once() {
    let mut f = setup();
    funded(&f);
    let (_, bad) = buyer_with_paid(&mut f, 10 * USDC);
    let (_, good) = buyer_with_paid(&mut f, USDC);
    f.bond.attest(&bad, &0);
    f.bond.attest(&good, &100);
    assert_eq!(
        f.bond.try_claim_quality_payout(&bad),
        Err(Ok(BondError::NotSlashed))
    );
    assert_eq!(
        f.bond.try_claim_quality_payout(&99),
        Err(Ok(BondError::NotAttested))
    );
    next_epoch(&f);
    f.bond.revoke_stake(&f.provider, &E);
    assert_eq!(
        f.bond.try_claim_quality_payout(&good),
        Err(Ok(BondError::NotHarmed))
    );
    assert_eq!(f.bond.claim_quality_payout(&bad), 10 * USDC);
    assert_eq!(
        f.bond.try_claim_quality_payout(&bad),
        Err(Ok(BondError::AlreadyPaid))
    );
    assert!(f.bond.get_attestation(&bad).paid_out);
}

// ---------- quality slashing ----------

#[test]
fn low_weighted_average_slashes_20_percent_pro_rata_to_harmed_buyers() {
    let mut f = setup();
    funded(&f);
    let (a, ca) = buyer_with_paid(&mut f, 300 * USDC);
    let (b, cb) = buyer_with_paid(&mut f, 100 * USDC);
    let (c, cc) = buyer_with_paid(&mut f, 200 * USDC);
    f.bond.attest(&ca, &20); // harmed
    f.bond.attest(&cb, &40); // harmed
    f.bond.attest(&cc, &90); // satisfied
                             // weighted: (30*20 + 10*40 + 20*90) / 60 = 46
    assert_eq!(f.bond.epoch_summary(&f.provider, &E).average_score, 46);

    let (a0, b0, c0) = (
        f.token.balance(&a),
        f.token.balance(&b),
        f.token.balance(&c),
    );
    next_epoch(&f);
    let paid = f.bond.revoke_stake(&f.provider, &E);
    assert_eq!(paid, 200 * USDC, "20% of a 1000 USDC bond");
    f.bond.claim_quality_payout(&ca);
    f.bond.claim_quality_payout(&cb);
    assert_eq!(
        f.bond.try_claim_quality_payout(&cc),
        Err(Ok(BondError::NotHarmed))
    );

    assert_eq!(f.token.balance(&a) - a0, 150 * USDC, "30/40 of the slash");
    assert_eq!(f.token.balance(&b) - b0, 50 * USDC, "10/40 of the slash");
    assert_eq!(f.token.balance(&c) - c0, 0, "satisfied buyer gets nothing");
    assert_eq!(f.bond.bond_of(&f.provider).total, 800 * USDC);
    assert_eq!(f.token.balance(&f.bond.address), 800 * USDC);
    assert!(f.bond.epoch_summary(&f.provider, &E).slashed);
}

#[test]
fn average_is_weighted_by_spend_not_a_headcount() {
    let mut f = setup();
    funded(&f);
    // Simple average of scores is 50, but the big spender is happy: 90 weighted.
    let (_, big) = buyer_with_paid(&mut f, 90 * USDC);
    let (_, small) = buyer_with_paid(&mut f, 10 * USDC);
    f.bond.attest(&big, &100);
    f.bond.attest(&small, &0);
    assert_eq!(f.bond.epoch_summary(&f.provider, &E).average_score, 90);
    next_epoch(&f);
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &E),
        Err(Ok(BondError::ThresholdNotBreached))
    );
}

#[test]
fn big_unhappy_spender_outweighs_many_small_happy_ones() {
    let mut f = setup();
    funded(&f);
    let (_, big) = buyer_with_paid(&mut f, 90 * USDC);
    f.bond.attest(&big, &0);
    for _ in 0..5 {
        let (_, c) = buyer_with_paid(&mut f, 2 * USDC);
        f.bond.attest(&c, &100);
    }
    next_epoch(&f);
    assert!(f.bond.revoke_stake(&f.provider, &E) > 0);
}

#[test]
fn threshold_boundary_is_exact() {
    // avg == 60 is fine, avg == 59 is slashed.
    let mut f = setup();
    funded(&f);
    let (_, c) = buyer_with_paid(&mut f, 10 * USDC);
    f.bond.attest(&c, &60);
    next_epoch(&f);
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &E),
        Err(Ok(BondError::ThresholdNotBreached))
    );

    let mut g = setup();
    funded(&g);
    let (_, c) = buyer_with_paid(&mut g, 500 * USDC);
    g.bond.attest(&c, &59);
    next_epoch(&g);
    assert_eq!(g.bond.revoke_stake(&g.provider, &E), 200 * USDC);
}

#[test]
fn revoke_before_epoch_end_or_twice_or_with_no_attestations_fails() {
    let mut f = setup();
    funded(&f);
    let (_, c) = buyer_with_paid(&mut f, 10 * USDC);
    f.bond.attest(&c, &0);

    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &E),
        Err(Ok(BondError::EpochNotEnded))
    );
    next_epoch(&f);
    f.bond.revoke_stake(&f.provider, &E);
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &E),
        Err(Ok(BondError::AlreadySlashed))
    );
    // an epoch with nothing attested
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &(E + 5)),
        Err(Ok(BondError::EpochNotEnded))
    );
    next_epoch(&f);
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &(E + 1)),
        Err(Ok(BondError::ThresholdNotBreached))
    );
}

#[test]
fn attestations_do_not_leak_across_epochs() {
    let mut f = setup();
    funded(&f);
    let (_, bad) = buyer_with_paid(&mut f, 10 * USDC);
    f.bond.attest(&bad, &0);
    next_epoch(&f);
    let (_, good) = buyer_with_paid(&mut f, 100 * USDC);
    f.bond.attest(&good, &100);
    // epoch E is judged on its own: still slashable although E+1 is great
    assert_eq!(
        f.bond.epoch_summary(&f.provider, &(E + 1)).average_score,
        100
    );
    next_epoch(&f);
    assert!(f.bond.revoke_stake(&f.provider, &E) > 0);
}

#[test]
fn rounding_dust_stays_in_the_bond() {
    let mut f = setup();
    funded(&f);
    let mut chans = soroban_sdk::vec![&f.env];
    for _ in 0..3 {
        let (_, c) = buyer_with_paid(&mut f, 70 * USDC);
        f.bond.attest(&c, &0);
        chans.push_back(c);
    }
    // Make the slash not divisible by 3: bond of 1000 USDC + 1 stroop -> 20% = 200 USDC + 0.
    f.bond.post_bond(&f.provider, &1);
    next_epoch(&f);
    let slash_wanted = (BOND + 1) * QUALITY_SLASH_BPS / BPS;
    let slashed = f.bond.revoke_stake(&f.provider, &E);
    assert_eq!(slashed, slash_wanted);
    let mut paid = 0;
    for c in chans.iter() {
        paid += f.bond.claim_quality_payout(&c);
    }
    let per = slash_wanted / 3;
    assert_eq!(paid, per * 3);
    assert!(paid <= slash_wanted);
    assert_eq!(f.bond.bond_of(&f.provider).total, BOND + 1 - slashed);
    assert_eq!(
        f.token.balance(&f.bond.address),
        BOND + 1 - paid,
        "no tokens leak: rounding dust stays in the contract"
    );
}

#[test]
fn money_is_conserved_through_a_slash() {
    let mut f = setup();
    funded(&f);
    let (a, ca) = buyer_with_paid(&mut f, 13 * USDC + 7);
    let (b, cb) = buyer_with_paid(&mut f, 29 * USDC + 3);
    f.bond.attest(&ca, &10);
    f.bond.attest(&cb, &30);
    let before = f.token.balance(&a) + f.token.balance(&b) + f.token.balance(&f.bond.address);
    next_epoch(&f);
    f.bond.revoke_stake(&f.provider, &E);
    f.bond.claim_quality_payout(&ca);
    f.bond.claim_quality_payout(&cb);
    let after = f.token.balance(&a) + f.token.balance(&b) + f.token.balance(&f.bond.address);
    assert_eq!(before, after);
}

#[test]
fn slash_is_capped_at_free_bond_and_waits_when_nothing_is_free() {
    let mut f = setup();
    funded(&f);
    wire_forward(&f);
    // Lock 900 of 1000: only 100 is free, 20% of total would be 200.
    f.bond.lock_for_forward(&f.provider, &1, &(900 * USDC));
    let (_, c) = buyer_with_paid(&mut f, 500 * USDC);
    f.bond.attest(&c, &0);
    next_epoch(&f);
    assert_eq!(f.bond.revoke_stake(&f.provider, &E), 100 * USDC);
    assert_eq!(
        f.bond.bond_of(&f.provider),
        BondAccount {
            total: 900 * USDC,
            locked: 900 * USDC
        }
    );

    // second provider-epoch with nothing free: errors but is not marked slashed
    let (_, c2) = buyer_with_paid(&mut f, 10 * USDC);
    f.bond.attest(&c2, &0);
    next_epoch(&f);
    assert_eq!(
        f.bond.try_revoke_stake(&f.provider, &(E + 1)),
        Err(Ok(BondError::InsufficientBond))
    );
    assert!(!f.bond.epoch_summary(&f.provider, &(E + 1)).slashed);
    f.bond.release_forward(&1);
    assert!(f.bond.revoke_stake(&f.provider, &(E + 1)) > 0);
}

// ---------- forward stake hooks ----------

#[test]
fn lock_reduces_free_bond_and_blocks_withdrawal() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    f.bond.lock_for_forward(&f.provider, &7, &(600 * USDC));
    assert_eq!(
        f.env.auths()[0].0,
        f.forward,
        "only the forward contract may lock"
    );
    assert_eq!(f.bond.free_of(&f.provider), 400 * USDC);
    assert_eq!(
        f.bond.get_lock(&7),
        LockEntry {
            provider: f.provider.clone(),
            amount: 600 * USDC
        }
    );
    assert_eq!(
        f.bond.try_withdraw_bond(&f.provider, &(401 * USDC)),
        Err(Ok(BondError::InsufficientBond))
    );
    f.bond.withdraw_bond(&f.provider, &(400 * USDC));
}

#[test]
fn lock_guards() {
    let f = setup();
    funded(&f);
    assert_eq!(
        f.bond.try_lock_for_forward(&f.provider, &1, &USDC),
        Err(Ok(BondError::ForwardNotSet))
    );
    wire_forward(&f);
    assert_eq!(
        f.bond.try_set_forward(&f.forward),
        Err(Ok(BondError::AlreadyConfigured))
    );
    assert_eq!(
        f.bond.try_lock_for_forward(&f.provider, &1, &0),
        Err(Ok(BondError::InvalidAmount))
    );
    assert_eq!(
        f.bond.try_lock_for_forward(&f.provider, &1, &(BOND + 1)),
        Err(Ok(BondError::InsufficientBond))
    );
    f.bond.lock_for_forward(&f.provider, &1, &USDC);
    assert_eq!(
        f.bond.try_lock_for_forward(&f.provider, &1, &USDC),
        Err(Ok(BondError::AlreadyLocked))
    );
    assert_eq!(f.bond.try_release_forward(&2), Err(Ok(BondError::NoLock)));
    assert_eq!(f.bond.try_get_lock(&2), Err(Ok(BondError::NoLock)));
    let _ = &f.admin;
}

#[test]
fn release_frees_the_stake() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    f.bond.lock_for_forward(&f.provider, &1, &(500 * USDC));
    f.bond.release_forward(&1);
    assert_eq!(f.bond.free_of(&f.provider), BOND);
    assert_eq!(f.bond.try_release_forward(&1), Err(Ok(BondError::NoLock)));
}

#[test]
fn slash_forward_pays_the_buyer_and_frees_the_rest() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    let buyer = Address::generate(&f.env);
    f.bond.lock_for_forward(&f.provider, &1, &(550 * USDC));

    // 50% missed-delivery schedule
    assert_eq!(
        f.bond.slash_forward(&1, &buyer, &5_000, &i128::MAX),
        275 * USDC
    );
    assert_eq!(f.token.balance(&buyer), 275 * USDC);
    assert_eq!(
        f.bond.bond_of(&f.provider),
        BondAccount {
            total: 725 * USDC,
            locked: 0
        }
    );
    assert_eq!(f.token.balance(&f.bond.address), 725 * USDC);
    assert_eq!(
        f.bond.try_slash_forward(&1, &buyer, &5_000, &i128::MAX),
        Err(Ok(BondError::NoLock))
    );
}

#[test]
fn slash_forward_fraud_takes_everything_locked() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    let buyer = Address::generate(&f.env);
    f.bond.lock_for_forward(&f.provider, &1, &(550 * USDC));
    assert_eq!(
        f.bond.slash_forward(&1, &buyer, &10_000, &i128::MAX),
        550 * USDC
    );
    assert_eq!(f.bond.bond_of(&f.provider).total, 450 * USDC);
}

#[test]
fn slash_forward_validates_bps() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    let buyer = Address::generate(&f.env);
    f.bond.lock_for_forward(&f.provider, &1, &(100 * USDC));
    assert_eq!(
        f.bond.try_slash_forward(&1, &buyer, &10_001, &0),
        Err(Ok(BondError::InvalidBps))
    );
    assert_eq!(
        f.bond.try_slash_forward(&1, &buyer, &-1, &0),
        Err(Ok(BondError::InvalidBps))
    );
    // zero slash is legal and frees the lock without paying
    assert_eq!(f.bond.slash_forward(&1, &buyer, &0, &0), 0);
    assert_eq!(f.bond.free_of(&f.provider), BOND);
}

#[test]
fn slash_forward_pays_the_buyer_only_what_it_paid_and_burns_the_rest() {
    let f = setup();
    funded(&f);
    wire_forward(&f);
    let buyer = Address::generate(&f.env);
    f.bond.lock_for_forward(&f.provider, &1, &(550 * USDC));
    // The buyer paid 40 USDC through the channel: that is all it can receive.
    assert_eq!(
        f.bond.slash_forward(&1, &buyer, &5_000, &(40 * USDC)),
        40 * USDC
    );
    assert_eq!(f.token.balance(&buyer), 40 * USDC);
    assert_eq!(f.bond.burned(), 235 * USDC);
    // The provider loses the full 275 either way.
    assert_eq!(f.bond.bond_of(&f.provider).total, 725 * USDC);
    // A buyer that never signed anything gets nothing.
    f.bond.lock_for_forward(&f.provider, &2, &(100 * USDC));
    assert_eq!(f.bond.slash_forward(&2, &buyer, &5_000, &0), 0);
    assert_eq!(f.bond.burned(), 285 * USDC);
}

#[test]
fn token_admin_helper_is_wired() {
    // guards the fixture: minting through the admin client reaches the same token
    let f = setup();
    let who = Address::generate(&f.env);
    f.token_admin.mint(&who, &5);
    assert_eq!(f.token.balance(&who), 5);
}

#[test]
fn a_dust_payment_cannot_drain_the_bond() {
    // Regression: the only attester of an epoch paid 1 stroop and scored 0.
    // The payout must never exceed what the unhappy buyers actually paid.
    let mut f = setup();
    funded(&f);
    let (_, dust) = buyer_with_paid(&mut f, 1);
    assert_eq!(
        f.bond.try_attest(&dust, &0),
        Err(Ok(BondError::SpendTooSmall))
    );
    // At the minimum spend the payout is still capped at what was paid.
    let (attacker, c) = buyer_with_paid(&mut f, MIN_ATTEST_SPEND);
    f.bond.attest(&c, &0);
    next_epoch(&f);
    let slashed = f.bond.revoke_stake(&f.provider, &E);
    assert!(slashed <= MIN_ATTEST_SPEND);
    f.bond.claim_quality_payout(&c);
    assert!(f.token.balance(&attacker) <= MIN_ATTEST_SPEND);
    assert!(f.bond.bond_of(&f.provider).total >= BOND - MIN_ATTEST_SPEND);
}
