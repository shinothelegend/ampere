#![cfg(test)]

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    Address, BytesN, Env,
};

const DEPOSIT: i128 = 100_0000000; // 100 USDC, 7 decimals
const T0: u64 = 1_000_000;

struct Fixture<'a> {
    env: Env,
    client: ChannelContractClient<'a>,
    token: TokenClient<'a>,
    funder: Address,
    recipient: Address,
    key: SigningKey,
}

fn setup<'a>() -> Fixture<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = T0);

    let admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(admin);
    let token_addr = sac.address();
    let funder = Address::generate(&env);
    let recipient = Address::generate(&env);
    StellarAssetClient::new(&env, &token_addr).mint(&funder, &(DEPOSIT * 10));

    let contract_id = env.register(ChannelContract, ());
    let client = ChannelContractClient::new(&env, &contract_id);
    let token = TokenClient::new(&env, &token_addr);
    let key = SigningKey::from_bytes(&[7u8; 32]);
    Fixture {
        env,
        client,
        token,
        funder,
        recipient,
        key,
    }
}

fn pubkey(f: &Fixture, key: &SigningKey) -> BytesN<32> {
    BytesN::from_array(&f.env, key.verifying_key().as_bytes())
}

fn open(f: &Fixture) -> u64 {
    f.client.open(
        &f.funder,
        &f.recipient,
        &f.token.address,
        &pubkey(f, &f.key),
        &DEPOSIT,
        &(T0 + CLAIM_WINDOW_SECS),
    )
}

/// Funder-side: ask the contract for the hash, sign it with `key`.
fn sign(f: &Fixture, key: &SigningKey, id: u64, spent: i128, nonce: u64, ms: u64) -> BytesN<64> {
    let hash = f.client.commitment_hash(&id, &spent, &nonce, &ms);
    let sig = key.sign(&hash.to_array());
    BytesN::from_array(&f.env, &sig.to_bytes())
}

fn claim(f: &Fixture, id: u64, spent: i128, nonce: u64, ms: u64) -> ClaimRecord {
    let sig = sign(f, &f.key, id, spent, nonce, ms);
    f.client.claim(&id, &spent, &nonce, &ms, &sig)
}

// ---------- happy paths ----------

#[test]
fn open_escrows_deposit_and_sets_deadline() {
    let f = setup();
    let id = open(&f);
    assert_eq!(id, 0);
    assert_eq!(f.token.balance(&f.funder), DEPOSIT * 9);
    assert_eq!(f.token.balance(&f.client.address), DEPOSIT);
    let ch = f.client.get_channel(&id);
    assert_eq!(ch.deposit, DEPOSIT);
    assert_eq!(ch.paid, 0);
    assert_eq!(ch.deadline, T0 + CLAIM_WINDOW_SECS);
    assert_eq!(ch.status, ChannelStatus::Open);
    assert_eq!(open(&f), 1, "ids increment");
}

#[test]
fn claim_then_close_pays_spent_and_refunds_remainder() {
    let f = setup();
    let id = open(&f);
    let spent = 37_5000000;
    let rec = claim(&f, id, spent, 1, 1_700_000_000_123);
    assert_eq!(rec.spent, spent);
    assert_eq!(rec.epoch_ms, 1_700_000_000_123);
    assert_eq!(f.token.balance(&f.recipient), spent);

    let refund = f.client.close(&id);
    assert_eq!(refund, DEPOSIT - spent);
    assert_eq!(f.token.balance(&f.funder), DEPOSIT * 9 + (DEPOSIT - spent));
    assert_eq!(f.token.balance(&f.client.address), 0);
    assert_eq!(f.client.get_channel(&id).status, ChannelStatus::Closed);
    assert_eq!(f.client.get_claim(&id), rec);
}

#[test]
fn incremental_claims_pay_only_the_delta() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 10_0000000, 1, 1000);
    assert_eq!(f.token.balance(&f.recipient), 10_0000000);
    claim(&f, id, 25_0000000, 5, 2000);
    assert_eq!(f.token.balance(&f.recipient), 25_0000000);
    // equal spent with a higher nonce is allowed (no new money moves)
    claim(&f, id, 25_0000000, 6, 3000);
    assert_eq!(f.token.balance(&f.recipient), 25_0000000);
    assert_eq!(f.client.get_channel(&id).paid, 25_0000000);
    assert_eq!(f.client.get_claim(&id).nonce, 6);
}

#[test]
fn claim_full_deposit_leaves_nothing_to_refund() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, DEPOSIT, 1, 1);
    assert_eq!(f.client.close(&id), 0);
    assert_eq!(f.token.balance(&f.recipient), DEPOSIT);
}

#[test]
fn claim_requires_recipient_auth() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 1_0000000, 1, 1);
    let auths = f.env.auths();
    assert_eq!(auths[0].0, f.recipient);
}

#[test]
fn commitment_hash_is_bound_to_every_field() {
    let f = setup();
    let base = f.client.commitment_hash(&0, &100, &1, &5);
    assert_ne!(base, f.client.commitment_hash(&1, &100, &1, &5));
    assert_ne!(base, f.client.commitment_hash(&0, &101, &1, &5));
    assert_ne!(base, f.client.commitment_hash(&0, &100, &2, &5));
    assert_ne!(base, f.client.commitment_hash(&0, &100, &1, &6));
    // other contract instance => other hash
    let other = ChannelContractClient::new(&f.env, &f.env.register(ChannelContract, ()));
    assert_ne!(base, other.commitment_hash(&0, &100, &1, &5));
}

// ---------- replay and ordering ----------

#[test]
fn replaying_the_same_state_fails() {
    let f = setup();
    let id = open(&f);
    let sig = sign(&f, &f.key, id, 10_0000000, 1, 1000);
    f.client.claim(&id, &10_0000000, &1, &1000, &sig);
    let again = f.client.try_claim(&id, &10_0000000, &1, &1000, &sig);
    assert_eq!(again, Err(Ok(ChannelError::StaleNonce)));
    assert_eq!(
        f.token.balance(&f.recipient),
        10_0000000,
        "no double payment"
    );
}

#[test]
fn lower_nonce_after_higher_nonce_fails() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 10_0000000, 5, 1000);
    let sig = sign(&f, &f.key, id, 20_0000000, 4, 1000);
    assert_eq!(
        f.client.try_claim(&id, &20_0000000, &4, &1000, &sig),
        Err(Ok(ChannelError::StaleNonce))
    );
}

#[test]
fn lower_spent_with_higher_nonce_fails() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 30_0000000, 1, 1000);
    let sig = sign(&f, &f.key, id, 20_0000000, 2, 2000);
    assert_eq!(
        f.client.try_claim(&id, &20_0000000, &2, &2000, &sig),
        Err(Ok(ChannelError::NonMonotonicSpent))
    );
}

#[test]
fn nonce_zero_is_rejected_on_first_claim() {
    let f = setup();
    let id = open(&f);
    let sig = sign(&f, &f.key, id, 1_0000000, 0, 1);
    assert_eq!(
        f.client.try_claim(&id, &1_0000000, &0, &1, &sig),
        Err(Ok(ChannelError::StaleNonce))
    );
}

#[test]
fn overdraw_is_rejected() {
    let f = setup();
    let id = open(&f);
    let sig = sign(&f, &f.key, id, DEPOSIT + 1, 1, 1);
    assert_eq!(
        f.client.try_claim(&id, &(DEPOSIT + 1), &1, &1, &sig),
        Err(Ok(ChannelError::Overdrawn))
    );
}

#[test]
fn negative_spent_is_rejected() {
    let f = setup();
    let id = open(&f);
    let sig = sign(&f, &f.key, id, -1, 1, 1);
    assert_eq!(
        f.client.try_claim(&id, &-1, &1, &1, &sig),
        Err(Ok(ChannelError::InvalidAmount))
    );
}

// ---------- signature forgery (the host traps; the whole tx aborts) ----------

#[test]
#[should_panic(expected = "Crypto")]
fn wrong_key_signature_traps() {
    let f = setup();
    let id = open(&f);
    let attacker = SigningKey::from_bytes(&[9u8; 32]);
    let sig = sign(&f, &attacker, id, 50_0000000, 1, 1);
    f.client.claim(&id, &50_0000000, &1, &1, &sig);
}

#[test]
#[should_panic(expected = "Crypto")]
fn tampered_spent_traps() {
    let f = setup();
    let id = open(&f);
    // funder signed 10, recipient tries to claim 90 with that signature
    let sig = sign(&f, &f.key, id, 10_0000000, 1, 1);
    f.client.claim(&id, &90_0000000, &1, &1, &sig);
}

#[test]
#[should_panic(expected = "Crypto")]
fn tampered_epoch_ms_traps() {
    let f = setup();
    let id = open(&f);
    let sig = sign(&f, &f.key, id, 10_0000000, 1, 1000);
    f.client.claim(&id, &10_0000000, &1, &9999, &sig);
}

#[test]
#[should_panic(expected = "Crypto")]
fn signature_for_another_channel_traps() {
    let f = setup();
    let a = open(&f);
    let b = open(&f); // same commitment key on both channels
    let sig_for_a = sign(&f, &f.key, a, 10_0000000, 1, 1);
    f.client.claim(&b, &10_0000000, &1, &1, &sig_for_a);
}

// ---------- lifecycle guards ----------

#[test]
fn claim_after_deadline_fails() {
    let f = setup();
    let id = open(&f);
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS + 1);
    let sig = sign(&f, &f.key, id, 1_0000000, 1, 1);
    assert_eq!(
        f.client.try_claim(&id, &1_0000000, &1, &1, &sig),
        Err(Ok(ChannelError::DeadlinePassed))
    );
}

#[test]
fn claim_at_exact_deadline_succeeds() {
    let f = setup();
    let id = open(&f);
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS);
    claim(&f, id, 1_0000000, 1, 1);
}

#[test]
fn claim_after_close_fails() {
    let f = setup();
    let id = open(&f);
    f.client.close(&id);
    let sig = sign(&f, &f.key, id, 1_0000000, 1, 1);
    assert_eq!(
        f.client.try_claim(&id, &1_0000000, &1, &1, &sig),
        Err(Ok(ChannelError::NotOpen))
    );
}

#[test]
fn double_close_fails() {
    let f = setup();
    let id = open(&f);
    f.client.close(&id);
    assert_eq!(f.client.try_close(&id), Err(Ok(ChannelError::NotOpen)));
}

#[test]
fn refund_before_deadline_fails() {
    let f = setup();
    let id = open(&f);
    assert_eq!(
        f.client.try_timeout_refund(&id),
        Err(Ok(ChannelError::DeadlineNotReached))
    );
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS);
    assert_eq!(
        f.client.try_timeout_refund(&id),
        Err(Ok(ChannelError::DeadlineNotReached)),
        "deadline itself is still claimable"
    );
}

#[test]
fn refund_after_deadline_returns_full_deposit_once() {
    let f = setup();
    let id = open(&f);
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS + 1);
    assert_eq!(f.client.timeout_refund(&id), DEPOSIT);
    assert_eq!(f.token.balance(&f.funder), DEPOSIT * 10);
    assert_eq!(f.client.get_channel(&id).status, ChannelStatus::Refunded);
    assert_eq!(
        f.client.try_timeout_refund(&id),
        Err(Ok(ChannelError::NotOpen))
    );
}

#[test]
fn refund_after_partial_claim_returns_only_the_remainder() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 40_0000000, 1, 1);
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS + 1);
    assert_eq!(f.client.timeout_refund(&id), DEPOSIT - 40_0000000);
    assert_eq!(f.token.balance(&f.recipient), 40_0000000);
    assert_eq!(f.token.balance(&f.client.address), 0);
}

#[test]
fn open_rejects_non_positive_amounts() {
    let f = setup();
    for amt in [0i128, -5] {
        let r = f.client.try_open(
            &f.funder,
            &f.recipient,
            &f.token.address,
            &pubkey(&f, &f.key),
            &amt,
            &(T0 + CLAIM_WINDOW_SECS),
        );
        assert_eq!(r, Err(Ok(ChannelError::InvalidAmount)));
    }
}

#[test]
fn shared_error_code_matches_the_enum() {
    assert_eq!(
        ChannelError::NoClaim as u32,
        ampere_shared::CHANNEL_ERR_NO_CLAIM
    );
}

#[test]
fn open_validates_the_deadline() {
    let f = setup();
    let try_with = |deadline: u64| {
        f.client.try_open(
            &f.funder,
            &f.recipient,
            &f.token.address,
            &pubkey(&f, &f.key),
            &DEPOSIT,
            &deadline,
        )
    };
    assert_eq!(
        try_with(T0),
        Err(Ok(ChannelError::InvalidDeadline)),
        "now is not the future"
    );
    assert_eq!(try_with(T0 - 1), Err(Ok(ChannelError::InvalidDeadline)));
    assert_eq!(
        try_with(T0 + MAX_CLAIM_WINDOW_SECS + 1),
        Err(Ok(ChannelError::InvalidDeadline))
    );
    assert!(try_with(T0 + 1).is_ok());
    assert!(try_with(T0 + MAX_CLAIM_WINDOW_SECS).is_ok());
    assert_eq!(
        f.token.balance(&f.funder),
        DEPOSIT * 8,
        "failed opens escrow nothing"
    );
}

#[test]
fn custom_deadline_governs_claims_and_refunds() {
    let f = setup();
    let deadline = T0 + 3_600;
    let id = f.client.open(
        &f.funder,
        &f.recipient,
        &f.token.address,
        &pubkey(&f, &f.key),
        &DEPOSIT,
        &deadline,
    );
    assert_eq!(f.client.get_channel(&id).deadline, deadline);
    // a claim at the deadline lands; the refund only opens strictly after it
    f.env.ledger().with_mut(|l| l.timestamp = deadline);
    claim(&f, id, 10_0000000, 1, 1);
    assert_eq!(
        f.client.try_timeout_refund(&id),
        Err(Ok(ChannelError::DeadlineNotReached))
    );
    f.env.ledger().with_mut(|l| l.timestamp = deadline + 1);
    let sig = sign(&f, &f.key, id, 20_0000000, 2, 1);
    assert_eq!(
        f.client.try_claim(&id, &20_0000000, &2, &1, &sig),
        Err(Ok(ChannelError::DeadlinePassed))
    );
    assert_eq!(f.client.timeout_refund(&id), DEPOSIT - 10_0000000);
}

#[test]
fn unknown_channel_and_missing_claim() {
    let f = setup();
    assert_eq!(
        f.client.try_get_channel(&42),
        Err(Ok(ChannelError::ChannelNotFound))
    );
    let id = open(&f);
    assert_eq!(f.client.try_get_claim(&id), Err(Ok(ChannelError::NoClaim)));
    assert_eq!(
        f.client.try_close(&99),
        Err(Ok(ChannelError::ChannelNotFound))
    );
}

#[test]
fn money_is_conserved_across_a_full_lifecycle() {
    let f = setup();
    let id = open(&f);
    claim(&f, id, 12_3456789, 3, 1);
    claim(&f, id, 55_5555555, 9, 2);
    f.client.close(&id);
    let total = f.token.balance(&f.funder)
        + f.token.balance(&f.recipient)
        + f.token.balance(&f.client.address);
    assert_eq!(total, DEPOSIT * 10);
    assert_eq!(f.token.balance(&f.recipient), 55_5555555);
}

// ---------- keepers ----------

#[test]
fn keeper_claims_need_the_recipient_to_offer_a_bounty() {
    let f = setup();
    let id = open(&f);
    let keeper = Address::generate(&f.env);
    let sig = sign(&f, &f.key, id, 1_000_000, 1, 1);
    let r = f
        .client
        .try_claim_for(&keeper, &id, &1_000_000, &1, &1, &sig);
    assert_eq!(r, Err(Ok(ChannelError::KeeperNotEnabled)));
    assert_eq!(f.token.balance(&keeper), 0);
}

#[test]
fn keeper_earns_the_bounty_and_the_recipient_gets_the_rest() {
    let f = setup();
    let id = open(&f);
    f.client.set_keeper_bounty(&f.recipient, &100); // 1%
    assert_eq!(f.client.keeper_bounty(&f.recipient), 100);
    let keeper = Address::generate(&f.env);
    let sig = sign(&f, &f.key, id, 10_000_000, 1, 1);
    let rec = f.client.claim_for(&keeper, &id, &10_000_000, &1, &1, &sig);
    assert_eq!(rec.spent, 10_000_000);
    assert_eq!(f.token.balance(&keeper), 100_000);
    assert_eq!(f.token.balance(&f.recipient), 9_900_000);
    assert_eq!(f.client.get_channel(&id).paid, 10_000_000);
}

#[test]
fn a_keeper_cannot_replay_or_overdraw() {
    let f = setup();
    let id = open(&f);
    f.client.set_keeper_bounty(&f.recipient, &500);
    let keeper = Address::generate(&f.env);
    let sig = sign(&f, &f.key, id, 1_000, 1, 1);
    f.client.claim_for(&keeper, &id, &1_000, &1, &1, &sig);
    assert_eq!(
        f.client.try_claim_for(&keeper, &id, &1_000, &1, &1, &sig),
        Err(Ok(ChannelError::StaleNonce))
    );
    let over = sign(&f, &f.key, id, DEPOSIT + 1, 2, 2);
    assert_eq!(
        f.client
            .try_claim_for(&keeper, &id, &(DEPOSIT + 1), &2, &2, &over),
        Err(Ok(ChannelError::Overdrawn))
    );
}

#[test]
fn keeper_bounty_is_capped_at_five_percent() {
    let f = setup();
    assert_eq!(
        f.client
            .try_set_keeper_bounty(&f.recipient, &(MAX_KEEPER_BPS + 1)),
        Err(Ok(ChannelError::InvalidBounty))
    );
    f.client.set_keeper_bounty(&f.recipient, &MAX_KEEPER_BPS);
}

#[test]
fn keepers_cannot_claim_after_the_deadline() {
    let f = setup();
    let id = open(&f);
    f.client.set_keeper_bounty(&f.recipient, &100);
    let keeper = Address::generate(&f.env);
    let sig = sign(&f, &f.key, id, 1_000, 1, 1);
    f.env
        .ledger()
        .with_mut(|l| l.timestamp = T0 + CLAIM_WINDOW_SECS + 1);
    assert_eq!(
        f.client.try_claim_for(&keeper, &id, &1_000, &1, &1, &sig),
        Err(Ok(ChannelError::DeadlinePassed))
    );
}
