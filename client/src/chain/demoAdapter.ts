/**
 * DEMO adapter — a local, honest mirror of the dead_heat program.
 *
 * It reproduces the program's state machine (Betting → Locked → Settled),
 * its pot accounting (stakes accumulate into the race pot; one bet per
 * bettor per race, because the Bet PDA is [bet, race, bettor]), its
 * commit→reveal seed flow (a sha256 commitment exists before betting
 * closes; the seed is revealed only at lock), and its winner derivation
 * (`deriveRaceOutcome`, the same function the program runs on-chain).
 *
 * What it is NOT: no lamports move, no transactions exist. The balance is
 * demo scrip, the extra tote flow is labelled DEMO FLOW, and the UI tags
 * the whole mode "LOCAL DEMO". Demo settlement credits the pari-mutuel
 * payout instantly so the loop can be played end-to-end; the on-chain
 * settlement lives in the program's settle_race / claim_payout
 * instructions (Step 7, proven in the MagicSVM suite).
 *
 * SHARED WORLDS (Step 7): the race state lives in a `DemoWorld`. A lone
 * `new DemoAdapter()` owns a private world with the built-in DEMO FLOW
 * bettors enabled — exactly the original behaviour. Several adapters can
 * share one world with distinct identities (the bot engine does this):
 * each adapter then bets as its own bettor through the same placeBet
 * path a human uses, balances are kept per identity, and the built-in
 * flow can be switched off so the tote is filled by real adapter bets.
 *
 * STEP 12B: the world mirrors derivation v2 + settlement v2 exactly —
 * the winner is `deriveRaceOutcome(seed).winner` (a dead heat is settled
 * by its sudden-death sprint, never by two payouts); a race whose winner
 * has NO backers rolls its whole pot into the GOLDEN JACKPOT (no
 * refunds — the Step 7 refund path is gone, as on-chain), and the next
 * backed race pays out of pot + jackpot. Every settled race is recorded
 * (full finishing order from its own seed) for the FORM GUIDE, persisted
 * alongside the jackpot. With `globalLoop` on, the world is a keeper:
 * races run back-to-back (settle → intermission → next race opens on
 * its own; a locked race the UI never completes settles itself), so
 * everyone who opens the page joins the one current shared race.
 */
import { deriveRaceOutcome, toHex } from '../shared/derive.ts';
import { simulateRace } from '../game/raceSim.ts';
import { buildFormGuide } from '../shared/form.ts';
import type {
  AdapterEvent,
  BetView,
  ChainAdapter,
  ClaimResult,
  CompletedRaceRecord,
  FormGuideData,
  PendingClaim,
  RaceView,
} from './types';

const DEMO_START_BALANCE = 10_000_000_000; // 10 SOL of demo scrip
const DEMO_WALLET = 'DemoP1ayer111111111111111111111111111111111';
const PLAYER_BALANCE_KEY = 'dh-demo-balance';
const JACKPOT_KEY = 'dh-demo-jackpot';
const HISTORY_KEY = 'dh-demo-history';
const HISTORY_CAP = 200;
/** Step 20: unclaimed winnings held at the COLLECT counter, per identity. */
const PENDING_KEY = 'dh-demo-pending';

/** Step 20: one held payout in the world's pending-claims ledger. */
interface StoredPending {
  identity: string;
  raceId: number;
  horse: number;
  stakeLamports: number;
  payoutLamports: number;
  deadHeat: boolean;
}

interface StorageLike {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

function defaultStorage(): StorageLike {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* storage unavailable (Node smoke test, privacy mode) */
  }
  const mem = new Map<string, string>();
  return {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => void mem.set(k, v),
  };
}

const FLOW_BETTORS = ['Kavya', 'Rohan', 'Meera', 'Arjun', 'Sana', 'Vikram', 'Ira', 'Dev'];
const FLOW_AMOUNTS = [50_000_000, 100_000_000, 150_000_000, 250_000_000, 400_000_000, 600_000_000];

interface DemoBet extends BetView {
  at: number;
}

interface DemoRace {
  raceId: number;
  state: 'Betting' | 'Locked' | 'Settled';
  closesAtUnix: number;
  seed: Uint8Array;
  seedCommitHex: string;
  bets: DemoBet[];
  timers: ReturnType<typeof setTimeout>[];
  /** Jackpot lamports folded into this race at settle (settlement v2). */
  jackpotAdded: number;
  /** Pot lamports this race rolled into the jackpot at settle. */
  rolledAmount: number;
}

/** World-internal events; adapters translate them for their identity. */
type WorldEvent =
  | { kind: 'race' }
  | { kind: 'feed'; message: string; identity?: string }
  | { kind: 'balance'; identity: string; lamports: number }
  | { kind: 'bet'; identity: string; displayName?: string; horse: number; amountLamports: number };

export interface DemoWorldOptions {
  /** Built-in DEMO FLOW bettors (default true for a standalone world). */
  flowEnabled?: boolean;
  storage?: StorageLike;
  /**
   * Keeper-style GLOBAL LOOP: after a race settles, the next race opens
   * on its own after the intermission, forever — one shared race that
   * every visitor joins. A locked race the UI never completes settles
   * itself after `autoSettleSecs` so the loop can never stall.
   */
  globalLoop?: boolean;
  /** Seconds between a settle and the next race opening (default 12). */
  intermissionSecs?: number;
  /**
   * Seconds after lock before an uncompleted race settles itself
   * (default 75). Step 19: the long course's worst-case staging — a
   * dead heat at the slowest tie time, duel and all — measures
   * ~42 s from lock, which left the old 45 s backstop under 3 s of
   * headroom on a perfect client; 75 s restores a wide margin. The
   * healthy path never waits for it: the scene's onFinish settles
   * the race the moment the presentation completes.
   */
  autoSettleSecs?: number;
  /**
   * Harness hook (screenshots/CI): return a fixed 32-byte seed for a
   * race instead of drawing a random one. Null = draw randomly.
   */
  seedOverride?: (raceId: number) => Uint8Array | null;
}

/**
 * The shared demo world: one race, one tote, many bettors. All state
 * transitions and accounting live here so every adapter attached to the
 * world sees (and bets into) the same race.
 */
export class DemoWorld {
  private storage: StorageLike;
  private flowEnabled: boolean;
  private globalLoop: boolean;
  private intermissionSecs: number;
  private autoSettleSecs: number;
  private seedOverride?: (raceId: number) => Uint8Array | null;
  private listeners = new Set<(e: WorldEvent) => void>();
  private race: DemoRace | null = null;
  /** The Golden Jackpot balance (lamports) — persisted, like balances. */
  private jackpotLamports: number;
  /** Completed-race records for the FORM GUIDE — persisted, capped. */
  private history: CompletedRaceRecord[];
  /**
   * Step 20 — the COLLECT counter's ledger. Identities registered for
   * MANUAL claims (the human player's adapter) do NOT get their demo
   * payouts banked at settle; the payout is held here, persisted, and
   * waits at the counter until they collect it — across races and
   * across sessions, exactly like an unclaimed on-chain payout. Every
   * other identity (bots, the smoke harness) keeps the original
   * instant-credit behaviour.
   */
  private manualClaimIdentities = new Set<string>();
  private pendingClaims: StoredPending[] = [];
  /** Global loop bookkeeping. */
  private nextRaceId: number | null = null;
  private lastWindowSecs = 60;
  private nextRaceOpensAtUnix: number | null = null;

  constructor(options: DemoWorldOptions = {}) {
    this.storage = options.storage ?? defaultStorage();
    this.flowEnabled = options.flowEnabled ?? true;
    this.globalLoop = options.globalLoop ?? false;
    this.intermissionSecs = options.intermissionSecs ?? 12;
    this.autoSettleSecs = options.autoSettleSecs ?? 75;
    this.seedOverride = options.seedOverride;
    this.jackpotLamports = Number(this.storage.getItem(JACKPOT_KEY) ?? '0') || 0;
    this.history = [];
    try {
      const raw = this.storage.getItem(HISTORY_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as CompletedRaceRecord[];
        if (Array.isArray(parsed)) this.history = parsed.slice(-HISTORY_CAP);
      }
    } catch {
      this.history = [];
    }
    try {
      const rawPending = this.storage.getItem(PENDING_KEY);
      if (rawPending) {
        const parsed = JSON.parse(rawPending) as StoredPending[];
        if (Array.isArray(parsed)) this.pendingClaims = parsed;
      }
    } catch {
      this.pendingClaims = [];
    }
  }

  // ------------------------------------------------------------ jackpot + history
  getJackpotLamports(): number {
    return this.jackpotLamports;
  }
  private persistJackpot(): void {
    this.storage.setItem(JACKPOT_KEY, String(this.jackpotLamports));
  }
  historyRecords(): CompletedRaceRecord[] {
    return this.history;
  }

  // ------------------------------------------------- Step 20: COLLECT ledger
  /** Opt an identity into manual claims (the human player's adapter). */
  registerManualClaims(identity: string): void {
    this.manualClaimIdentities.add(identity);
  }
  private persistPending(): void {
    try {
      this.storage.setItem(PENDING_KEY, JSON.stringify(this.pendingClaims));
    } catch {
      /* storage unavailable — the in-memory ledger still stands */
    }
  }
  /** This identity's unclaimed winnings, oldest race first. */
  pendingClaimsFor(identity: string): PendingClaim[] {
    return this.pendingClaims
      .filter((p) => p.identity === identity)
      .map((p) => ({
        raceId: p.raceId,
        horse: p.horse,
        stakeLamports: p.stakeLamports,
        payoutLamports: p.payoutLamports,
        deadHeat: p.deadHeat,
        trophy: true, // every demo win carries its trophy, as on-chain
        trophyClaimed: false,
      }));
  }
  /**
   * Collect everything pending for an identity: the held payouts are
   * banked to its demo balance (the demo mirror of claim_payout) and
   * each win's trophy comes with them (claim_trophy). Returns what
   * was collected so the UI can celebrate the exact amounts.
   */
  claimPendingFor(identity: string): ClaimResult {
    const mine = this.pendingClaims.filter((p) => p.identity === identity);
    if (!mine.length) return { claimedLamports: 0, trophies: 0, raceIds: [] };
    const total = mine.reduce((s, p) => s + p.payoutLamports, 0);
    this.pendingClaims = this.pendingClaims.filter((p) => p.identity !== identity);
    this.persistPending();
    if (total > 0) this.setBalance(identity, this.getBalance(identity) + total);
    return {
      claimedLamports: total,
      trophies: mine.length,
      raceIds: mine.map((p) => p.raceId),
    };
  }
  private recordHistory(rec: CompletedRaceRecord): void {
    this.history.push(rec);
    if (this.history.length > HISTORY_CAP) {
      this.history = this.history.slice(-HISTORY_CAP);
    }
    try {
      this.storage.setItem(HISTORY_KEY, JSON.stringify(this.history));
    } catch {
      /* storage full/unavailable — the in-memory record still stands */
    }
  }

  subscribe(cb: (e: WorldEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit(e: WorldEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }
  private feed(message: string, identity?: string): void {
    this.emit({ kind: 'feed', message, identity });
  }

  // ------------------------------------------------------------ balances
  balanceKey(identity: string): string {
    return identity === DEMO_WALLET ? PLAYER_BALANCE_KEY : `${PLAYER_BALANCE_KEY}:${identity}`;
  }
  getBalance(identity: string): number {
    const raw = this.storage.getItem(this.balanceKey(identity));
    return raw === null ? DEMO_START_BALANCE : Number(raw);
  }
  setBalance(identity: string, lamports: number): void {
    this.storage.setItem(this.balanceKey(identity), String(lamports));
    this.emit({ kind: 'balance', identity, lamports });
  }

  // ------------------------------------------------------------ race lifecycle
  async startRace(raceId: number, windowSecs: number): Promise<void> {
    if (this.race && this.race.state === 'Betting') {
      throw new Error(`Race ${this.race.raceId} is still open for betting`);
    }
    const override = this.seedOverride?.(raceId) ?? null;
    const seed = override ? new Uint8Array(override) : new Uint8Array(32);
    if (!override) crypto.getRandomValues(seed);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', seed));
    const race: DemoRace = {
      raceId,
      state: 'Betting',
      closesAtUnix: Math.floor(Date.now() / 1000) + windowSecs,
      seed,
      seedCommitHex: toHex(digest),
      bets: [],
      timers: [],
      jackpotAdded: 0,
      rolledAmount: 0,
    };
    this.race = race;
    this.lastWindowSecs = windowSecs;
    this.nextRaceOpensAtUnix = null;
    if (this.globalLoop) this.nextRaceId = raceId + 1;
    this.feed(
      `Race ${raceId} open — seed committed (${race.seedCommitHex.slice(0, 12)}…), winner unknowable until lock.`,
    );

    const schedule = (delayMs: number, fn: () => void) => {
      const t = setTimeout(fn, delayMs);
      (t as unknown as { unref?: () => void }).unref?.();
      race.timers.push(t);
    };
    if (this.flowEnabled) {
      // Demo flow: other "bettors" keep the tote alive so odds move. Their
      // stakes are demo scrip and are labelled DEMO FLOW in the feed.
      const flowCount = 7;
      for (let i = 0; i < flowCount; i++) {
        const atMs = 400 + (windowSecs * 1000 - 3000) * (i / flowCount) + Math.random() * 600;
        schedule(Math.max(250, atMs), () => {
          if (this.race !== race || race.state !== 'Betting') return;
          const name = FLOW_BETTORS[Math.floor(Math.random() * FLOW_BETTORS.length)];
          const horse = Math.floor(Math.random() * 8);
          const amount = FLOW_AMOUNTS[Math.floor(Math.random() * FLOW_AMOUNTS.length)];
          race.bets.push({
            bettor: `demo-flow-${name}`,
            demoName: name,
            horse,
            amountLamports: amount,
            applied: true,
            mine: false,
            at: Date.now(),
          });
          // Step 20: the flow bettors appear in the feed BY NAME, as
          // players at the tote — the mode's LOCAL DEMO tag and the
          // FORM BOOK note carry the honesty about who they are.
          this.feed(`${name} backed #${horse + 1} for ${(amount / 1e9).toFixed(2)} SOL`);
          this.emit({ kind: 'race' });
        });
      }
    }
    // The crank's job, locally: lock exactly when the window ends.
    schedule(windowSecs * 1000, () => void this.lockRace(race));
    this.emit({ kind: 'race' });
  }

  private async lockRace(race: DemoRace): Promise<void> {
    if (this.race !== race || race.state !== 'Betting') return;
    race.state = 'Locked';
    const outcome = deriveRaceOutcome(race.seed);
    if (outcome.deadHeat) {
      this.feed(
        `Betting closed — seed revealed (${toHex(race.seed).slice(0, 12)}…). ` +
          `DEAD HEAT! #${outcome.primaryWinner + 1} and #${outcome.tiedRival + 1} cannot be split — ` +
          `they will duel past the line to settle it. They're off!`,
      );
    } else {
      this.feed(
        `Betting closed — seed revealed (${toHex(race.seed).slice(0, 12)}…), ` +
          `program winner: #${outcome.winner + 1}. They're off!`,
      );
    }
    this.emit({ kind: 'race' });
    if (this.globalLoop) {
      // The keeper never lets the loop stall: if no UI completes this
      // race (tab left on the result banner, nobody watching), the
      // world settles it itself and the festival moves on.
      const t = setTimeout(() => {
        if (this.race === race && race.state === 'Locked') this.completeRace(race.raceId);
      }, this.autoSettleSecs * 1000);
      (t as unknown as { unref?: () => void }).unref?.();
    }
  }

  /**
   * Settle the locked race (settlement v2, mirroring the program):
   * winning bettors split the DISTRIBUTABLE pot — this race's pot plus
   * the whole Golden Jackpot — by the exact pari-mutuel floor rule.
   * When nobody backed the winner there are NO refunds: the whole pot
   * rolls into the Golden Jackpot for the next backed race. The race is
   * recorded for the FORM GUIDE either way, and in the global loop the
   * next race is scheduled to open after the intermission.
   */
  completeRace(raceId: number): void {
    const race = this.race;
    if (!race || race.raceId !== raceId || race.state !== 'Locked') return;
    race.state = 'Settled';
    const outcome = deriveRaceOutcome(race.seed);
    const winner = outcome.winner;
    const view = this.toView(race, DEMO_WALLET);
    const pot = view.totalPotLamports;
    const winnerPool = view.perHorseLamports[winner];
    if (winnerPool === 0) {
      // Rollover: the whole pot joins the Golden Jackpot.
      race.rolledAmount = pot;
      race.jackpotAdded = 0;
      this.jackpotLamports += pot;
      this.persistJackpot();
      this.feed(
        `Race ${raceId}: nobody backed #${winner + 1} — the whole ${(pot / 1e9).toFixed(3)} SOL pot ` +
          `rolls into the GOLDEN JACKPOT (now ${(this.jackpotLamports / 1e9).toFixed(3)} SOL). No refunds.`,
      );
      for (const b of race.bets) {
        if (b.bettor.startsWith('demo-flow-')) continue;
        this.feed(
          `Your stake rolled into the GOLDEN JACKPOT — #${winner + 1} had no backers this race.`,
          b.bettor,
        );
      }
    } else {
      race.jackpotAdded = this.jackpotLamports;
      race.rolledAmount = 0;
      const distributable = pot + this.jackpotLamports;
      if (this.jackpotLamports > 0) {
        this.feed(
          `Race ${raceId}: the GOLDEN JACKPOT folds in — winners split ${(distributable / 1e9).toFixed(3)} SOL ` +
            `(pot ${(pot / 1e9).toFixed(3)} + jackpot ${(this.jackpotLamports / 1e9).toFixed(3)})!`,
        );
        this.jackpotLamports = 0;
        this.persistJackpot();
      }
      const credits = new Map<string, number>();
      for (const b of race.bets) {
        if (b.horse !== winner) continue;
        const credit = Math.floor((b.amountLamports * distributable) / winnerPool);
        if (credit > 0) credits.set(b.bettor, (credits.get(b.bettor) ?? 0) + credit);
      }
      for (const [bettor, credit] of credits) {
        if (bettor.startsWith('demo-flow-')) continue; // flow scrip is not banked
        if (this.manualClaimIdentities.has(bettor)) {
          // Step 20: the human player's payout is NOT banked — it
          // waits at the COLLECT counter until they take it, the way
          // an unclaimed on-chain payout waits in the race account.
          const bet = race.bets.find((b) => b.bettor === bettor);
          this.pendingClaims.push({
            identity: bettor,
            raceId,
            horse: winner,
            stakeLamports: bet?.amountLamports ?? 0,
            payoutLamports: credit,
            deadHeat: outcome.deadHeat,
          });
          this.persistPending();
          this.feed(
            `Race ${raceId}: you won ${(credit / 1e9).toFixed(3)} SOL on #${winner + 1} — ` +
              `it is waiting at the COLLECT counter!`,
            bettor,
          );
          continue;
        }
        this.setBalance(bettor, this.getBalance(bettor) + credit);
        this.feed(
          `Demo payout: ${(credit / 1e9).toFixed(3)} SOL credited on #${winner + 1}.`,
          bettor,
        );
      }
    }
    // The FORM GUIDE record: the full order comes from this race's own
    // seed through the same sim the scene plays — real results only.
    this.recordHistory({
      raceId,
      order: simulateRace(race.seed).order,
      winner,
      totalPotLamports: pot,
      jackpotAddedLamports: race.jackpotAdded,
      jackpotRolledLamports: race.rolledAmount,
      deadHeat: outcome.deadHeat,
    });
    this.emit({ kind: 'race' });
    if (this.globalLoop && this.nextRaceId !== null) {
      // Keeper behaviour: the festival never waits for a click.
      const settledId = raceId;
      const nextId = this.nextRaceId;
      const windowSecs = this.lastWindowSecs;
      this.nextRaceOpensAtUnix = Math.floor(Date.now() / 1000) + this.intermissionSecs;
      const t = setTimeout(() => {
        if (this.race && this.race.raceId === settledId && this.race.state === 'Settled') {
          void this.startRace(nextId, windowSecs).catch(() => undefined);
        }
      }, this.intermissionSecs * 1000);
      (t as unknown as { unref?: () => void }).unref?.();
      this.emit({ kind: 'race' });
    }
  }

  // ------------------------------------------------------------ betting
  placeBet(identity: string, displayName: string | undefined, horse: number, amountLamports: number): void {
    const race = this.race;
    if (!race) throw new Error('No such race');
    if (race.state !== 'Betting') throw new Error('Betting is closed for this race');
    if (horse < 0 || horse > 7) throw new Error('Horse out of range');
    if (amountLamports <= 0) throw new Error('Amount must be positive');
    if (race.bets.some((b) => b.bettor === identity)) {
      throw new Error('One bet per race (the Bet PDA is one per bettor per race)');
    }
    const balance = this.getBalance(identity);
    if (amountLamports > balance) throw new Error('Insufficient demo balance');
    this.setBalance(identity, balance - amountLamports);
    race.bets.push({
      bettor: identity,
      demoName: displayName,
      horse,
      amountLamports,
      applied: true,
      mine: false, // views re-derive `mine` per viewer identity
      at: Date.now(),
    });
    this.emit({ kind: 'bet', identity, displayName, horse, amountLamports });
    this.emit({ kind: 'race' });
  }

  // ------------------------------------------------------------ reads
  currentRace(): DemoRace | null {
    return this.race;
  }

  toView(race: DemoRace, viewerIdentity: string): RaceView {
    const perHorse = new Array(8).fill(0) as number[];
    let total = 0;
    for (const b of race.bets) {
      perHorse[b.horse] += b.amountLamports;
      total += b.amountLamports;
    }
    const revealed = race.state !== 'Betting';
    const outcome = revealed ? deriveRaceOutcome(race.seed) : null;
    return {
      raceId: race.raceId,
      state: race.state,
      totalPotLamports: total,
      perHorseLamports: perHorse,
      closesAtUnix: race.closesAtUnix,
      seedRevealed: revealed,
      seed: revealed ? race.seed : null,
      winningHorse: outcome ? outcome.winner : null,
      deadHeat: outcome ? outcome.deadHeat : false,
      tiedRival: outcome && outcome.deadHeat ? outcome.tiedRival : null,
      jackpotLamports: this.jackpotLamports,
      jackpotAddedLamports: race.jackpotAdded,
      nextRaceOpensAtUnix:
        this.globalLoop && race.state === 'Settled' && this.race === race
          ? this.nextRaceOpensAtUnix
          : null,
      seedCommitHex: race.seedCommitHex,
      bets: race.bets.map(({ at: _at, ...b }) => ({ ...b, mine: b.bettor === viewerIdentity })),
    };
  }
}

export interface DemoAdapterOptions {
  /** Shared world; omit for a private world (original standalone behaviour). */
  world?: DemoWorld;
  /** This adapter's bettor identity (default: the demo player wallet). */
  identity?: string;
  /** Display name attached to this adapter's bets (bots pass "BOT · …"). */
  displayName?: string;
  storage?: StorageLike;
  /** Keeper-style global loop for a private world (see DemoWorldOptions). */
  globalLoop?: boolean;
  /** Harness seed hook for a private world (see DemoWorldOptions). */
  seedOverride?: (raceId: number) => Uint8Array | null;
  /**
   * Step 20: hold this identity's winnings at the COLLECT counter
   * instead of banking them at settle (the human player's adapter
   * opts in; bots and test harnesses keep instant credit).
   */
  manualClaims?: boolean;
}

export class DemoAdapter implements ChainAdapter {
  readonly mode = 'demo' as const;
  private world: DemoWorld;
  private identity: string;
  private displayName?: string;
  private listeners = new Set<(e: AdapterEvent) => void>();
  private wallet: string | null = null;
  private sessionActive = false;

  constructor(options: DemoAdapterOptions = {}) {
    this.identity = options.identity ?? DEMO_WALLET;
    this.displayName = options.displayName;
    this.world =
      options.world ??
      new DemoWorld({
        storage: options.storage,
        flowEnabled: true,
        globalLoop: options.globalLoop,
        seedOverride: options.seedOverride,
      });
    if (options.manualClaims) this.world.registerManualClaims(this.identity);
    this.world.subscribe((e) => this.onWorldEvent(e));
  }

  // ------------------------------------------------------------ events
  subscribe(cb: (e: AdapterEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit(e: AdapterEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }
  private feed(message: string): void {
    this.emit({ type: 'feed', message });
  }

  private onWorldEvent(e: WorldEvent): void {
    switch (e.kind) {
      case 'race': {
        const race = this.world.currentRace();
        if (race) this.emit({ type: 'race', race: this.world.toView(race, this.identity) });
        break;
      }
      case 'feed':
        // Broadcast feeds reach everyone; identity-tagged feeds (payouts,
        // payouts) reach only the bettor they belong to.
        if (e.identity === undefined || e.identity === this.identity) {
          this.feed(e.message);
        }
        break;
      case 'balance':
        if (e.identity === this.identity) {
          this.emit({ type: 'balance', lamports: e.lamports });
        }
        break;
      case 'bet': {
        const amount = (e.amountLamports / 1e9).toFixed(2);
        if (e.identity === this.identity) {
          this.feed(
            this.displayName
              ? `${this.displayName} backed #${e.horse + 1} for ${amount} SOL`
              : `You backed #${e.horse + 1} for ${amount} SOL`,
          );
        } else if (e.displayName) {
          this.feed(`${e.displayName} backed #${e.horse + 1} for ${amount} SOL`);
        }
        break;
      }
    }
  }

  // ------------------------------------------------------------ wallet
  async connectWallet(): Promise<string> {
    this.wallet = this.identity;
    this.emit({ type: 'balance', lamports: await this.getBalanceLamports() });
    return this.wallet;
  }
  walletAddress(): string | null {
    return this.wallet;
  }
  async getBalanceLamports(): Promise<number> {
    return this.world.getBalance(this.identity);
  }

  // ------------------------------------------------------------ session
  hasSession(): boolean {
    return this.sessionActive;
  }
  async ensureSession(): Promise<boolean> {
    // Demo mirror of the one-approval session creation: after this, bets
    // "apply in one tap" (they already do locally — the flag exists so the
    // UI exercises the same states as the devnet flow).
    this.sessionActive = true;
    this.emit({ type: 'session', active: true });
    this.feed('Session created (demo) — bets now apply in one tap.');
    return true;
  }

  // ------------------------------------------------------------ race lifecycle
  async startRace(raceId: number, windowSecs: number): Promise<void> {
    await this.world.startRace(raceId, windowSecs);
  }

  async completeRace(raceId: number): Promise<void> {
    this.world.completeRace(raceId);
  }

  // ------------------------------------------------------------ betting
  async placeBet(raceId: number, horse: number, amountLamports: number): Promise<void> {
    if (!this.wallet) throw new Error('Connect the demo wallet first');
    const race = this.world.currentRace();
    if (!race || race.raceId !== raceId) throw new Error('No such race');
    this.world.placeBet(this.identity, this.displayName, horse, amountLamports);
  }

  // ------------------------------------------------------------ reads
  async fetchRace(raceId: number): Promise<RaceView | null> {
    const race = this.world.currentRace();
    if (!race || race.raceId !== raceId) return null;
    return this.world.toView(race, this.identity);
  }

  /** The world's current race, whatever its id (the global loop's join point). */
  async fetchCurrentRace(): Promise<RaceView | null> {
    const race = this.world.currentRace();
    return race ? this.world.toView(race, this.identity) : null;
  }

  async fetchJackpotLamports(): Promise<number> {
    return this.world.getJackpotLamports();
  }

  /** FORM GUIDE from this world's own completed races — real data only. */
  async fetchFormGuide(): Promise<FormGuideData> {
    return buildFormGuide(this.world.historyRecords(), 'demo');
  }

  // ------------------------------------------------- Step 20: COLLECT
  /** The player's unclaimed winnings held at the COLLECT counter. */
  async fetchPendingClaims(): Promise<PendingClaim[]> {
    return this.world.pendingClaimsFor(this.identity);
  }

  /** Collect everything pending: payouts bank + trophies come home. */
  async claimPending(): Promise<ClaimResult> {
    const res = this.world.claimPendingFor(this.identity);
    if (res.claimedLamports > 0 || res.trophies > 0) {
      this.emit({ type: 'balance', lamports: this.world.getBalance(this.identity) });
    }
    return res;
  }
}
