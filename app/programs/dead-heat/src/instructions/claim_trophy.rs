use anchor_lang::prelude::*;
use mpl_core::instructions::CreateV2CpiBuilder;
use mpl_core::types::{Attribute, Attributes, Plugin, PluginAuthority, PluginAuthorityPair};

use crate::{
    Bet, DeadHeatError, Race, RaceState, BET_SEED, MPL_CORE_ID, RACE_SEED,
    TROPHY_AUTHORITY_SEED, TROPHY_SEED, TROPHY_URI, TROPHY_URI_DEAD_HEAT,
};

/// Claim the trophy collectible for a winning bet (gachapon pattern,
/// following MagicBlock's official gachapon example): a Metaplex Core
/// asset minted to the bettor via CPI into the Core program.
///
/// Eligibility, checked in order: the race is Settled; the bet backed
/// the winning horse; the bet's payout has already been claimed
/// (`claim_payout` first — the trophy commemorates a paid win); and no
/// trophy has been claimed for this Bet PDA yet. One trophy per winning
/// Bet PDA, ever — the trophy asset's address is itself a PDA of this
/// program derived from (race, bettor), the same pair that identifies
/// the Bet PDA, so a second mint to a different address is impossible
/// by construction as well as by the flag.
///
/// The asset is created with an Attributes plugin recording the race id
/// and the winning horse, and its update authority is a PDA of this
/// program (`TROPHY_AUTHORITY_SEED`) — trophy metadata can only ever be
/// changed through this program. The bettor pays the mint's rent/fees.
/// The metadata URI is `TROPHY_URI_DEAD_HEAT` when the race was a dead
/// heat decided by the sudden-death sprint, else `TROPHY_URI`.
///
/// Runs on the base layer (Metaplex Core lives there; the race must
/// already be undelegated and Settled).
#[derive(Accounts)]
#[instruction(race_id: u64)]
pub struct ClaimTrophy<'info> {
    #[account(
        seeds = [RACE_SEED, race_id.to_le_bytes().as_ref()],
        bump = race.bump
    )]
    pub race: Account<'info, Race>,
    #[account(
        mut,
        seeds = [BET_SEED, race.key().as_ref(), bettor.key().as_ref()],
        bump = bet.bump,
        constraint = bet.race == race.key() @ DeadHeatError::InvalidBetAccount,
        constraint = bet.bettor == bettor.key() @ DeadHeatError::InvalidBetAccount
    )]
    pub bet: Account<'info, Bet>,
    #[account(mut)]
    pub bettor: Signer<'info>,
    /// CHECK: the trophy asset account, created by Metaplex Core during
    /// this instruction. Its address is a PDA of this program (seeds
    /// checked by Anchor); the program signs for it in the Core CPI.
    #[account(
        mut,
        seeds = [TROPHY_SEED, race.key().as_ref(), bettor.key().as_ref()],
        bump
    )]
    pub trophy_asset: UncheckedAccount<'info>,
    /// CHECK: update-authority PDA for trophy assets (seeds checked by
    /// Anchor); signs the Core CPI alongside the asset.
    #[account(
        seeds = [TROPHY_AUTHORITY_SEED],
        bump
    )]
    pub trophy_authority: UncheckedAccount<'info>,
    /// CHECK: the Metaplex Core program, pinned by address.
    #[account(address = MPL_CORE_ID)]
    pub mpl_core_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

pub fn handler(ctx: Context<ClaimTrophy>, race_id: u64) -> Result<()> {
    let race = &ctx.accounts.race;
    require!(
        race.state == RaceState::Settled,
        DeadHeatError::RaceNotSettled
    );
    let bet = &ctx.accounts.bet;
    require!(bet.applied, DeadHeatError::BetNotApplied);
    require!(
        bet.horse == race.winning_horse,
        DeadHeatError::NotWinningBet
    );
    require!(bet.claimed, DeadHeatError::PayoutNotClaimed);
    require!(!bet.trophy_claimed, DeadHeatError::TrophyAlreadyClaimed);

    // Mark claimed before the CPI (checks-effects-interactions).
    ctx.accounts.bet.trophy_claimed = true;

    let race_key = race.key();
    let bettor_key = ctx.accounts.bettor.key();
    let asset_seeds: &[&[u8]] = &[
        TROPHY_SEED,
        race_key.as_ref(),
        bettor_key.as_ref(),
        &[ctx.bumps.trophy_asset],
    ];
    let authority_seeds: &[&[u8]] = &[TROPHY_AUTHORITY_SEED, &[ctx.bumps.trophy_authority]];
    let signer_seeds: &[&[&[u8]]] = &[asset_seeds, authority_seeds];

    let attributes = vec![
        Attribute {
            key: "game".to_string(),
            value: "DEAD HEAT".to_string(),
        },
        Attribute {
            key: "race".to_string(),
            value: race_id.to_string(),
        },
        Attribute {
            key: "horse".to_string(),
            value: race.winning_horse.to_string(),
        },
    ];

    // Dead-heat races award the special sudden-death trophy metadata;
    // ordinary wins use the regular race-winner metadata.
    let trophy_uri = if race.dead_heat {
        TROPHY_URI_DEAD_HEAT
    } else {
        TROPHY_URI
    };

    CreateV2CpiBuilder::new(&ctx.accounts.mpl_core_program.to_account_info())
        .asset(&ctx.accounts.trophy_asset.to_account_info())
        .authority(Some(&ctx.accounts.trophy_authority.to_account_info()))
        .payer(&ctx.accounts.bettor.to_account_info())
        .owner(Some(&ctx.accounts.bettor.to_account_info()))
        .update_authority(Some(&ctx.accounts.trophy_authority.to_account_info()))
        .system_program(&ctx.accounts.system_program.to_account_info())
        .name(format!("DEAD HEAT Race {race_id} Winner"))
        .uri(trophy_uri.to_string())
        .plugins(vec![PluginAuthorityPair {
            plugin: Plugin::Attributes(Attributes {
                attribute_list: attributes,
            }),
            authority: Some(PluginAuthority::UpdateAuthority),
        }])
        .invoke_signed(signer_seeds)?;

    msg!(
        "Trophy claimed for race {} by {} (asset {})",
        race_id,
        bettor_key,
        ctx.accounts.trophy_asset.key()
    );
    Ok(())
}
