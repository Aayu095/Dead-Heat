use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::vrf;
use solana_sha256_hasher::hashv;
use ephemeral_rollups_sdk::vrf::instructions::{
    create_request_scoped_randomness_ix, RequestRandomnessParams,
};
use ephemeral_rollups_sdk::vrf::types::SerializableAccountMeta;

use crate::{DeadHeatError, Race, RaceState, RACE_SEED};

/// Lock a race and request its VRF seed — the roll-dice pattern from
/// MagicBlock's official example, adapted to the race lifecycle.
///
/// Runs wherever the race currently lives (in the intended flow, inside
/// the Ephemeral Rollup after the betting window): transitions the race
/// Betting → Locked so no further bets can be applied, records a
/// commitment to the randomness request in `seed_commit`, and asks the
/// VRF oracle for randomness. The oracle's callback
/// (`callback_lock_race`) later stores the revealed seed — a value nobody
/// can know while betting is open, because it does not exist until the
/// oracle produces it after this lock.
#[vrf]
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct LockRace<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    /// CHECK: the VRF oracle queue (devnet / ephemeral default queue);
    /// validated by the VRF program when it processes the request.
    #[account(mut)]
    pub oracle_queue: UncheckedAccount<'info>,
}

/// The state transition shared by `lock_race` (manual) and
/// `crank_lock_race` (scheduled): requires the race to be in `Betting`,
/// flips it to `Locked`, records the seed commitment, and returns the
/// caller seed for the VRF randomness request.
pub fn lock_transition(race: &mut Race, race_id: u64, race_key: Pubkey) -> Result<[u8; 32]> {
    require!(race.state == RaceState::Betting, DeadHeatError::RaceNotBetting);

    // Derive this race's caller seed deterministically from the race
    // itself. The caller seed is not a secret and does not need to be
    // unpredictable — the oracle mixes it with its own VRF output, which
    // nobody can predict or bias. What matters is that the *revealed*
    // seed only comes into existence after this lock.
    let caller_seed = hashv(&[
        b"dead-heat-vrf".as_ref(),
        &race_id.to_le_bytes(),
        race_key.as_ref(),
        &race.total_pot.to_le_bytes(),
    ])
    .to_bytes();

    // Commit to the request before the randomness exists: sha256 of the
    // caller seed bound to this race. Stored on-chain so the exact
    // request fired for this race is auditable after the reveal.
    race.seed_commit = hashv(&[&caller_seed, race_key.as_ref()]).to_bytes();
    race.state = RaceState::Locked;

    Ok(caller_seed)
}

pub fn handler(ctx: Context<LockRace>, race_id: u64) -> Result<()> {
    let race_key = ctx.accounts.race.key();
    let caller_seed = lock_transition(&mut ctx.accounts.race, race_id, race_key)?;
    let seed_commit = ctx.accounts.race.seed_commit;

    let ix = create_request_scoped_randomness_ix(RequestRandomnessParams {
        payer: ctx.accounts.payer.key(),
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
    ctx.accounts
        .invoke_signed_vrf(&ctx.accounts.payer.to_account_info(), &ix)?;

    msg!(
        "Race {} locked; VRF seed requested (commit {})",
        race_id,
        seed_commit
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    Ok(())
}
