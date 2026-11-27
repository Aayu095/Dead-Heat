use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::vrf;
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_scoped_randomness_ix, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;

use crate::lock_race::lock_transition;
use crate::{crank_signer_pda, DeadHeatError, Race, RaceState, RACE_SEED};

/// The crank-executed half of the automatic race lock. This instruction is
/// the payload of the task registered by `schedule_lock_race`; the
/// Ephemeral Rollup's task scheduler invokes it on schedule.
///
/// Authentication: a scheduled task's instructions are unsigned — the
/// scheduler CPIs them with exactly one signer, the per-authority crank
/// signer PDA (seeds `[b"crank-executor", authority]` under the crank
/// program). Requiring `crank_signer` to be that PDA (for the `authority`
/// the task was scheduled under) is what proves this execution came from
/// the scheduler; no ordinary caller can sign for that PDA.
///
/// Behaviour is deliberately crank-friendly (the scheduler retries failed
/// executions with backoff, so spurious failures are expensive):
/// - race no longer in `Betting`  -> success, no-op (goal already met);
/// - betting window not over yet  -> success, no-op (a later tick locks);
/// - window over and still Betting -> lock + VRF request, exactly like
///   `lock_race`, except the VRF request's payer is the crank signer PDA
///   itself: it is the one signer a scheduled execution always has, the
///   default ephemeral oracle queue used here charges no fee (so the
///   payer never needs a balance), and the scheduler requires the crank
///   signer to be read-only in the task instruction — which is why the
///   request declares it read-only too (see the handler).
#[vrf]
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct CrankLockRace<'info> {
    #[account(
        constraint = crank_signer.key() == crank_signer_pda(&authority.key())
            @ DeadHeatError::InvalidCrankSigner
    )]
    pub crank_signer: Signer<'info>,
    /// CHECK: the authority the task was scheduled under; only its key is
    /// used (to derive the expected crank signer PDA).
    pub authority: UncheckedAccount<'info>,
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    /// CHECK: the VRF oracle queue (default ephemeral queue); validated by
    /// the VRF program when it processes the request.
    #[account(mut)]
    pub oracle_queue: UncheckedAccount<'info>,
}

pub fn handler(ctx: Context<CrankLockRace>, race_id: u64) -> Result<()> {
    if ctx.accounts.race.state != RaceState::Betting {
        msg!(
            "Crank lock for race {} skipped: race is not in Betting state",
            race_id
        );
        return Ok(());
    }

    let closes_at = ctx.accounts.race.betting_closes_at;
    let now = Clock::get()?.unix_timestamp;
    if closes_at == 0 || now < closes_at {
        msg!(
            "Crank lock for race {} deferred: betting window closes at {} (now {})",
            race_id,
            closes_at,
            now
        );
        return Ok(());
    }

    let race_key = ctx.accounts.race.key();
    let caller_seed = lock_transition(&mut ctx.accounts.race, race_id, race_key)?;
    let seed_commit = ctx.accounts.race.seed_commit;

    let mut ix = create_request_scoped_randomness_ix(RequestRandomnessParams {
        // No wallet exists at crank execution time; the crank signer PDA
        // is the request's payer — see the module docs. Its signature
        // propagates from the scheduler's own signed CPI; the program
        // identity PDA still signs the request via `invoke_signed_vrf`.
        payer: ctx.accounts.crank_signer.key(),
        oracle_queue: ctx.accounts.oracle_queue.key(),
        callback_program_id: crate::ID,
        callback_discriminator: crate::instruction::CallbackLockRace::DISCRIMINATOR.to_vec(),
        caller_seed,
        // The callback needs writable access to the race account.
        accounts_metas: Some(vec![SerializableAccountMeta {
            pubkey: race_key,
            is_signer: false,
            is_writable: true,
        }]),
        // Echo the race id forward; the callback reads it back as a
        // trailing argument after the randomness.
        callback_args: Some(race_id.to_le_bytes().to_vec()),
        ..Default::default()
    });
    // The SDK builder declares the payer writable, but the crank signer
    // must stay read-only (the scheduler rejects writable crank signers,
    // and a writable declaration the executed transaction cannot honour
    // fails the request with a privilege escalation). The ephemeral
    // queue charges no fee, so read-only costs nothing. This is the
    // exact account shape the validator's own crank/VRF flow uses.
    ix.accounts[0].is_writable = false;
    // `invoke_signed_vrf`'s first argument is the AccountInfo placed
    // first in the CPI — it must be the crank signer's (the request's
    // payer, already a signer via the scheduler's signed CPI); the
    // macro still adds the program identity's PDA signature for the
    // request's second account.
    ctx.accounts.invoke_signed_vrf(
        &ctx.accounts.crank_signer.to_account_info(),
        &ix,
    )?;

    msg!(
        "Race {} locked by crank; VRF seed requested (commit {})",
        race_id,
        seed_commit
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    Ok(())
}
