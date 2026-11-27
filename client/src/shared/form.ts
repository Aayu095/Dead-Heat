/**
 * FORM & PATTERNS — the strong Career Record (Step 12B).
 *
 * Builds the per-horse form lines and the race-history strip from
 * COMPLETED RACE RECORDS ONLY. Every number here traces back to a race
 * that actually ran: in demo mode the demo loop's own settled races, on
 * devnet the settled on-chain Race accounts (placings recomputed from
 * each race's revealed seed). Nothing is seeded, padded or invented —
 * a horse with two starts shows two starts, and its pattern note stays
 * silent until the data can honestly support one.
 *
 * Pure module: no DOM, no Phaser — exercised directly by scripts/smoke.ts.
 */
import { NUM_HORSES } from './derive.ts';
import type { CompletedRaceRecord, FormGuideData, HorseForm, RaceHistoryEntry } from '../chain/types.ts';

/** Form string for a horse's last-five finishes, e.g. "2-1-4-3-1". */
export function formString(lastFive: number[]): string {
  return lastFive.length ? lastFive.join('-') : '—';
}

/**
 * The one-line pattern note for a horse. Rules fire ONLY on real data
 * and only with enough of it (≥3 starts); a thin record earns an honest
 * "still collecting" line instead of a fabricated pattern.
 */
function patternNote(starts: number, wins: number, places: number[]): string | null {
  if (starts === 0) return null;
  if (starts < 3) return 'Still collecting form — too few races to call a pattern';
  const winPct = Math.round((wins / starts) * 100);
  const last3 = places.slice(-3);
  const last3Wins = last3.filter((p) => p === 1).length;
  if (last3Wins === 3) return 'Won its last 3 straight — the one they all have to beat';
  if (last3Wins === 2) return 'Hot form — 2 wins in its last 3 runs';
  if (places[places.length - 1] === 1) return 'Won last time out';
  if (starts >= 4 && winPct >= 40) return `Course specialist — wins ${winPct}% of its starts`;
  const last5 = places.slice(-5);
  if (last5.length >= 4 && last5.every((p) => p >= 6)) return 'Cold — no finish better than 6th in its recent runs';
  if (starts >= 5 && wins === 0) return 'Still chasing a first win';
  return null;
}

/**
 * Build the guide from completed-race records (any order; the history
 * strip comes out most-recent-first). `source` is passed through so the
 * UI can label demo data as demo data.
 */
export function buildFormGuide(
  records: CompletedRaceRecord[],
  source: FormGuideData['source'],
): FormGuideData {
  const sorted = [...records].sort((a, b) => a.raceId - b.raceId);
  const places: number[][] = Array.from({ length: NUM_HORSES }, () => []);
  const wins = new Array<number>(NUM_HORSES).fill(0);
  for (const rec of sorted) {
    rec.order.forEach((horse, idx) => {
      places[horse].push(idx + 1);
      if (idx === 0) wins[horse] += 1;
    });
  }
  const horses: HorseForm[] = [];
  for (let h = 0; h < NUM_HORSES; h++) {
    const starts = places[h].length;
    horses.push({
      horse: h,
      starts,
      wins: wins[h],
      winPct: starts ? Math.round((wins[h] / starts) * 100) : 0,
      lastFive: places[h].slice(-5),
      note: patternNote(starts, wins[h], places[h]),
    });
  }
  const history: RaceHistoryEntry[] = sorted
    .slice()
    .reverse()
    .map((rec) => ({
      raceId: rec.raceId,
      winner: rec.winner,
      totalPotLamports: rec.totalPotLamports,
      jackpotAddedLamports: rec.jackpotAddedLamports,
      jackpotRolledLamports: rec.jackpotRolledLamports,
      deadHeat: rec.deadHeat,
      order: [...rec.order],
    }));
  return { source, totalRaces: sorted.length, horses, history };
}
