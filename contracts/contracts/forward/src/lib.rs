//! Ampere `forward`: token credit forwards.
//!
//! A provider lists `tokens_committed` (whole lots of 1,000,000) of a model for
//! delivery by `delivery_epoch` (ledger seconds) at a fixed strike per million
//! tokens, backed by stake of 110% of notional held in the `bond` contract.
//!
//! Money flows once. `buy_forward` opens a `channel` from the buyer to the
//! provider with the notional as its deposit and
//! `deadline = delivery_epoch + dispute_secs`;
//! that deposit is the buyer's escrow. As tokens stream, the buyer signs
//! cumulative commitments and the provider claims them, so the provider is
//! paid per proven token. Delivery is read from the channel's own recorded
//! claim (`tokens = spent * 1_000_000 / strike`); no receipt is ever accepted
//! as a parameter, so none can be forged.
//!
//! Settlement:
//! - fully delivered: stake is released (`Settled`);
//! - short or absent: only after the delivery epoch *and* the dispute window
//!   (`dispute_secs`, 1 minute to 24 hours, set by the provider when listing).
//!   During the window the provider can still land any signed states it holds.
//!   Then `SLASH_MISSED_BPS` (50%) of the stake, scaled by the shortfall, is
//!   taken from the provider. The buyer receives it up to what the buyer
//!   actually paid through the channel, and the rest is burned (`Slashed`);
//! - never sold: `expire_forward` / `cancel_forward` release the stake.
//!
//! The buyer reclaims the unspent channel deposit with `channel.timeout_refund`
//! once the deadline has passed.
//!
//! Griefing: delivery is acknowledged by the buyer's signatures, so a buyer
//! who refuses to sign can make a provider look short. Capping the buyer's
//! payout at what it paid makes that worthless to the buyer: refusing to sign
//! from the start earns nothing, and the provider is still punished for any
//! real shortfall because the excess is burned rather than returned.
//!
//! Money is i128 stroops (7 decimals), all arithmetic is checked, no floats.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, BytesN, Env,
    Error, InvokeError, String,
};

use ampere_shared::{BondClient, ChannelClient, CHANNEL_ERR_NO_CLAIM};

pub const LOT_TOKENS: u64 = 1_000_000;
/// Stake as basis points of notional: 110%.
pub const STAKE_BPS: i128 = 11_000;
/// Share of stake to the buyer when nothing is delivered: 50%. Scaled down
/// linearly by the fraction delivered.
pub const SLASH_MISSED_BPS: i128 = 5_000;
pub const BPS: i128 = 10_000;
/// Bounds on the dispute window that follows the delivery epoch.
pub const MIN_DISPUTE_SECS: u64 = 60;
pub const MAX_DISPUTE_SECS: u64 = 24 * 60 * 60;

const DAY_LEDGERS: u32 = 17_280;
const TTL_EXTEND_TO: u32 = 30 * DAY_LEDGERS;
const TTL_THRESHOLD: u32 = 15 * DAY_LEDGERS;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum ForwardError {
    InvalidLot = 1,
    InvalidPrice = 2,
    InvalidEpoch = 3,
    InvalidModel = 4,
    ForwardNotFound = 5,
    WrongStatus = 6,
    /// Provider and buyer are the same address.
    SelfDeal = 7,
    DeliveryNotDue = 8,
    /// No readable channel claim, or the channel does not match the forward.
    ReceiptUnverifiable = 9,
    DeliveryLate = 10,
    Overflow = 11,
    NotConfigured = 12,
    /// The dispute window is outside `MIN_DISPUTE_SECS..=MAX_DISPUTE_SECS`.
    InvalidDispute = 13,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ForwardStatus {
    Listed,
    Sold,
    /// Fully delivered per the channel claim; stake not yet released.
    Delivered,
    Settled,
    Slashed,
    Expired,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Forward {
    pub id: u64,
    pub provider: Address,
    pub buyer: Option<Address>,
    pub model_id: String,
    pub tokens_committed: u64,
    /// Proven by the channel claim: spent * 1_000_000 / strike_per_million.
    pub tokens_delivered: u64,
    /// USDC stroops per 1,000,000 tokens.
    pub strike_per_million: i128,
    /// Ledger seconds.
    pub delivery_epoch: u64,
    /// Seconds after `delivery_epoch` before a short delivery can be slashed.
    pub dispute_secs: u64,
    /// lots * strike, in stroops.
    pub notional: i128,
    /// Stake locked in `bond`: 110% of notional.
    pub stake: i128,
    pub channel_id: Option<u64>,
    pub status: ForwardStatus,
}

#[contracttype]
enum DataKey {
    Token,
    Channel,
    Bond,
    NextId,
    Forward(u64),
}

#[contractevent(topics = ["forward_listed"])]
pub struct ForwardListed {
    #[topic]
    pub forward_id: u64,
    pub provider: Address,
    pub model_id: String,
    pub tokens_committed: u64,
    pub strike_per_million: i128,
    pub delivery_epoch: u64,
    pub dispute_secs: u64,
    pub notional: i128,
    pub stake: i128,
}

#[contractevent(topics = ["forward_sold"])]
pub struct ForwardSold {
    #[topic]
    pub forward_id: u64,
    pub buyer: Address,
    pub channel_id: u64,
    pub escrow: i128,
}

#[contractevent(topics = ["delivery_submitted"])]
pub struct DeliverySubmitted {
    #[topic]
    pub forward_id: u64,
    pub channel_id: u64,
    pub tokens_delivered: u64,
    pub spent: i128,
}

#[contractevent(topics = ["forward_settled"])]
pub struct ForwardSettled {
    #[topic]
    pub forward_id: u64,
    pub tokens_delivered: u64,
    pub tokens_committed: u64,
}

#[contractevent(topics = ["stake_slashed"])]
pub struct StakeSlashed {
    #[topic]
    pub forward_id: u64,
    pub to_buyer: i128,
    /// Slashed beyond what the buyer had paid, so burned instead.
    pub burned: i128,
    pub slash_bps: i128,
    pub tokens_delivered: u64,
    pub tokens_committed: u64,
}

#[contractevent(topics = ["forward_closed"])]
pub struct ForwardClosed {
    #[topic]
    pub forward_id: u64,
    /// "expired" or "cancelled".
    pub reason: String,
}

#[contract]
pub struct ForwardContract;

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

fn cfg(env: &Env, key: DataKey) -> Result<Address, ForwardError> {
    bump_instance(env);
    env.storage()
        .instance()
        .get(&key)
        .ok_or(ForwardError::NotConfigured)
}

fn load(env: &Env, id: u64) -> Result<Forward, ForwardError> {
    let key = DataKey::Forward(id);
    let f: Forward = env
        .storage()
        .persistent()
        .get(&key)
        .ok_or(ForwardError::ForwardNotFound)?;
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    Ok(f)
}

fn save(env: &Env, f: &Forward) {
    let key = DataKey::Forward(f.id);
    env.storage().persistent().set(&key, f);
    env.storage()
        .persistent()
        .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Tokens proven by a cumulative `spent`, floored and capped at the commitment.
fn tokens_for_spent(spent: i128, strike: i128, committed: u64) -> Result<u64, ForwardError> {
    if spent <= 0 {
        return Ok(0);
    }
    let raw = spent
        .checked_mul(i128::from(LOT_TOKENS))
        .ok_or(ForwardError::Overflow)?
        / strike;
    let delivered = u64::try_from(raw).unwrap_or(u64::MAX);
    Ok(delivered.min(committed))
}

/// Delivery proven by the bound channel's recorded claim; 0 when nothing was claimed.
fn proven(env: &Env, f: &Forward) -> Result<(u64, i128), ForwardError> {
    let channel_id = f.channel_id.ok_or(ForwardError::WrongStatus)?;
    let channels = ChannelClient::new(env, &cfg(env, DataKey::Channel)?);
    match channels.try_get_claim(&channel_id) {
        Ok(Ok(claim)) => Ok((
            tokens_for_spent(claim.spent, f.strike_per_million, f.tokens_committed)?,
            claim.spent,
        )),
        // The channel says plainly that nothing was claimed: nothing proven.
        // (A contract error reaches us as `Err(Ok(Error))`; the raw form is kept as a guard.)
        Err(Ok(e)) if e == Error::from_contract_error(CHANNEL_ERR_NO_CLAIM) => Ok((0, 0)),
        Err(Err(InvokeError::Contract(code))) if code == CHANNEL_ERR_NO_CLAIM => Ok((0, 0)),
        // Anything else is not evidence of non-delivery; never slash on it.
        _ => Err(ForwardError::ReceiptUnverifiable),
    }
}

#[contractimpl]
impl ForwardContract {
    pub fn __constructor(env: Env, token: Address, channel: Address, bond: Address) {
        env.storage().instance().set(&DataKey::Token, &token);
        env.storage().instance().set(&DataKey::Channel, &channel);
        env.storage().instance().set(&DataKey::Bond, &bond);
    }

    /// Provider lists whole lots and locks stake of 110% of notional in `bond`.
    pub fn list_forward(
        env: Env,
        provider: Address,
        model_id: String,
        tokens_committed: u64,
        strike_per_million: i128,
        delivery_epoch: u64,
        dispute_secs: u64,
    ) -> Result<u64, ForwardError> {
        provider.require_auth();
        if !(MIN_DISPUTE_SECS..=MAX_DISPUTE_SECS).contains(&dispute_secs) {
            return Err(ForwardError::InvalidDispute);
        }
        if model_id.is_empty() {
            return Err(ForwardError::InvalidModel);
        }
        if tokens_committed == 0 || !tokens_committed.is_multiple_of(LOT_TOKENS) {
            return Err(ForwardError::InvalidLot);
        }
        if strike_per_million <= 0 {
            return Err(ForwardError::InvalidPrice);
        }
        if delivery_epoch <= env.ledger().timestamp() {
            return Err(ForwardError::InvalidEpoch);
        }
        let lots = i128::from(tokens_committed / LOT_TOKENS);
        let notional = lots
            .checked_mul(strike_per_million)
            .ok_or(ForwardError::Overflow)?;
        let stake = notional
            .checked_mul(STAKE_BPS)
            .ok_or(ForwardError::Overflow)?
            / BPS;
        if stake <= 0 {
            return Err(ForwardError::InvalidPrice);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(0u64);
        let next = id.checked_add(1).ok_or(ForwardError::Overflow)?;
        env.storage().instance().set(&DataKey::NextId, &next);
        bump_instance(&env);

        BondClient::new(&env, &cfg(&env, DataKey::Bond)?).lock_for_forward(&provider, &id, &stake);

        save(
            &env,
            &Forward {
                id,
                provider: provider.clone(),
                buyer: None,
                model_id: model_id.clone(),
                tokens_committed,
                tokens_delivered: 0,
                strike_per_million,
                delivery_epoch,
                dispute_secs,
                notional,
                stake,
                channel_id: None,
                status: ForwardStatus::Listed,
            },
        );
        ForwardListed {
            forward_id: id,
            provider,
            model_id,
            tokens_committed,
            strike_per_million,
            delivery_epoch,
            dispute_secs,
            notional,
            stake,
        }
        .publish(&env);
        Ok(id)
    }

    /// Provider withdraws an unsold listing and frees its stake.
    pub fn cancel_forward(env: Env, forward_id: u64) -> Result<(), ForwardError> {
        let mut f = load(&env, forward_id)?;
        f.provider.require_auth();
        if f.status != ForwardStatus::Listed {
            return Err(ForwardError::WrongStatus);
        }
        BondClient::new(&env, &cfg(&env, DataKey::Bond)?).release_forward(&forward_id);
        f.status = ForwardStatus::Cancelled;
        save(&env, &f);
        ForwardClosed {
            forward_id,
            reason: String::from_str(&env, "cancelled"),
        }
        .publish(&env);
        Ok(())
    }

    /// Buyer takes the forward. Opens the channel whose deposit is the escrow
    /// (the notional) and whose deadline is the end of the dispute window. `commitment_key`
    /// is the ed25519 key the buyer will sign usage commitments with.
    /// Returns the channel id.
    pub fn buy_forward(
        env: Env,
        buyer: Address,
        forward_id: u64,
        commitment_key: BytesN<32>,
    ) -> Result<u64, ForwardError> {
        buyer.require_auth();
        let mut f = load(&env, forward_id)?;
        if f.status != ForwardStatus::Listed {
            return Err(ForwardError::WrongStatus);
        }
        if buyer == f.provider {
            return Err(ForwardError::SelfDeal);
        }
        if env.ledger().timestamp() >= f.delivery_epoch {
            return Err(ForwardError::DeliveryLate);
        }
        let token = cfg(&env, DataKey::Token)?;
        let deadline = f
            .delivery_epoch
            .checked_add(f.dispute_secs)
            .ok_or(ForwardError::Overflow)?;
        let channel_id = ChannelClient::new(&env, &cfg(&env, DataKey::Channel)?).open(
            &buyer,
            &f.provider,
            &token,
            &commitment_key,
            &f.notional,
            &deadline,
        );
        f.buyer = Some(buyer.clone());
        f.channel_id = Some(channel_id);
        f.status = ForwardStatus::Sold;
        save(&env, &f);
        ForwardSold {
            forward_id,
            buyer,
            channel_id,
            escrow: f.notional,
        }
        .publish(&env);
        Ok(channel_id)
    }

    /// Permissionless. Reads the bound channel's own claim, checks it belongs
    /// to this forward, and records the tokens it proves. Returns tokens delivered.
    pub fn submit_delivery_receipt(env: Env, forward_id: u64) -> Result<u64, ForwardError> {
        let mut f = load(&env, forward_id)?;
        if f.status != ForwardStatus::Sold && f.status != ForwardStatus::Delivered {
            return Err(ForwardError::WrongStatus);
        }
        let channel_id = f.channel_id.ok_or(ForwardError::WrongStatus)?;
        let buyer = f.buyer.clone().ok_or(ForwardError::WrongStatus)?;

        let channels = ChannelClient::new(&env, &cfg(&env, DataKey::Channel)?);
        let channel = channels
            .try_get_channel(&channel_id)
            .ok()
            .and_then(|r| r.ok())
            .ok_or(ForwardError::ReceiptUnverifiable)?;
        if channel.funder != buyer
            || channel.recipient != f.provider
            || channel.deposit != f.notional
            || channel.token != cfg(&env, DataKey::Token)?
        {
            return Err(ForwardError::ReceiptUnverifiable);
        }
        let claim = channels
            .try_get_claim(&channel_id)
            .ok()
            .and_then(|r| r.ok())
            .ok_or(ForwardError::ReceiptUnverifiable)?;

        let delivered = tokens_for_spent(claim.spent, f.strike_per_million, f.tokens_committed)?;
        if delivered > f.tokens_delivered {
            f.tokens_delivered = delivered;
        }
        if f.tokens_delivered >= f.tokens_committed {
            f.status = ForwardStatus::Delivered;
        }
        save(&env, &f);
        DeliverySubmitted {
            forward_id,
            channel_id,
            tokens_delivered: f.tokens_delivered,
            spent: claim.spent,
        }
        .publish(&env);
        Ok(f.tokens_delivered)
    }

    /// Permissionless. Fully delivered: release the stake now. Otherwise only
    /// once the delivery epoch and the dispute window have both passed: slash
    /// by the shortfall, pay the buyer up to what it paid, burn the excess, and
    /// release the rest.
    pub fn settle_forward(env: Env, forward_id: u64) -> Result<(), ForwardError> {
        let mut f = load(&env, forward_id)?;
        if f.status != ForwardStatus::Sold && f.status != ForwardStatus::Delivered {
            return Err(ForwardError::WrongStatus);
        }
        let buyer = f.buyer.clone().ok_or(ForwardError::WrongStatus)?;
        let bond = BondClient::new(&env, &cfg(&env, DataKey::Bond)?);

        let (delivered, spent) = proven(&env, &f)?;
        let delivered = delivered.max(f.tokens_delivered);
        f.tokens_delivered = delivered;

        if delivered >= f.tokens_committed {
            bond.release_forward(&forward_id);
            f.status = ForwardStatus::Settled;
            save(&env, &f);
            ForwardSettled {
                forward_id,
                tokens_delivered: delivered,
                tokens_committed: f.tokens_committed,
            }
            .publish(&env);
            return Ok(());
        }

        let dispute_end = f
            .delivery_epoch
            .checked_add(f.dispute_secs)
            .ok_or(ForwardError::Overflow)?;
        if env.ledger().timestamp() <= dispute_end {
            return Err(ForwardError::DeliveryNotDue);
        }
        // shortfall fraction in bps, then the slash share scaled by it
        let shortfall = i128::from(f.tokens_committed - delivered);
        let shortfall_bps = shortfall.checked_mul(BPS).ok_or(ForwardError::Overflow)?
            / i128::from(f.tokens_committed);
        let slash_bps = SLASH_MISSED_BPS
            .checked_mul(shortfall_bps)
            .ok_or(ForwardError::Overflow)?
            / BPS;

        let slashed = f
            .stake
            .checked_mul(slash_bps)
            .ok_or(ForwardError::Overflow)?
            / BPS;
        let to_buyer = bond.slash_forward(&forward_id, &buyer, &slash_bps, &spent);
        let burned = slashed
            .checked_sub(to_buyer)
            .ok_or(ForwardError::Overflow)?;
        f.status = if slashed > 0 {
            ForwardStatus::Slashed
        } else {
            ForwardStatus::Settled
        };
        save(&env, &f);
        if slashed > 0 {
            StakeSlashed {
                forward_id,
                to_buyer,
                burned,
                slash_bps,
                tokens_delivered: delivered,
                tokens_committed: f.tokens_committed,
            }
            .publish(&env);
        } else {
            ForwardSettled {
                forward_id,
                tokens_delivered: delivered,
                tokens_committed: f.tokens_committed,
            }
            .publish(&env);
        }
        Ok(())
    }

    /// Permissionless. A listing nobody bought before its epoch frees its stake.
    pub fn expire_forward(env: Env, forward_id: u64) -> Result<(), ForwardError> {
        let mut f = load(&env, forward_id)?;
        if f.status != ForwardStatus::Listed {
            return Err(ForwardError::WrongStatus);
        }
        if env.ledger().timestamp() <= f.delivery_epoch {
            return Err(ForwardError::DeliveryNotDue);
        }
        BondClient::new(&env, &cfg(&env, DataKey::Bond)?).release_forward(&forward_id);
        f.status = ForwardStatus::Expired;
        save(&env, &f);
        ForwardClosed {
            forward_id,
            reason: String::from_str(&env, "expired"),
        }
        .publish(&env);
        Ok(())
    }

    /// Refresh a forward's storage TTL (anyone may pay for it).
    pub fn bump(env: Env, forward_id: u64) -> Result<(), ForwardError> {
        load(&env, forward_id).map(|_| ())
    }

    pub fn get_forward(env: Env, forward_id: u64) -> Result<Forward, ForwardError> {
        load(&env, forward_id)
    }

    pub fn forward_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::NextId)
            .unwrap_or(0u64)
    }
}

#[cfg(test)]
mod test;
