use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::invoke;
use magicblock_magic_program_api::args::ScheduleTaskArgs;
use magicblock_magic_program_api::instruction::MagicBlockInstruction;

use crate::{crank_signer_pda, DeadHeatError, RACE_SEED};

/// Arguments for `schedule_lock_race`, mirroring the official crank-counter
/// example's `ScheduleIncrementArgs`.
#[derive(AnchorSerialize, AnchorDeserialize)]
pub struct ScheduleLockArgs {
    /// Task id (unique per scheduling authority). By convention the race
    /// id is used, so each race has at most one lock task per authority.
    pub task_id: i64,
    /// How often the task fires `crank_lock_race`, in milliseconds. The
    /// instruction is a no-op until the race's betting window has ended,
    /// so a short interval simply polls the deadline.
    pub execution_interval_millis: i64,
    /// How many times the task fires before it is dropped. Size it to
    /// cover the betting window at the chosen interval (plus slack for
    /// the final locking execution); post-lock executions are no-ops.
    pub iterations: i64,
}

/// Register the automatic lock for a race with the Ephemeral Rollup's task
/// scheduler (the "crank"), following the official crank-counter example's
/// `schedule_increment`: build the instruction to be executed later
/// (`crank_lock_race` for this race) and hand it to the magic program as a
/// `ScheduleTask` request (the instruction the SDK's `ScheduleCrankCpi`
/// builds — see the handler for why it is constructed directly). Runs
/// inside the ER, where the race lives while betting is open.
///
/// The scheduled instruction is unsigned by design; the only signer it
/// carries is the crank signer PDA for this instruction's payer (the task
/// authority) — the scheduler signs with that PDA when it executes the
/// task, and `crank_lock_race` verifies it. Note the crank can only drive
/// instructions that need no wallet signature and no rent payment, which
/// is why it locks races but cannot create them: `initialize_race` needs
/// a funding signer, so race creation stays an operator-signed action.
#[derive(Accounts)]
#[instruction(race_id: u64, args: ScheduleLockArgs)]
pub struct ScheduleLockRace<'info> {
    /// CHECK: the magic program, used for the crank CPI.
    pub magic_program: UncheckedAccount<'info>,
    /// The task authority: the crank task is registered under this
    /// signer, and the crank signer PDA is derived from it.
    #[account(mut)]
    pub payer: Signer<'info>,
    /// CHECK: the crank signer PDA for the payer; validated against the
    /// derivation so the scheduled instruction names the real PDA.
    #[account(
        constraint = crank_signer.key() == crank_signer_pda(&payer.key())
            @ DeadHeatError::InvalidCrankSigner
    )]
    pub crank_signer: UncheckedAccount<'info>,
    /// CHECK: the race PDA, passed through to the scheduled instruction.
    /// Unchecked (mirroring the crank-counter example) to avoid Anchor
    /// re-serializing the account around the scheduling CPI.
    #[account(
        mut,
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump
    )]
    pub race: UncheckedAccount<'info>,
    /// CHECK: the VRF oracle queue, passed through to the scheduled
    /// instruction.
    #[account(mut)]
    pub oracle_queue: UncheckedAccount<'info>,
    /// CHECK: the program identity PDA, passed through to the scheduled
    /// instruction, where it signs the VRF request via PDA seeds (see
    /// `crank_lock_race`). Read-only, exactly as the `#[vrf]` macro
    /// declares it in `lock_race`/`crank_lock_race`.
    #[account(seeds = [b"identity"], bump)]
    pub program_identity: UncheckedAccount<'info>,
    /// CHECK: the VRF program, passed through to the scheduled
    /// instruction (which validates it as a `Program` on execution).
    pub vrf_program: UncheckedAccount<'info>,
    /// CHECK: the slot hashes sysvar, passed through to the scheduled
    /// instruction (which validates its address on execution).
    pub slot_hashes: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler<'info>(
    ctx: Context<'info, ScheduleLockRace<'info>>,
    race_id: u64,
    args: ScheduleLockArgs,
) -> Result<()> {
    // The instruction the scheduler will execute on cadence. Account
    // order must match `CrankLockRace`'s account list exactly (its own
    // fields, then the `#[vrf]`-injected program_identity / vrf_program /
    // slot_hashes / system_program). The crank signer is the sole signer
    // and is read-only — the only signer shape the scheduler accepts.
    // `program_identity` is read-only, matching `CrankLockRace`'s own
    // account declaration: at execution it only signs the VRF request
    // (via PDA seeds), while the request's payer is the crank signer
    // itself (see `crank_lock_race`).
    let lock_ix = Instruction {
        program_id: crate::ID,
        accounts: vec![
            AccountMeta::new_readonly(ctx.accounts.crank_signer.key(), true),
            AccountMeta::new_readonly(ctx.accounts.payer.key(), false),
            AccountMeta::new(ctx.accounts.race.key(), false),
            AccountMeta::new(ctx.accounts.oracle_queue.key(), false),
            AccountMeta::new_readonly(ctx.accounts.program_identity.key(), false),
            AccountMeta::new_readonly(ctx.accounts.vrf_program.key(), false),
            AccountMeta::new_readonly(ctx.accounts.slot_hashes.key(), false),
            AccountMeta::new_readonly(ctx.accounts.system_program.key(), false),
        ],
        data: anchor_lang::InstructionData::data(&crate::instruction::CrankLockRace { race_id }),
    };

    // Hand the task to the magic program. This is exactly what the SDK's
    // `ScheduleCrankCpi::invoke()` builds and invokes (a bincode
    // `MagicBlockInstruction::ScheduleTask` instruction, payer first,
    // then the task's accounts); it is spelled out here because
    // `ScheduleCrankCpi`'s borrowed-`AccountInfo` API
    // (`&'a AccountInfo<'a>` for every account, one shared invariant
    // lifetime) cannot be satisfied from an Anchor accounts struct — the
    // official example only compiles against the SDK's git revision,
    // whose crank API differs from the published 0.16.2 used here.
    let instruction_accounts = [
        ctx.accounts.payer.to_account_info(),
        ctx.accounts.crank_signer.to_account_info(),
        ctx.accounts.race.to_account_info(),
        ctx.accounts.oracle_queue.to_account_info(),
        ctx.accounts.program_identity.to_account_info(),
        ctx.accounts.vrf_program.to_account_info(),
        ctx.accounts.slot_hashes.to_account_info(),
        ctx.accounts.system_program.to_account_info(),
    ];
    let mut schedule_accounts = Vec::with_capacity(1 + instruction_accounts.len());
    schedule_accounts.push(AccountMeta::new(ctx.accounts.payer.key(), true));
    schedule_accounts.extend(instruction_accounts.iter().map(|ai| AccountMeta {
        pubkey: *ai.key,
        is_signer: ai.is_signer,
        is_writable: ai.is_writable,
    }));
    let schedule_ix = Instruction::new_with_bincode(
        ctx.accounts.magic_program.key(),
        &MagicBlockInstruction::ScheduleTask(ScheduleTaskArgs {
            task_id: args.task_id,
            execution_interval_millis: args.execution_interval_millis,
            iterations: args.iterations,
            instructions: vec![lock_ix],
        }),
        schedule_accounts,
    );
    invoke(&schedule_ix, &instruction_accounts)?;

    msg!(
        "Scheduled crank lock for race {} (task {}, every {} ms x {})",
        race_id,
        args.task_id,
        args.execution_interval_millis,
        args.iterations
    );
    Ok(())
}
