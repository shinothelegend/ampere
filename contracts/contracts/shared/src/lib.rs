//! Types shared by the Ampere contracts, plus typed clients for cross-contract reads.
//!
//! Keeping these in one crate means `bond` and `forward` decode exactly what
//! `channel` stores, instead of re-declaring structs that could drift.
#![no_std]

use soroban_sdk::{contractclient, contracttype, Address, BytesN, Env};

/// `ChannelError::NoClaim` as seen by callers through `ChannelClient`
/// (the trait below declares no error type, so errors arrive as raw codes).
/// The `channel` tests pin this to the enum so the two cannot drift.
pub const CHANNEL_ERR_NO_CLAIM: u32 = 9;

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ChannelStatus {
    Open,
    Closed,
    Refunded,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Channel {
    pub id: u64,
    pub funder: Address,
    pub recipient: Address,
    pub token: Address,
    /// ed25519 key the funder signs commitments with.
    pub commitment_key: BytesN<32>,
    /// USDC stroops escrowed.
    pub deposit: i128,
    /// Cumulative stroops already paid to the recipient.
    pub paid: i128,
    /// Ledger-seconds deadline after which the funder may refund.
    pub deadline: u64,
    pub status: ChannelStatus,
}

/// The latest settled state of a channel. `forward` reads this as a delivery receipt.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ClaimRecord {
    pub channel_id: u64,
    /// Cumulative USDC stroops paid to the recipient.
    pub spent: i128,
    pub nonce: u64,
    /// Funder-signed wall-clock milliseconds of the claimed state.
    pub epoch_ms: u64,
    /// sha256 of the signed commitment preimage.
    pub state_hash: BytesN<32>,
    /// Ledger seconds when the claim landed.
    pub claimed_at: u64,
}

/// The slice of the `channel` contract that other contracts call.
/// Use the `try_*` methods of the generated client to handle a missing channel
/// or claim. (`open` really returns `Result<u64, ChannelError>`; the Ok value
/// has the same wire form as a bare `u64`.)
#[contractclient(name = "ChannelClient")]
pub trait ChannelInterface {
    fn open(
        env: Env,
        funder: Address,
        recipient: Address,
        token: Address,
        commitment_key: BytesN<32>,
        amount: i128,
        deadline: u64,
    ) -> u64;
    fn get_channel(env: Env, channel_id: u64) -> Channel;
    fn get_claim(env: Env, channel_id: u64) -> ClaimRecord;
}

/// The slice of the `bond` contract that `forward` calls. All three are
/// restricted by `bond` to the configured forward contract.
#[contractclient(name = "BondClient")]
pub trait BondInterface {
    fn lock_for_forward(env: Env, provider: Address, forward_id: u64, amount: i128);
    fn release_forward(env: Env, forward_id: u64);
    fn slash_forward(
        env: Env,
        forward_id: u64,
        buyer: Address,
        slash_bps: i128,
        buyer_cap: i128,
    ) -> i128;
}
