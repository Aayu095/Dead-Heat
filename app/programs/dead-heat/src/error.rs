use anchor_lang::prelude::*;

#[error_code]
pub enum DeadHeatError {
    #[msg("Horse index out of range")]
    InvalidHorse,
    #[msg("Bet amount must be greater than zero")]
    ZeroAmount,
    #[msg("Race is not open for betting")]
    RaceNotOpen,
    #[msg("Total pot overflow")]
    PotOverflow,
    #[msg("Race is not in the Betting state")]
    RaceNotBetting,
    #[msg("Race is not in the Locked state")]
    RaceNotLocked,
    #[msg("Seed already revealed for this race")]
    SeedAlreadyRevealed,
    #[msg("Signer is not the crank signer PDA for this authority")]
    InvalidCrankSigner,
    #[msg("Race is not in the Settled state")]
    RaceNotSettled,
    #[msg("Seed has not been revealed for this race yet")]
    SeedNotRevealed,
    #[msg("Bet was never applied into the race's tote")]
    BetNotApplied,
    #[msg("This bet's payout has already been claimed")]
    AlreadyClaimed,
    #[msg("Bet did not back the winning horse")]
    NotWinningBet,
    #[msg("Account passed to settlement is not an applied bet of this race")]
    InvalidBetAccount,
    #[msg("Settlement must be given every applied bet account of the race")]
    BetCountMismatch,
    #[msg("Claim the payout before claiming the trophy")]
    PayoutNotClaimed,
    #[msg("This bet's trophy has already been claimed")]
    TrophyAlreadyClaimed,
    #[msg("This race's pot rolled over into the Golden Jackpot; no payout is claimable")]
    RolledOver,
}
