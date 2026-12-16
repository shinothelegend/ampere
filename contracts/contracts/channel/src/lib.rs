//! Ampere `channel`: metered one-way payment channels.
//!
//! One contract hosts many channels (keyed by `channel_id`) so that `forward`
//! can read a channel's recorded claim directly instead of trusting a parameter.
//! The commitment scheme follows the MPP one-way channel: the funder signs
//! cumulative commitments with a dedicated ed25519 commitment key and the
//! recipient settles the highest one on-chain.
//!
//! Lifecycle:
//! - `open`: funder escrows the deposit; claim deadline is 7 days out.
//! - `claim`: recipient submits a signed cumulative state. Pays only the delta
//!   over what was already claimed, so `nonce` and `spent` must strictly /
//!   weakly increase. The channel stays open for further claims.
//! - `claim_for`: anyone (a keeper) submits the same signed state on the
//!   recipient's behalf and earns the bounty the recipient opted into with
//!   `set_keeper_bounty` (at most 5%). The recipient is paid the rest, so a
//!   provider that goes offline is still paid before the deadline.
//! - `close`: recipient finalizes; the unspent remainder returns to the funder.
//! - `timeout_refund`: after the deadline the funder reclaims whatever has not
//!   been claimed.
//!
//! Time: Soroban exposes ledger time in whole seconds (`ledger().timestamp()`),
//! so deadlines are in seconds. `epoch_ms` is a wall-clock value signed inside
//! each commitment by the funder; it is evidence for delivery windows, not a
//! consensus clock.
//!
//! A bad signature traps inside the host (`ed25519_verify` panics); that is the
//! SDK's behaviour and it aborts the whole transaction.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, xdr::ToXdr, Address,
    Bytes, BytesN, Env,
};

pub use ampere_shared::{Channel, ChannelStatus, ClaimRecord};

/// Default claim window clients should use for ad-hoc channels: 7 days, in ledger seconds.
pub const CLAIM_WINDOW_SECS: u64 = 7 * 24 * 60 * 60;
/// Longest deadline `open` accepts: 365 days. `forward` sets the deadline to the
/// delivery epoch so claims stop exactly when delivery ends.
pub const MAX_CLAIM_WINDOW_SECS: u64 = 365 * 24 * 60 * 60;
/// Largest keeper bounty a recipient may offer: 5% of each claimed delta.
pub const MAX_KEEPER_BPS: u32 = 500;
pub const BPS: i128 = 10_000;

/// Domain separator for the signed commitment preimage.
const DOMAIN: &[u8] = b"AMPERE-CHANNEL-V1";

// TTL model: ~5s ledgers. Keep entries alive for ~30 days, refresh when under ~15 days.
const DAY_LEDGERS: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ChannelError {
    ChannelNotFound = 1,
    InvalidAmount = 2,
    NotOpen = 3,
    /// `spent` exceeds the deposit.
    Overdrawn = 4,
    /// Nonce is not strictly greater than the last claimed nonce (replay).
    StaleNonce = 5,
    /// `spent` is lower than a previously claimed value.
    NonMonotonicSpent = 6,
    DeadlinePassed = 7,
    DeadlineNotReached = 8,
    NoClaim = 9,
    Overflow = 10,
    /// Deadline is not in the future or is beyond `MAX_CLAIM_WINDOW_SECS`.
    InvalidDeadline = 11,
    /// The recipient has not offered keepers a bounty, so only it may claim.
    KeeperNotEnabled = 12,
    /// Bounty above `MAX_KEEPER_BPS`.
    InvalidBounty = 13,
}

#[contracttype]
enum DataKey {
    NextId,
    Channel(u64),
    Claim(u64),
    KeeperBps(Address),
}

#[contractevent(topics = ["channel_opened"])]
pub struct ChannelOpened {
    #[topic]
    pub channel_id: u64,
    pub funder: Address,
    pub recipient: Address,
    pub deposit: i128,
    pub deadline: u64,
}

#[contractevent(topics = ["channel_claimed"])]
pub struct ChannelClaimed {
    #[topic]
    pub channel_id: u64,
    pub spent: i128,
    pub paid_now: i128,
    pub nonce: u64,
    pub epoch_ms: u64,
    pub state_hash: BytesN<32>,
}

#[contractevent(topics = ["keeper_paid"])]
pub struct KeeperPaid {
    #[topic]
    pub channel_id: u64,
    pub keeper: Address,
    pub bounty: i128,
}

#[contractevent(topics = ["keeper_bounty_set"])]
pub struct KeeperBountySet {
    #[topic]
    pub recipient: Address,
    pub bps: u32,
}

#[contractevent(topics = ["channel_closed"])]
pub struct ChannelClosed {
    #[topic]
    pub channel_id: u64,
    pub total_paid: i128,
    pub refunded: i128,
}

#[contractevent(topics = ["channel_refunded"])]
pub struct ChannelRefunded {
    #[topic]
    pub channel_id: u64,
    pub refunded: i128,
}

#[contract]
pub struct ChannelContract;

fn load_channel(env: &Env, id: u64) -> Result<Channel, ChannelError> {
    let key = DataKey::Channel(id);
    let ch: Channel = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(ChannelError::ChannelNotFound)?;
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(ch)
}

fn save_channel(env: &Env, ch: &Channel) {
    let key = DataKey::Channel(ch.id);
    env.storage().persistent().set(&key, ch);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn load_claim(env: &Env, id: u64) -> Option<ClaimRecord> {
    let key = DataKey::Claim(id);
    let rec: Option<ClaimRecord> = env.storage().persistent().get(&key);
    if rec.is_some() {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    rec
}

/// Commitment hash a funder signs: sha256 over
/// domain || contract address (XDR) || channel_id || spent || nonce || epoch_ms,
/// all integers big-endian.
fn commitment_preimage_hash(
    env: &Env,
    channel_id: u64,
    spent: i128,
    nonce: u64,
    epoch_ms: u64,
) -> BytesN<32> {
    let mut msg = Bytes::from_slice(env, DOMAIN);
    msg.append(&env.current_contract_address().to_xdr(env));
    msg.extend_from_array(&channel_id.to_be_bytes());
    msg.extend_from_array(&spent.to_be_bytes());
    msg.extend_from_array(&nonce.to_be_bytes());
    msg.extend_from_array(&epoch_ms.to_be_bytes());
    env.crypto().sha256(&msg).to_bytes()
}

/// The checks and payment shared by `claim` and `claim_for`.
fn settle_state(
    env: &Env,
    channel_id: u64,
    spent: i128,
    nonce: u64,
    epoch_ms: u64,
    signature: BytesN<64>,
    keeper: Option<Address>,
) -> Result<ClaimRecord, ChannelError> {
    let mut ch = load_channel(env, channel_id)?;
    if keeper.is_none() {
        ch.recipient.require_auth();
    }

    if ch.status != ChannelStatus::Open {
        return Err(ChannelError::NotOpen);
    }
    let now = env.ledger().timestamp();
    if now > ch.deadline {
        return Err(ChannelError::DeadlinePassed);
    }
    if spent < 0 {
        return Err(ChannelError::InvalidAmount);
    }
    if spent > ch.deposit {
        return Err(ChannelError::Overdrawn);
    }
    if spent < ch.paid {
        return Err(ChannelError::NonMonotonicSpent);
    }
    if let Some(prev) = load_claim(env, channel_id) {
        if nonce <= prev.nonce {
            return Err(ChannelError::StaleNonce);
        }
    } else if nonce == 0 {
        // First claim must carry nonce >= 1 so a zeroed state can never be replayed.
        return Err(ChannelError::StaleNonce);
    }

    let state_hash = commitment_preimage_hash(env, channel_id, spent, nonce, epoch_ms);
    env.crypto()
        .ed25519_verify(&ch.commitment_key, &Bytes::from(&state_hash), &signature);

    let delta = spent.checked_sub(ch.paid).ok_or(ChannelError::Overflow)?;
    let mut bounty: i128 = 0;
    if let Some(k) = &keeper {
        let bps: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::KeeperBps(ch.recipient.clone()))
            .unwrap_or(0u32);
        if bps == 0 {
            return Err(ChannelError::KeeperNotEnabled);
        }
        bounty = delta
            .checked_mul(i128::from(bps))
            .ok_or(ChannelError::Overflow)?
            / BPS;
        if bounty > 0 {
            token::Client::new(env, &ch.token).transfer(
                &env.current_contract_address(),
                k,
                &bounty,
            );
        }
    }
    let to_recipient = delta.checked_sub(bounty).ok_or(ChannelError::Overflow)?;
    if to_recipient > 0 {
        token::Client::new(env, &ch.token).transfer(
            &env.current_contract_address(),
            &ch.recipient,
            &to_recipient,
        );
    }
    ch.paid = spent;
    save_channel(env, &ch);

    let record = ClaimRecord {
        channel_id,
        spent,
        nonce,
        epoch_ms,
        state_hash: state_hash.clone(),
        claimed_at: now,
    };
    let ckey = DataKey::Claim(channel_id);
    env.storage().persistent().set(&ckey, &record);
    env.storage()
        .persistent()
        .extend_ttl(&ckey, TTL_THRESHOLD, TTL_EXTEND_TO);

    ChannelClaimed {
        channel_id,
        spent,
        paid_now: delta,
        nonce,
        epoch_ms,
        state_hash,
    }
    .publish(env);
    if let Some(k) = keeper {
        KeeperPaid {
            channel_id,
            keeper: k,
            bounty,
        }
        .publish(env);
    }
    Ok(record)
}

#[contractimpl]
impl ChannelContract {
    /// Funder escrows `amount` and registers the commitment key. `deadline` is
    /// the last ledger second at which the recipient may claim; the funder may
    /// refund strictly after it. Returns the channel id.
    pub fn open(
        env: Env,
        funder: Address,
        recipient: Address,
        token: Address,
        commitment_key: BytesN<32>,
        amount: i128,
        deadline: u64,
    ) -> Result<u64, ChannelError> {
        funder.require_auth();
        if amount <= 0 {
            return Err(ChannelError::InvalidAmount);
        }
        let now = env.ledger().timestamp();
        let latest = now
            .checked_add(MAX_CLAIM_WINDOW_SECS)
            .ok_or(ChannelError::Overflow)?;
        if deadline <= now || deadline > latest {
            return Err(ChannelError::InvalidDeadline);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(0u64);
        let next = id.checked_add(1).ok_or(ChannelError::Overflow)?;
        env.storage().instance().set(&DataKey::NextId, &next);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);

        token::Client::new(&env, &token).transfer(&funder, env.current_contract_address(), &amount);

        let ch = Channel {
            id,
            funder: funder.clone(),
            recipient: recipient.clone(),
            token,
            commitment_key,
            deposit: amount,
            paid: 0,
            deadline,
            status: ChannelStatus::Open,
        };
        save_channel(&env, &ch);

        ChannelOpened {
            channel_id: id,
            funder,
            recipient,
            deposit: amount,
            deadline,
        }
        .publish(&env);
        Ok(id)
    }

    /// Hash the funder must sign for a given state. Exposed so clients and the
    /// indexer derive the exact same bytes as the contract (like MPP's `prepare_commitment`).
    pub fn commitment_hash(
        env: Env,
        channel_id: u64,
        spent: i128,
        nonce: u64,
        epoch_ms: u64,
    ) -> BytesN<32> {
        commitment_preimage_hash(&env, channel_id, spent, nonce, epoch_ms)
    }

    /// Recipient settles a signed cumulative state. Pays `spent - already_paid`.
    pub fn claim(
        env: Env,
        channel_id: u64,
        spent: i128,
        nonce: u64,
        epoch_ms: u64,
        signature: BytesN<64>,
    ) -> Result<ClaimRecord, ChannelError> {
        settle_state(&env, channel_id, spent, nonce, epoch_ms, signature, None)
    }

    /// Anyone may submit a funder-signed state for a recipient that offers a
    /// keeper bounty. The keeper earns `bps` of the delta; the recipient gets
    /// the rest. Same checks as `claim`, so a keeper can never move more than
    /// the funder signed for, or pay anyone but the recipient and itself.
    pub fn claim_for(
        env: Env,
        keeper: Address,
        channel_id: u64,
        spent: i128,
        nonce: u64,
        epoch_ms: u64,
        signature: BytesN<64>,
    ) -> Result<ClaimRecord, ChannelError> {
        keeper.require_auth();
        settle_state(
            &env,
            channel_id,
            spent,
            nonce,
            epoch_ms,
            signature,
            Some(keeper),
        )
    }

    /// Recipient offers keepers `bps` (0 to `MAX_KEEPER_BPS`) of every claim
    /// they land for it. 0 turns `claim_for` off.
    pub fn set_keeper_bounty(env: Env, recipient: Address, bps: u32) -> Result<(), ChannelError> {
        recipient.require_auth();
        if bps > MAX_KEEPER_BPS {
            return Err(ChannelError::InvalidBounty);
        }
        let key = DataKey::KeeperBps(recipient.clone());
        env.storage().persistent().set(&key, &bps);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        KeeperBountySet { recipient, bps }.publish(&env);
        Ok(())
    }

    pub fn keeper_bounty(env: Env, recipient: Address) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::KeeperBps(recipient))
            .unwrap_or(0u32)
    }

    /// Recipient finalizes the channel; the unspent remainder returns to the funder.
    pub fn close(env: Env, channel_id: u64) -> Result<i128, ChannelError> {
        let mut ch = load_channel(&env, channel_id)?;
        ch.recipient.require_auth();
        if ch.status != ChannelStatus::Open {
            return Err(ChannelError::NotOpen);
        }
        let refund = ch
            .deposit
            .checked_sub(ch.paid)
            .ok_or(ChannelError::Overflow)?;
        if refund > 0 {
            token::Client::new(&env, &ch.token).transfer(
                &env.current_contract_address(),
                &ch.funder,
                &refund,
            );
        }
        ch.status = ChannelStatus::Closed;
        save_channel(&env, &ch);
        ChannelClosed {
            channel_id,
            total_paid: ch.paid,
            refunded: refund,
        }
        .publish(&env);
        Ok(refund)
    }

    /// Funder reclaims the unclaimed deposit once the deadline has passed.
    pub fn timeout_refund(env: Env, channel_id: u64) -> Result<i128, ChannelError> {
        let mut ch = load_channel(&env, channel_id)?;
        ch.funder.require_auth();
        if ch.status != ChannelStatus::Open {
            return Err(ChannelError::NotOpen);
        }
        if env.ledger().timestamp() <= ch.deadline {
            return Err(ChannelError::DeadlineNotReached);
        }
        let refund = ch
            .deposit
            .checked_sub(ch.paid)
            .ok_or(ChannelError::Overflow)?;
        if refund > 0 {
            token::Client::new(&env, &ch.token).transfer(
                &env.current_contract_address(),
                &ch.funder,
                &refund,
            );
        }
        ch.status = ChannelStatus::Refunded;
        save_channel(&env, &ch);
        ChannelRefunded {
            channel_id,
            refunded: refund,
        }
        .publish(&env);
        Ok(refund)
    }

    pub fn get_channel(env: Env, channel_id: u64) -> Result<Channel, ChannelError> {
        load_channel(&env, channel_id)
    }

    /// Cross-contract read used by `forward` as a delivery receipt.
    pub fn get_claim(env: Env, channel_id: u64) -> Result<ClaimRecord, ChannelError> {
        load_claim(&env, channel_id).ok_or(ChannelError::NoClaim)
    }
}

#[cfg(test)]
mod test;
