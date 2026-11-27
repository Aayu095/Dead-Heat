/**
 * BOT ENGINE — off-chain bettors that fill the DEAD HEAT tote.
 *
 * Each bot drives the SAME ChainAdapter surface a human uses
 * (connectWallet → ensureSession → placeBet, i.e. on-chain:
 * open_bet → delegate_bet → apply_bet). The engine never touches
 * adapter internals, so it is adapter-agnostic:
 *
 *   - demo (today): the factory returns DemoAdapter instances bound to
 *     distinct bot identities on one shared DemoWorld with the built-in
 *     DEMO FLOW switched off — the tote the board shows is filled
 *     entirely by these bots, through the real bet path.
 *   - devnet (later): the factory returns adapters bound to
 *     operator-funded bot wallets; the engine code does not change.
 *
 * Behaviour: one bet per bot per race (the program's Bet PDA rule),
 * horse choice weighted by a per-horse "form" popularity table with a
 * per-bot favourite/loyalty twist, stakes scaled by a per-bot
 * aggression factor, bet times spread across the betting window.
 *
 * HARD RULE: a bot never bets after lock. Enforced twice — bet times
 * are scheduled inside [6%, 86%] of the window, and the race state is
 * re-read through the bot's own adapter immediately before placing;
 * if the race is no longer Betting, the bet is skipped, not placed.
 */
import type { ChainAdapter, RaceView } from '../src/chain/types.ts';

export interface BotProfile {
  /** Identity suffix; the bot's bettor identity is `bot:<slug>`. */
  slug: string;
  /** Display label — always clearly marked as a bot. */
  name: string;
  /** Stake multiplier, ~0.6 (cautious) to ~1.6 (aggressive). */
  aggression: number;
  /** Probability of backing the bot's favourite instead of the form pick. */
  loyalty: number;
  /** The bot's pet horse, 0..7. */
  favourite: number;
}

export const BOT_PROFILES: BotProfile[] = [
  { slug: 'aarav', name: 'BOT · Aarav', aggression: 1.2, loyalty: 0.35, favourite: 0 },
  { slug: 'zoya', name: 'BOT · Zoya', aggression: 0.8, loyalty: 0.15, favourite: 2 },
  { slug: 'kabir', name: 'BOT · Kabir', aggression: 1.5, loyalty: 0.5, favourite: 0 },
  { slug: 'anaya', name: 'BOT · Anaya', aggression: 0.7, loyalty: 0.25, favourite: 4 },
  { slug: 'rohan-bot', name: 'BOT · Rohan', aggression: 1.0, loyalty: 0.1, favourite: 1 },
  { slug: 'meera-bot', name: 'BOT · Meera', aggression: 1.35, loyalty: 0.4, favourite: 5 },
  { slug: 'arjun-bot', name: 'BOT · Arjun', aggression: 0.9, loyalty: 0.2, favourite: 3 },
  { slug: 'sana-bot', name: 'BOT · Sana', aggression: 1.6, loyalty: 0.55, favourite: 6 },
  { slug: 'vikram-bot', name: 'BOT · Vikram', aggression: 0.65, loyalty: 0.3, favourite: 7 },
];

/**
 * Per-horse "form" popularity (index = horse). The favourite (horse 0)
 * draws ~3.5x the money of the outsider (horse 7) before per-bot noise,
 * which is what makes the board's odds look alive.
 */
export const FORM_WEIGHTS: number[] = [1.9, 1.6, 1.35, 1.15, 1.0, 0.85, 0.7, 0.55];

const MIN_STAKE = 50_000_000; // 0.05 SOL — matches the demo flow's floor
const MAX_STAKE = 600_000_000; // 0.60 SOL — matches the demo flow's ceiling

export function botIdentity(bot: BotProfile): string {
  return `bot:${bot.slug}`;
}

/** Weighted pick: loyalty → favourite; else sample ∝ form × per-bot noise. */
export function pickHorse(bot: BotProfile, form: number[], rng: () => number): number {
  if (rng() < bot.loyalty) return bot.favourite;
  let total = 0;
  const weights = form.map((f) => {
    const w = f * (0.7 + 0.6 * rng());
    total += w;
    return w;
  });
  let r = rng() * total;
  for (let h = 0; h < weights.length; h++) {
    r -= weights[h];
    if (r <= 0) return h;
  }
  return weights.length - 1;
}

/** Plausible stake: base × aggression × spread, snapped to 0.01 SOL. */
export function pickStakeLamports(bot: BotProfile, rng: () => number): number {
  const raw = MIN_STAKE * bot.aggression * (1 + 3.4 * rng());
  const snapped = Math.round(raw / 10_000_000) * 10_000_000;
  return Math.min(MAX_STAKE, Math.max(MIN_STAKE, snapped));
}

export type BotActionStatus = 'placed' | 'skipped-closed' | 'error';

export interface BotAction {
  bot: BotProfile;
  horse: number;
  amountLamports: number;
  /** Milliseconds after the race opened when the bet was attempted. */
  atMs: number;
  status: BotActionStatus;
  error?: string;
}

export interface BotRaceReport {
  raceId: number;
  actions: BotAction[];
  /** The race view at lock (winner revealed), via the operator adapter. */
  lockedRace: RaceView;
  /** Adapters by bot slug, for post-race balance checks. */
  adapters: Map<string, ChainAdapter>;
}

export interface BotEngineOptions {
  /** One adapter per bot — the ONLY coupling between engine and chain. */
  createAdapter: (bot: BotProfile) => ChainAdapter | Promise<ChainAdapter>;
  bots?: BotProfile[];
  form?: number[];
  rng?: () => number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BotEngine {
  private createAdapter: BotEngineOptions['createAdapter'];
  private bots: BotProfile[];
  private form: number[];
  private rng: () => number;
  private adapters = new Map<string, ChainAdapter>();

  constructor(options: BotEngineOptions) {
    this.createAdapter = options.createAdapter;
    this.bots = options.bots ?? BOT_PROFILES;
    this.form = options.form ?? FORM_WEIGHTS;
    this.rng = options.rng ?? Math.random;
  }

  /** Create adapters, connect wallets, open sessions (one approval each). */
  async prepare(): Promise<void> {
    for (const bot of this.bots) {
      const adapter = await this.createAdapter(bot);
      await adapter.connectWallet();
      await adapter.ensureSession();
      this.adapters.set(bot.slug, adapter);
    }
  }

  /**
   * Run one race: the operator adapter opens it (on-chain that is the
   * operator flow: initialize → delegate → crank-scheduled lock), the
   * bots fill the tote during the window, and the report is taken at
   * lock, when the winner is revealed.
   */
  async runRace(raceId: number, windowSecs: number, operator: ChainAdapter): Promise<BotRaceReport> {
    if (this.adapters.size !== this.bots.length) await this.prepare();
    const windowMs = windowSecs * 1000;
    const t0 = Date.now();
    await operator.startRace(raceId, windowSecs);

    const placeOne = async (bot: BotProfile): Promise<BotAction> => {
      const adapter = this.adapters.get(bot.slug)!;
      const offset = windowMs * (0.06 + 0.8 * this.rng());
      await sleep(offset);
      const horse = pickHorse(bot, this.form, this.rng);
      const amountLamports = pickStakeLamports(bot, this.rng);
      const atMs = Date.now() - t0;
      // Never bet after lock: re-read the state through the bot's own
      // adapter immediately before placing.
      const view = await adapter.fetchRace(raceId);
      if (!view || view.state !== 'Betting') {
        return { bot, horse, amountLamports, atMs, status: 'skipped-closed' };
      }
      try {
        await adapter.placeBet(raceId, horse, amountLamports);
        return { bot, horse, amountLamports, atMs, status: 'placed' };
      } catch (err) {
        return {
          bot,
          horse,
          amountLamports,
          atMs,
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    };

    const actions = await Promise.all(this.bots.map(placeOne));

    // Wait for the lock so the report carries the revealed winner.
    let lockedRace = await operator.fetchRace(raceId);
    const deadline = Date.now() + windowMs + 5000;
    while (lockedRace && lockedRace.state === 'Betting' && Date.now() < deadline) {
      await sleep(100);
      lockedRace = await operator.fetchRace(raceId);
    }
    if (!lockedRace) throw new Error(`Race ${raceId} not found after start`);
    return { raceId, actions, lockedRace, adapters: this.adapters };
  }
}
