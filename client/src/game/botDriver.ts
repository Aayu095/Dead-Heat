/**
 * Bot driver — runs the 9 labelled bots INSIDE the demo page.
 *
 * The headless engine (tools/bots.ts, verified by `npm run bots:demo`)
 * drives one race at a time as the operator. The page already has an
 * operator — the UI itself opens each race — so this driver plays the
 * complementary role: it prepares one DemoAdapter per bot on the SAME
 * shared DemoWorld the player's adapter uses (built-in DEMO FLOW off),
 * then, whenever a fresh race opens for betting, schedules each bot's
 * bet across the window using the engine's own profiles, form table
 * and pickers (BOT_PROFILES / FORM_WEIGHTS / pickHorse /
 * pickStakeLamports — the behaviour is identical, only the scheduling
 * host differs).
 *
 * Hard rule inherited from the engine: never bet after lock. Bet times
 * are scheduled inside [6%, 86%] of the remaining window AND the race
 * state is re-read through the bot's own adapter immediately before
 * placing; a non-Betting state skips the bet.
 *
 * Enabled only with ?bots=1 (see main.ts) — the default page keeps the
 * original DEMO FLOW behaviour.
 */
import { DemoAdapter, DemoWorld } from '../chain/demoAdapter';
import {
  BOT_PROFILES,
  FORM_WEIGHTS,
  botIdentity,
  pickHorse,
  pickStakeLamports,
  type BotProfile,
} from '../../tools/bots.ts';

export async function startBotDriver(world: DemoWorld): Promise<void> {
  const adapters = new Map<string, DemoAdapter>();
  for (const bot of BOT_PROFILES) {
    const adapter = new DemoAdapter({
      world,
      identity: botIdentity(bot),
      displayName: bot.name,
    });
    await adapter.connectWallet();
    await adapter.ensureSession();
    adapters.set(bot.slug, adapter);
  }

  const served = new Set<number>();
  world.subscribe((e) => {
    if (e.kind !== 'race') return;
    const race = world.currentRace();
    if (!race || race.state !== 'Betting' || served.has(race.raceId)) return;
    served.add(race.raceId);
    const raceId = race.raceId;
    const remainingMs = Math.max(1_000, race.closesAtUnix * 1_000 - Date.now());
    for (const bot of BOT_PROFILES) {
      const offset = remainingMs * (0.06 + 0.8 * Math.random());
      setTimeout(() => void placeBotBet(bot), offset);
    }

    async function placeBotBet(bot: BotProfile): Promise<void> {
      const adapter = adapters.get(bot.slug);
      if (!adapter) return;
      // Never bet after lock: re-read through the bot's own adapter.
      const view = await adapter.fetchRace(raceId);
      if (!view || view.state !== 'Betting') return;
      try {
        await adapter.placeBet(
          raceId,
          pickHorse(bot, FORM_WEIGHTS, Math.random),
          pickStakeLamports(bot, Math.random),
        );
      } catch {
        /* already bet this race, or the window closed mid-flight */
      }
    }
  });
}
