//! Ampere `bond`: provider quality stake.
//!
//! Providers bond USDC. Buyers attest quality (0..=100) for a channel they
//! funded. If the spend-weighted average score of an epoch falls below
//! `THRESHOLD_SCORE`, 20% of the provider's free bond is slashed and set aside
//! for the buyers who scored the provider below the threshold, pro rata by
//! spend. The payout is capped at what those buyers paid the provider.
//!
//! Each epoch keeps running totals, never a list, so there is no cap on how
//! many buyers can attest and no way to fill an epoch with dust to block a
//! slash. Harmed buyers each pull their own share with `claim_quality_payout`.
//!
//! Trust model:
//! - An attestation is authorised by the channel funder's own `require_auth`;
//!   the channel (funder, recipient, token, paid) is read from the `channel`
//!   contract, never taken from a parameter.
//! - Each attestation is weighted by what the buyer actually paid the provider
//!   through that channel. A channel must have paid at least
//!   `MIN_ATTEST_SPEND` to attest, and a channel whose funder is the provider
//!   itself cannot attest. A provider can still fund other accounts to praise
//!   itself; that costs it real round trips but is not fully prevented.
//! - Forward stake that is slashed goes to the buyer only up to what the buyer
//!   actually paid through the forward's channel; the rest is burned (kept by
//!   this contract with no way out). The provider loses the full slash either
//!   way, and a buyer who refuses to sign gains nothing by it.
//! - Stake locked for a forward is out of reach of quality slashing; forwards
//!   are slashed by their own schedule via `slash_forward`.
//!
//! Money is i128 stroops. All arithmetic is checked.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, Env,
};

use ampere_shared::ChannelClient;

/// Average attestation score below this triggers a slash.
pub const THRESHOLD_SCORE: u32 = 60;
/// Slash share of the free bond when the threshold is breached: 20%.
pub const QUALITY_SLASH_BPS: i128 = 2_000;
pub const BPS: i128 = 10_000;
/// One attestation epoch, in ledger seconds (24h).
pub const EPOCH_SECS: u64 = 24 * 60 * 60;
/// Smallest spend that gives a channel a say: 0.1 USDC. Dust channels cannot attest.
pub const MIN_ATTEST_SPEND: i128 = 1_000_000;

const DAY_LEDGERS: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum BondError {
    InsufficientBond = 1,
    InvalidAmount = 2,
    InvalidScore = 3,
    DuplicateAttestation = 4,
    UnknownChannel = 5,
    WrongToken = 7,
    /// The channel has paid the provider nothing, so it carries no weight.
    NoSpend = 8,
    ThresholdNotBreached = 9,
    EpochNotEnded = 10,
    AlreadySlashed = 11,
    /// No longer returned: epochs keep running totals and never fill up.
    EpochFull = 12,
    AlreadyLocked = 13,
    NoLock = 14,
    ForwardNotSet = 15,
    AlreadyConfigured = 16,
    InvalidBps = 17,
    Overflow = 18,
    NotConfigured = 19,
    /// The channel's funder is the provider it would score.
    SelfAttest = 20,
    /// The channel paid less than `MIN_ATTEST_SPEND`.
    SpendTooSmall = 21,
    /// No attestation for this channel.
    NotAttested = 22,
    /// This attestation scored at or above the threshold, so it is owed nothing.
    NotHarmed = 23,
    /// The epoch has not been slashed (yet).
    NotSlashed = 24,
    AlreadyPaid = 25,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BondAccount {
    /// Everything the provider has deposited and not withdrawn or lost.
    pub total: i128,
    /// Part of `total` locked behind forwards.
    pub locked: i128,
}

/// One attestation, stored under its channel (one per channel, ever).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AttestEntry {
    pub provider: Address,
    pub funder: Address,
    pub channel_id: u64,
    pub epoch: u64,
    pub score: u32,
    /// Stroops the funder had paid the provider through the channel at attest time.
    pub weight: i128,
    /// Set once the funder's share of a quality slash has been paid.
    pub paid_out: bool,
}

/// Running totals for one provider-epoch. Constant size, however many attest.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EpochBook {
    pub count: u32,
    pub weight_sum: i128,
    /// sum(score * weight)
    pub weighted_score: i128,
    /// Weight of the attestations below the threshold.
    pub harmed_weight: i128,
    pub harmed_count: u32,
    /// Stroops taken from the bond for this epoch, owed to the harmed buyers.
    pub slash: i128,
    pub slashed: bool,
}

/// Read model for the UI and indexer.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EpochSummary {
    pub count: u32,
    pub weight_sum: i128,
    /// Floor of the spend-weighted average; 0 when there are no attestations.
    pub average_score: u32,
    pub harmed_weight: i128,
    pub slashed_amount: i128,
    pub slashed: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LockEntry {
    pub provider: Address,
    pub amount: i128,
}

#[contracttype]
enum DataKey {
    Admin,
    Token,
    Channel,
    Forward,
    Account(Address),
    Attested(u64),
    Epoch(Address, u64),
    Lock(u64),
    /// Forward stake slashed beyond what the buyer was owed. Never leaves the contract.
    Burned,
}

#[contractevent(topics = ["bond_posted"])]
pub struct BondPosted {
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub total: i128,
}

#[contractevent(topics = ["bond_withdrawn"])]
pub struct BondWithdrawn {
    #[topic]
    pub provider: Address,
    pub amount: i128,
    pub total: i128,
}

#[contractevent(topics = ["attested"])]
pub struct Attested {
    #[topic]
    pub provider: Address,
    pub channel_id: u64,
    pub funder: Address,
    pub score: u32,
    pub weight: i128,
    pub epoch: u64,
}

#[contractevent(topics = ["bond_slashed"])]
pub struct BondSlashed {
    #[topic]
    pub provider: Address,
    pub epoch: u64,
    pub average_score: u32,
    pub slashed: i128,
    pub payees: u32,
}

#[contractevent(topics = ["quality_payout"])]
pub struct QualityPayout {
    #[topic]
    pub provider: Address,
    pub channel_id: u64,
    pub funder: Address,
    pub amount: i128,
}

#[contractevent(topics = ["stake_locked"])]
pub struct StakeLocked {
    #[topic]
    pub forward_id: u64,
    pub provider: Address,
    pub amount: i128,
}

#[contractevent(topics = ["stake_released"])]
pub struct StakeReleased {
    #[topic]
    pub forward_id: u64,
    pub provider: Address,
    pub amount: i128,
}

#[contractevent(topics = ["forward_stake_slashed"])]
pub struct ForwardStakeSlashed {
    #[topic]
    pub forward_id: u64,
    pub provider: Address,
    pub to_buyer: i128,
    /// Slashed beyond what the buyer had paid: burned.
    pub burned: i128,
    pub returned_to_provider: i128,
}

#[contract]
pub struct BondContract;

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn token_addr(env: &Env) -> Result<Address, BondError> {
    bump_instance(env);
    env.storage()
        .instance()
        .get(&DataKey::Token)
        .ok_or(BondError::NotConfigured)
}

fn channel_addr(env: &Env) -> Result<Address, BondError> {
    bump_instance(env);
    env.storage()
        .instance()
        .get(&DataKey::Channel)
        .ok_or(BondError::NotConfigured)
}

fn load_account(env: &Env, provider: &Address) -> BondAccount {
    let key = DataKey::Account(provider.clone());
    match env.storage().persistent().get::<_, BondAccount>(&key) {
        Some(acc) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            acc
        }
        None => BondAccount {
            total: 0,
            locked: 0,
        },
    }
}

fn save_account(env: &Env, provider: &Address, acc: &BondAccount) {
    let key = DataKey::Account(provider.clone());
    env.storage().persistent().set(&key, acc);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn free_of(acc: &BondAccount) -> Result<i128, BondError> {
    acc.total.checked_sub(acc.locked).ok_or(BondError::Overflow)
}

fn load_book(env: &Env, provider: &Address, epoch: u64) -> EpochBook {
    let key = DataKey::Epoch(provider.clone(), epoch);
    match env.storage().persistent().get::<_, EpochBook>(&key) {
        Some(b) => {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            b
        }
        None => EpochBook {
            count: 0,
            weight_sum: 0,
            weighted_score: 0,
            harmed_weight: 0,
            harmed_count: 0,
            slash: 0,
            slashed: false,
        },
    }
}

fn save_book(env: &Env, provider: &Address, epoch: u64, book: &EpochBook) {
    let key = DataKey::Epoch(provider.clone(), epoch);
    env.storage().persistent().set(&key, book);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn epoch_at(ts: u64) -> u64 {
    ts / EPOCH_SECS
}

fn avg_floor(book: &EpochBook) -> u32 {
    if book.weight_sum <= 0 {
        return 0;
    }
    // weighted_score <= 100 * weight_sum, so the quotient is at most 100.
    u32::try_from(book.weighted_score / book.weight_sum).unwrap_or(0)
}

/// Only the configured forward contract may move locked stake.
fn require_forward(env: &Env) -> Result<(), BondError> {
    bump_instance(env);
    let fwd: Address = env
        .storage()
        .instance()
        .get(&DataKey::Forward)
        .ok_or(BondError::ForwardNotSet)?;
    fwd.require_auth();
    Ok(())
}

#[contractimpl]
impl BondContract {
    pub fn __constructor(env: Env, admin: Address, token: Address, channel: Address) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Channel, &channel);
    }

    /// Admin wires in the forward contract exactly once (the two contracts
    /// need each other's address, so one side is set after deployment).
    pub fn set_forward(env: Env, forward: Address) -> Result<(), BondError> {
        bump_instance(&env);
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(BondError::ForwardNotSet)?;
        admin.require_auth();
        if env.storage().instance().has(&DataKey::Forward) {
            return Err(BondError::AlreadyConfigured);
        }
        env.storage().instance().set(&DataKey::Forward, &forward);
        Ok(())
    }

    pub fn post_bond(env: Env, provider: Address, amount: i128) -> Result<i128, BondError> {
        provider.require_auth();
        if amount <= 0 {
            return Err(BondError::InvalidAmount);
        }
        let mut acc = load_account(&env, &provider);
        acc.total = acc.total.checked_add(amount).ok_or(BondError::Overflow)?;
        token::Client::new(&env, &token_addr(&env)?).transfer(
            &provider,
            env.current_contract_address(),
            &amount,
        );
        save_account(&env, &provider, &acc);
        BondPosted {
            provider,
            amount,
            total: acc.total,
        }
        .publish(&env);
        Ok(acc.total)
    }

    /// Withdraw unlocked bond.
    pub fn withdraw_bond(env: Env, provider: Address, amount: i128) -> Result<i128, BondError> {
        provider.require_auth();
        if amount <= 0 {
            return Err(BondError::InvalidAmount);
        }
        let mut acc = load_account(&env, &provider);
        if amount > free_of(&acc)? {
            return Err(BondError::InsufficientBond);
        }
        acc.total = acc.total.checked_sub(amount).ok_or(BondError::Overflow)?;
        save_account(&env, &provider, &acc);
        token::Client::new(&env, &token_addr(&env)?).transfer(
            &env.current_contract_address(),
            &provider,
            &amount,
        );
        BondWithdrawn {
            provider,
            amount,
            total: acc.total,
        }
        .publish(&env);
        Ok(acc.total)
    }

    /// The funder of `channel_id` scores the provider that channel paid.
    /// One attestation per channel, ever. Weight is the stroops the channel has paid.
    pub fn attest(env: Env, channel_id: u64, score: u32) -> Result<(), BondError> {
        if score > 100 {
            return Err(BondError::InvalidScore);
        }
        let channel = ChannelClient::new(&env, &channel_addr(&env)?)
            .try_get_channel(&channel_id)
            .ok()
            .and_then(|r| r.ok())
            .ok_or(BondError::UnknownChannel)?;
        channel.funder.require_auth();

        if channel.token != token_addr(&env)? {
            return Err(BondError::WrongToken);
        }
        if channel.funder == channel.recipient {
            return Err(BondError::SelfAttest);
        }
        if channel.paid <= 0 {
            return Err(BondError::NoSpend);
        }
        if channel.paid < MIN_ATTEST_SPEND {
            return Err(BondError::SpendTooSmall);
        }
        let akey = DataKey::Attested(channel_id);
        if env.storage().persistent().has(&akey) {
            return Err(BondError::DuplicateAttestation);
        }

        let provider = channel.recipient.clone();
        let epoch = epoch_at(env.ledger().timestamp());
        let mut book = load_book(&env, &provider, epoch);
        let contribution = channel
            .paid
            .checked_mul(i128::from(score))
            .ok_or(BondError::Overflow)?;
        book.count = book.count.checked_add(1).ok_or(BondError::Overflow)?;
        book.weight_sum = book
            .weight_sum
            .checked_add(channel.paid)
            .ok_or(BondError::Overflow)?;
        book.weighted_score = book
            .weighted_score
            .checked_add(contribution)
            .ok_or(BondError::Overflow)?;
        if score < THRESHOLD_SCORE {
            book.harmed_weight = book
                .harmed_weight
                .checked_add(channel.paid)
                .ok_or(BondError::Overflow)?;
            book.harmed_count = book
                .harmed_count
                .checked_add(1)
                .ok_or(BondError::Overflow)?;
        }
        save_book(&env, &provider, epoch, &book);
        env.storage().persistent().set(
            &akey,
            &AttestEntry {
                provider: provider.clone(),
                funder: channel.funder.clone(),
                channel_id,
                epoch,
                score,
                weight: channel.paid,
                paid_out: false,
            },
        );
        env.storage()
            .persistent()
            .extend_ttl(&akey, TTL_THRESHOLD, TTL_EXTEND_TO);

        Attested {
            provider,
            channel_id,
            funder: channel.funder,
            score,
            weight: channel.paid,
            epoch,
        }
        .publish(&env);
        Ok(())
    }

    /// Permissionless. Once an epoch has ended, if its spend-weighted average
    /// is below the threshold, take `QUALITY_SLASH_BPS` of the provider's bond
    /// (capped at what is free and at what the unhappy buyers paid) and hold it
    /// for those buyers to claim. Returns the amount slashed.
    pub fn revoke_stake(env: Env, provider: Address, epoch: u64) -> Result<i128, BondError> {
        if epoch >= epoch_at(env.ledger().timestamp()) {
            return Err(BondError::EpochNotEnded);
        }
        let mut book = load_book(&env, &provider, epoch);
        if book.slashed {
            return Err(BondError::AlreadySlashed);
        }
        // Exact test of avg < THRESHOLD without dividing: sum(score*w) < 60 * sum(w).
        let floor = i128::from(THRESHOLD_SCORE)
            .checked_mul(book.weight_sum)
            .ok_or(BondError::Overflow)?;
        if book.weight_sum <= 0 || book.weighted_score >= floor {
            return Err(BondError::ThresholdNotBreached);
        }

        let mut acc = load_account(&env, &provider);
        let free = free_of(&acc)?;
        let wanted = acc
            .total
            .checked_mul(QUALITY_SLASH_BPS)
            .ok_or(BondError::Overflow)?
            / BPS;
        // Never pay out more than the unhappy buyers paid the provider, otherwise
        // a dust payment plus a bad score would be a profitable way to drain a bond.
        let slash = wanted.min(free).min(book.harmed_weight);
        if slash <= 0 {
            return Err(BondError::InsufficientBond);
        }

        acc.total = acc.total.checked_sub(slash).ok_or(BondError::Overflow)?;
        save_account(&env, &provider, &acc);
        book.slash = slash;
        book.slashed = true;
        let avg = avg_floor(&book);
        save_book(&env, &provider, epoch, &book);

        BondSlashed {
            provider,
            epoch,
            average_score: avg,
            slashed: slash,
            payees: book.harmed_count,
        }
        .publish(&env);
        Ok(slash)
    }

    /// Permissionless. Pays a harmed buyer its share of a slashed epoch:
    /// `slash * weight / harmed_weight`, to the channel's funder. Once per channel.
    pub fn claim_quality_payout(env: Env, channel_id: u64) -> Result<i128, BondError> {
        let akey = DataKey::Attested(channel_id);
        let mut entry: AttestEntry = env
            .storage()
            .persistent()
            .get(&akey)
            .ok_or(BondError::NotAttested)?;
        if entry.score >= THRESHOLD_SCORE {
            return Err(BondError::NotHarmed);
        }
        if entry.paid_out {
            return Err(BondError::AlreadyPaid);
        }
        let book = load_book(&env, &entry.provider, entry.epoch);
        if !book.slashed || book.harmed_weight <= 0 {
            return Err(BondError::NotSlashed);
        }
        let share = book
            .slash
            .checked_mul(entry.weight)
            .ok_or(BondError::Overflow)?
            / book.harmed_weight;
        entry.paid_out = true;
        env.storage().persistent().set(&akey, &entry);
        if share > 0 {
            token::Client::new(&env, &token_addr(&env)?).transfer(
                &env.current_contract_address(),
                &entry.funder,
                &share,
            );
        }
        QualityPayout {
            provider: entry.provider,
            channel_id,
            funder: entry.funder,
            amount: share,
        }
        .publish(&env);
        Ok(share)
    }

    /// Forward contract only: earmark `amount` of the provider's free bond.
    pub fn lock_for_forward(
        env: Env,
        provider: Address,
        forward_id: u64,
        amount: i128,
    ) -> Result<(), BondError> {
        require_forward(&env)?;
        if amount <= 0 {
            return Err(BondError::InvalidAmount);
        }
        let lkey = DataKey::Lock(forward_id);
        if env.storage().persistent().has(&lkey) {
            return Err(BondError::AlreadyLocked);
        }
        let mut acc = load_account(&env, &provider);
        if amount > free_of(&acc)? {
            return Err(BondError::InsufficientBond);
        }
        acc.locked = acc.locked.checked_add(amount).ok_or(BondError::Overflow)?;
        save_account(&env, &provider, &acc);
        env.storage().persistent().set(
            &lkey,
            &LockEntry {
                provider: provider.clone(),
                amount,
            },
        );
        env.storage()
            .persistent()
            .extend_ttl(&lkey, TTL_THRESHOLD, TTL_EXTEND_TO);
        StakeLocked {
            forward_id,
            provider,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Forward contract only: delivery was fine, the stake is free again.
    pub fn release_forward(env: Env, forward_id: u64) -> Result<(), BondError> {
        require_forward(&env)?;
        let lkey = DataKey::Lock(forward_id);
        let lock: LockEntry = env
            .storage()
            .persistent()
            .get(&lkey)
            .ok_or(BondError::NoLock)?;
        let mut acc = load_account(&env, &lock.provider);
        acc.locked = acc
            .locked
            .checked_sub(lock.amount)
            .ok_or(BondError::Overflow)?;
        save_account(&env, &lock.provider, &acc);
        env.storage().persistent().remove(&lkey);
        StakeReleased {
            forward_id,
            provider: lock.provider,
            amount: lock.amount,
        }
        .publish(&env);
        Ok(())
    }

    /// Forward contract only: take `slash_bps` of the locked stake from the
    /// provider. The buyer receives it up to `buyer_cap` (what the buyer paid
    /// through the forward's channel); anything above that is burned. The rest
    /// of the stake becomes free again. Returns the amount paid to the buyer.
    pub fn slash_forward(
        env: Env,
        forward_id: u64,
        buyer: Address,
        slash_bps: i128,
        buyer_cap: i128,
    ) -> Result<i128, BondError> {
        require_forward(&env)?;
        if !(0..=BPS).contains(&slash_bps) {
            return Err(BondError::InvalidBps);
        }
        let lkey = DataKey::Lock(forward_id);
        let lock: LockEntry = env
            .storage()
            .persistent()
            .get(&lkey)
            .ok_or(BondError::NoLock)?;
        let slashed = lock
            .amount
            .checked_mul(slash_bps)
            .ok_or(BondError::Overflow)?
            / BPS;
        let to_buyer = slashed.min(buyer_cap.max(0));
        let burned = slashed.checked_sub(to_buyer).ok_or(BondError::Overflow)?;
        let kept = lock
            .amount
            .checked_sub(slashed)
            .ok_or(BondError::Overflow)?;

        let mut acc = load_account(&env, &lock.provider);
        acc.locked = acc
            .locked
            .checked_sub(lock.amount)
            .ok_or(BondError::Overflow)?;
        acc.total = acc.total.checked_sub(slashed).ok_or(BondError::Overflow)?;
        save_account(&env, &lock.provider, &acc);
        env.storage().persistent().remove(&lkey);
        if burned > 0 {
            let total: i128 = env.storage().instance().get(&DataKey::Burned).unwrap_or(0);
            let total = total.checked_add(burned).ok_or(BondError::Overflow)?;
            env.storage().instance().set(&DataKey::Burned, &total);
        }

        if to_buyer > 0 {
            token::Client::new(&env, &token_addr(&env)?).transfer(
                &env.current_contract_address(),
                &buyer,
                &to_buyer,
            );
        }
        ForwardStakeSlashed {
            forward_id,
            provider: lock.provider,
            to_buyer,
            burned,
            returned_to_provider: kept,
        }
        .publish(&env);
        Ok(to_buyer)
    }

    // ----- views -----

    pub fn bond_of(env: Env, provider: Address) -> BondAccount {
        load_account(&env, &provider)
    }

    pub fn free_of(env: Env, provider: Address) -> Result<i128, BondError> {
        free_of(&load_account(&env, &provider))
    }

    pub fn current_epoch(env: Env) -> u64 {
        epoch_at(env.ledger().timestamp())
    }

    pub fn epoch_summary(env: Env, provider: Address, epoch: u64) -> EpochSummary {
        let book = load_book(&env, &provider, epoch);
        EpochSummary {
            count: book.count,
            weight_sum: book.weight_sum,
            average_score: avg_floor(&book),
            harmed_weight: book.harmed_weight,
            slashed_amount: book.slash,
            slashed: book.slashed,
        }
    }

    pub fn get_attestation(env: Env, channel_id: u64) -> Result<AttestEntry, BondError> {
        env.storage()
            .persistent()
            .get(&DataKey::Attested(channel_id))
            .ok_or(BondError::NotAttested)
    }

    /// Total forward stake burned so far (slashed beyond what buyers had paid).
    pub fn burned(env: Env) -> i128 {
        env.storage().instance().get(&DataKey::Burned).unwrap_or(0)
    }

    pub fn get_lock(env: Env, forward_id: u64) -> Result<LockEntry, BondError> {
        env.storage()
            .persistent()
            .get(&DataKey::Lock(forward_id))
            .ok_or(BondError::NoLock)
    }
}

#[cfg(test)]
mod test;
