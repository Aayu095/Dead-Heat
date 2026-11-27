/**
 * The chain layer sits behind ONE adapter interface. The demo adapter
 * (local mirror of the program's state machine) and the devnet adapter
 * (real Anchor/gum/ER wiring) expose the exact same surface, so the UI
 * and the Phaser scene never know which one is driving them.
 */

export type RaceStateName = 'Betting' | 'Locked' | 'Settled';
export type AdapterMode = 'demo' | 'devnet';

export interface BetView {
  bettor: string;
  /** Display name in demo mode (the demo flow bettors); undefined on-chain. */
  demoName?: string;
  horse: number; // 0..7
  amountLamports: number;
  applied: boolean;
  mine: boolean;
  /** Step 20 (devnet reads): the payout has been claimed on-chain. */
  claimed?: boolean;
  /** Step 20 (devnet reads): the trophy has been claimed on-chain. */
  trophyClaimed?: boolean;
}

/**
 * Step 20 — one unclaimed WIN belonging to the connected player, as
 * surfaced at the persistent COLLECT counter. Demo mode: the world's
 * pending-claims ledger (persisted locally). Devnet: the player's own
 * Bet accounts on settled races whose payout (and/or trophy) has not
 * been claimed yet — inherently persistent, because it lives on-chain.
 */
export interface PendingClaim {
  raceId: number;
  /** The winning horse the player backed. */
  horse: number;
  stakeLamports: number;
  /** Lamports still to collect (0 when only a trophy remains). */
  payoutLamports: number;
  deadHeat: boolean;
  /** A trophy can be claimed with this win (any winner, on-chain). */
  trophy: boolean;
  trophyClaimed: boolean;
}

/** Step 20 — the outcome of a collect-all at the COLLECT counter. */
export interface ClaimResult {
  claimedLamports: number;
  trophies: number;
  raceIds: number[];
}

/**
 * Step 20 — one of the player's own bets, reconciled against its
 * race's outcome (the MY HISTORY ledger's row shape).
 */
export interface MyBetRecord {
  raceId: number;
  horse: number;
  stakeLamports: number;
  status: 'open' | 'won' | 'lost' | 'rolled';
  /** Gross payout entitlement when status is 'won' (incl. jackpot fold-in). */
  payoutLamports: number;
  deadHeat: boolean;
  payoutClaimed: boolean;
  trophyClaimed: boolean;
}

export interface RaceView {
  raceId: number;
  state: RaceStateName;
  totalPotLamports: number;
  /** perHorseLamports[horse] = lamports staked on that horse. */
  perHorseLamports: number[];
  /** Unix seconds when betting closes; null when no window was set. */
  closesAtUnix: number | null;
  seedRevealed: boolean;
  /** The revealed VRF seed (32 bytes) once the callback has landed. */
  seed: Uint8Array | null;
  /** Program-derived winner (post-sprint for dead heats); set only when seedRevealed. */
  winningHorse: number | null;
  /** Step 12: true when this race dead-heated (revealed races only). */
  deadHeat: boolean;
  /** Step 12: the other sudden-death finalist, when `deadHeat`. */
  tiedRival: number | null;
  /** Step 12: the Golden Jackpot balance (lamports) as of this view. */
  jackpotLamports: number;
  /** Step 12: jackpot lamports folded into THIS race at settle (0 until then). */
  jackpotAddedLamports: number;
  /**
   * Step 12 (global loop): unix seconds when the NEXT race opens, while
   * this race is the settled current one. Null outside the global loop.
   */
  nextRaceOpensAtUnix: number | null;
  /** sha256 commitment stored at lock time (hex), when known. */
  seedCommitHex: string | null;
  bets: BetView[];
}

/** One completed race, as recorded for the form guide / history strip. */
export interface CompletedRaceRecord {
  raceId: number;
  /** Full finishing order (order[0] === winner) — from the race's own seed. */
  order: number[];
  winner: number;
  totalPotLamports: number;
  /** Jackpot lamports this race paid out on top of its pot (0 if none). */
  jackpotAddedLamports: number;
  /** Pot lamports this race rolled INTO the jackpot (0 unless unbacked winner). */
  jackpotRolledLamports: number;
  deadHeat: boolean;
}

/** One horse's line in the FORM GUIDE — computed from real races only. */
export interface HorseForm {
  horse: number;
  starts: number;
  wins: number;
  /** Win percentage (0–100, rounded); 0 when the horse has no starts. */
  winPct: number;
  /** Last ≤5 finishing positions, chronological (most recent LAST). */
  lastFive: number[];
  /** One-line pattern note from the real data; null when data is thin. */
  note: string | null;
}

export interface RaceHistoryEntry {
  raceId: number;
  winner: number;
  totalPotLamports: number;
  jackpotAddedLamports: number;
  jackpotRolledLamports: number;
  deadHeat: boolean;
  order: number[];
}

export interface FormGuideData {
  /** Where the records came from — shown honestly in the panel. */
  source: AdapterMode;
  /** Number of completed races the guide is built from. */
  totalRaces: number;
  horses: HorseForm[];
  /** Most recent first. */
  history: RaceHistoryEntry[];
}

export type AdapterEvent =
  | { type: 'race'; race: RaceView }
  | { type: 'balance'; lamports: number }
  | { type: 'feed'; message: string }
  | { type: 'session'; active: boolean };

export interface ChainAdapter {
  readonly mode: AdapterMode;
  /** Connect the wallet (Phantom on devnet; a stored demo identity locally). */
  connectWallet(): Promise<string>;
  walletAddress(): string | null;
  getBalanceLamports(): Promise<number>;
  /** Current race snapshot, or null when no race exists yet. */
  fetchRace(raceId: number): Promise<RaceView | null>;
  /**
   * Full bet flow. On-chain this is open_bet (base, wallet) → delegate_bet
   * (base, wallet) → apply_bet (ER, session-signed when a session exists).
   * In demo mode it applies instantly to the local tote.
   */
  placeBet(raceId: number, horse: number, amountLamports: number): Promise<void>;
  /** Create the session (one wallet approval) if none is active. */
  ensureSession(): Promise<boolean>;
  hasSession(): boolean;
  /**
   * Start a fresh race with a betting window. On-chain this is the OPERATOR
   * flow (initialize_race → delegate_race → schedule_lock_race for the crank).
   * In demo mode it just opens the next local race.
   */
  startRace(raceId: number, windowSecs: number): Promise<void>;
  /** Called by the UI once the race animation has been shown (demo bookkeeping). */
  completeRace(raceId: number): Promise<void>;
  subscribe(cb: (e: AdapterEvent) => void): () => void;
  /**
   * Step 12 (optional): the adapter's CURRENT race, whatever its id —
   * the global loop advances race ids on its own, so a visitor (or a
   * polling UI) joins the race that is live right now.
   */
  fetchCurrentRace?(): Promise<RaceView | null>;
  /** Step 12 (optional): the Golden Jackpot balance in lamports. */
  fetchJackpotLamports?(): Promise<number>;
  /**
   * Step 12 (optional): the FORM GUIDE + race history, built ONLY from
   * actually completed races (never invented statistics).
   */
  fetchFormGuide?(): Promise<FormGuideData | null>;
  /**
   * Step 20 (optional): the player's unclaimed winnings + trophies,
   * across ALL races (not just the current one) — the COLLECT
   * counter's data source. Empty when there is nothing to collect.
   */
  fetchPendingClaims?(): Promise<PendingClaim[]>;
  /** Step 20 (optional): collect everything pending (payouts first,
   *  then trophies — the program requires the payout claim first). */
  claimPending?(): Promise<ClaimResult>;
  /**
   * Step 20 (optional, devnet): ALL of the player's applied bets with
   * their reconciled outcomes — the MY HISTORY ledger's backfill
   * for bets placed in earlier sessions.
   */
  fetchMyBets?(): Promise<MyBetRecord[]>;
}
