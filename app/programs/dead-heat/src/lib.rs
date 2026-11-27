pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;
use session_keys::{session_auth_or, SessionError};

pub use constants::*;
pub use error::*;
pub use instructions::*;
pub use state::*;

declare_id!("HwZdVSmKfR4uMzMWSuoJyJwf6xSJxhcX5gaVJJKNZj5G");

#[ephemeral]
#[program]
pub mod dead_heat {
    use super::*;

    pub fn initialize_race(
        ctx: Context<InitializeRace>,
        race_id: u64,
        betting_window_secs: i64,
    ) -> Result<()> {
        initialize_race::handler(ctx, race_id, betting_window_secs)
    }

    pub fn init_jackpot(ctx: Context<InitJackpot>) -> Result<()> {
        init_jackpot::handler(ctx)
    }

    pub fn place_bet(
        ctx: Context<PlaceBet>,
        race_id: u64,
        horse: u8,
        amount: u64,
    ) -> Result<()> {
        place_bet::handler(ctx, race_id, horse, amount)
    }

    pub fn delegate_race(ctx: Context<DelegateRace>, race_id: u64) -> Result<()> {
        delegate_race::handler(ctx, race_id)
    }

    pub fn open_bet(
        ctx: Context<OpenBet>,
        race_id: u64,
        horse: u8,
        amount: u64,
    ) -> Result<()> {
        open_bet::handler(ctx, race_id, horse, amount)
    }

    pub fn delegate_bet(ctx: Context<DelegateBet>) -> Result<()> {
        delegate_bet::handler(ctx)
    }

    /// Apply a bet in the ER. Authorized either by the bettor's own
    /// signature or by the bettor's session key presenting a valid
    /// session token (see `ApplyBet` in instructions/apply_bet.rs).
    #[session_auth_or(
        ctx.accounts.payer.key() == ctx.accounts.bettor.key(),
        SessionError::InvalidToken
    )]
    pub fn apply_bet(ctx: Context<ApplyBet>, race_id: u64) -> Result<()> {
        apply_bet::handler(ctx, race_id)
    }

    pub fn lock_race(ctx: Context<LockRace>, race_id: u64) -> Result<()> {
        lock_race::handler(ctx, race_id)
    }

    pub fn schedule_lock_race<'info>(
        ctx: Context<'info, ScheduleLockRace<'info>>,
        race_id: u64,
        args: ScheduleLockArgs,
    ) -> Result<()> {
        schedule_lock_race::handler(ctx, race_id, args)
    }

    pub fn crank_lock_race(ctx: Context<CrankLockRace>, race_id: u64) -> Result<()> {
        crank_lock_race::handler(ctx, race_id)
    }

    pub fn callback_lock_race(
        ctx: Context<CallbackLockRace>,
        randomness: [u8; 32],
        race_id: u64,
    ) -> Result<()> {
        callback_lock_race::handler(ctx, randomness, race_id)
    }

    pub fn settle_race<'a>(ctx: Context<'a, SettleRace<'a>>, race_id: u64) -> Result<()> {
        settle_race::handler(ctx)
    }

    pub fn claim_payout(ctx: Context<ClaimPayout>, race_id: u64) -> Result<()> {
        claim_payout::handler(ctx, race_id)
    }

    pub fn claim_trophy(ctx: Context<ClaimTrophy>, race_id: u64) -> Result<()> {
        claim_trophy::handler(ctx, race_id)
    }

    pub fn commit_race<'a>(ctx: Context<'a, CommitRace<'a>>, race_id: u64) -> Result<()> {
        commit_race::handler(ctx, race_id)
    }

    pub fn undelegate_race<'a>(
        ctx: Context<'a, CommitRace<'a>>,
        race_id: u64,
    ) -> Result<()> {
        undelegate_race::handler(ctx, race_id)
    }
}
