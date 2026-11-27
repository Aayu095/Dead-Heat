/**
 * Deterministic race simulation.
 *
 * Given the 32-byte on-chain seed (the same bytes the program's VRF callback
 * stores in `Race.seed`), this produces the full race: the winner is ALWAYS
 * `deriveRaceOutcome(seed).winner` — the horse the program settled on — and
 * every other horse's pace is derived from independent hash streams off the
 * seed, so the same seed replays the identical race on any machine, forever.
 *
 * Derivation v2 (Step 12B, mirroring the program's Step 12A spec): ~20% of
 * seeds are DEAD HEATS. The main race then finishes with the primary winner
 * and the tied rival inseparable at the line (identical finish times), and a
 * short sudden-death SPRINT between only those two decides the stored
 * winner. The sim exposes the sprint (motions, times, margin) so the scene
 * can stage it, and the full finishing order is always: sprint winner, the
 * other finalist, then the rest by their main-race times.
 *
 * How the main race is built:
 *  1. Each horse draws a raw finish time from its own stream.
 *  2. The winner's time is set just ahead of the best other time by a
 *     seed-derived margin (skewed small, so photo finishes are common but
 *     romps happen). In a dead heat BOTH finalists get that time — a tie.
 *     The next-place time is pulled in tight so the places feel contested.
 *  3. Each horse's run is a 56-segment velocity profile (random walk with a
 *     late kick), normalised so the segments integrate to exactly the track
 *     length at exactly the horse's finish time. Horses swap visual
 *     positions mid-race — only the finish order is fixed, like real racing.
 *
 * Step 15 (choreography v2): every horse also draws a PACE STYLE from a
 * seeded shuffle of a fixed multiset — front-runners who break fast and
 * try to hold on, stalkers who travel mid-pack and strike late, closers
 * who switch off early and fly home. The style is an envelope multiplied
 * into the velocity walk BEFORE normalisation, so the moves are big and
 * readable (genuine overtakes, horses coming from the back) while the
 * integration stays exact: same finish times, same order, same winner.
 *
 * Step 15 (the duel): a dead heat no longer restages as a separate
 * sprint from the gate. The sim now also builds a DUEL curve for the two
 * finalists — a continuation leg over the sprint distance whose finish
 * times ARE the sprint's (the outcome is unchanged), choreographed so
 * the pair stay locked together with genuine lead swaps and the winner
 * only edges clear in the final strides. See buildDuel().
 *
 * Step 19 (longer race): Aayushi — "is race ki timing ko or badao yr ye
 * kam hai." The course doubles (300 m → 600 m) and the finish-time draw
 * doubles with it (centre 15.6 s → 31.2 s, same shape), so the mean
 * speed of every runner is UNCHANGED (≈19–20 m/s): the gallop cadence,
 * the dust, the whole visual speed regime stay exactly as approved —
 * the race lasts twice as long because there is twice as much ground
 * to cover, the way a real staying race outlasts a sprint. The extra
 * time is filled, not stretched: the velocity walk now runs at 56
 * segments (the same ~0.56 s per segment as the old 28 over the short
 * course, so pace changes arrive at the same real-time cadence but
 * there are twice as many of them), and every pace style gains a
 * bend-act beat (see styleEnvelope), so there are position battles in
 * each third of the race — start, bend and home straight. Finish
 * margins are still drawn in the same seconds as before: at the same
 * speeds they open the same metre gaps at the line, and the photo-
 * finish rate is unchanged. Outcomes are untouched by construction —
 * winner, order, ties and the sprint are set before any of this.
 *
 * Pure module: no Phaser, no DOM — exercised directly by scripts/smoke.ts.
 */
import {
  Rng,
  deriveRaceOutcome,
  streamSeed,
  NUM_HORSES,
} from '../shared/derive.ts';

export const TRACK_LENGTH_M = 600;
/** Sudden-death sprint distance (dead heats only) — ~5–6 s at full stretch. */
export const SPRINT_LENGTH_M = 110;
/** Step 19: 56 segments over the long course = the old 28 over the short
 * one — a pace change every ~0.56 s of race time, twice as many moves. */
const SEGMENTS = 56;
const MIN_TIME = 27.6;
const MAX_TIME = 35.2;

export interface HorseMotion {
  finishTime: number;
  /** Track/sprint length this motion integrates to, in metres. */
  lengthM: number;
  /** Constant speed (m/s) within each segment. */
  segSpeeds: number[];
  /** Cumulative metres covered at each segment boundary (length SEGMENTS+1). */
  segEnds: number[];
}

/** The sudden-death sprint between the two dead-heat finalists. */
export interface SprintSim {
  /** The sprint winner — always the program's stored winner. */
  winner: number;
  /** The other finalist (finishes 2nd overall). */
  loser: number;
  /** Seconds between the two finalists at the sprint line. */
  marginSec: number;
  /** finishTimes[horse] for the two finalists; NaN for the rest. */
  finishTimes: number[];
  /** Motions for the two finalists; null for the rest. */
  motions: (HorseMotion | null)[];
  /** Sprint seconds until both finalists have finished and coasted. */
  duration: number;
}

/**
 * Step 15 — the DUEL: how a dead heat is now staged. The two finalists
 * never stop at the line: they run on into one continuous final leg
 * over the sprint distance, locked together, the lead changing hands,
 * until the winner lunges clear in the last strides. The duel's finish
 * times are exactly the sprint's — this is staging choreography only;
 * the outcome (winner, margin) is the program's, untouched.
 */
export interface DuelSim {
  /** The duel winner — always the program's stored winner. */
  winner: number;
  /** The other finalist. */
  loser: number;
  /** finishTimes[horse] for the two finalists (== the sprint's); NaN else. */
  finishTimes: number[];
  /** Seconds between the two finalists at the duel line (== sprint's). */
  marginSec: number;
  /** Duel seconds until both finalists have finished and coasted. */
  duration: number;
  /** Oscillation amplitude of the winner's progress curve (fraction). */
  ampW: number;
  /** Oscillation amplitude of the loser's progress curve (fraction). */
  ampL: number;
  /** Full lead-swap waves across the duel (2 or 3). */
  waves: number;
  /** Phase offset of the loser's wave (roughly opposed to the winner's). */
  phaseL: number;
  /** Winner's speed (m/s) at the duel line — seeds the coast past it. */
  endSpeedW: number;
  /** Loser's speed (m/s) at the duel line. */
  endSpeedL: number;
}

export interface RaceSim {
  seed: Uint8Array;
  /** The program's stored winner (post-sprint, for dead heats). */
  winner: number;
  /** Derivation v1 winner — the horse that tied at the line in a dead heat. */
  primaryWinner: number;
  /** True when this seed dead-heated and went to a sudden-death sprint. */
  deadHeat: boolean;
  /** The other finalist in a dead heat; equals the derivation's rival. */
  tiedRival: number;
  /** The sudden-death sprint, when `deadHeat` (else null). */
  sprint: SprintSim | null;
  /** Step 15: the continuous-duel staging of that sprint (else null). */
  duel: DuelSim | null;
  /** Horse indices in finishing order (order[0] === winner). */
  order: number[];
  /** Main-race finishTimes[horse] in seconds (finalists tie in a dead heat). */
  finishTimes: number[];
  /** marginsSec[place] = seconds behind the winner for that place (place 0 → 0). */
  marginsSec: number[];
  /** True when the main race was inseparable / second is within 0.12s. */
  photoFinish: boolean;
  motions: HorseMotion[];
  /** Main-race sim seconds until every horse has finished and coasted. */
  duration: number;
}

/**
 * Step 15 — pace styles. A fixed multiset (2 front-runners, 3 stalkers,
 * 3 closers) is shuffled per seed, so EVERY race has the same cast of
 * running styles but never the same horse in the same role. The style
 * envelope multiplies the velocity walk before normalisation: the
 * finish time (and therefore the result) is untouched, but the JOURNEY
 * changes completely — a closer can be last at halfway and win going
 * away; a front-runner can be five lengths clear and get reeled in.
 */
export type PaceStyle = 'front' | 'stalker' | 'closer';

const STYLE_MULTISET: PaceStyle[] = [
  'front', 'front',
  'stalker', 'stalker', 'stalker',
  'closer', 'closer', 'closer',
];

function gauss(u: number, centre: number, width: number): number {
  const d = (u - centre) / width;
  return Math.exp(-d * d);
}

/**
 * Speed multiplier (centred on 1) a style applies at race fraction u.
 * Step 19: every style also gets a BEND-act beat (u ≈ 0.4–0.7 is the
 * far bend on the long course), so the middle third has its own
 * battles instead of being the quiet water between the break and the
 * drive home — front-runners try to steal the race on the turn,
 * stalkers make their first move there, closers start the long run
 * there. All of it multiplies in BEFORE normalisation: the finish
 * times, and therefore the result, are exactly as drawn.
 */
function styleEnvelope(style: PaceStyle, u: number): number {
  switch (style) {
    case 'front':
      // breaks like a shot, tries to steal it on the bend, a whisper left late
      return 1 + 0.16 * gauss(u, 0.1, 0.17) + 0.07 * gauss(u, 0.55, 0.16) + 0.03 * gauss(u, 0.92, 0.2);
    case 'stalker':
      // sits just behind the pace, moves on the bend, strikes on the turn home
      return 1 + 0.11 * gauss(u, 0.52, 0.21) + 0.08 * gauss(u, 0.9, 0.19);
    case 'closer':
      // switched off early — deliberately soft — starts the long run on
      // the bend, then flies home
      return 1 - 0.1 * gauss(u, 0.08, 0.2) + 0.06 * gauss(u, 0.62, 0.15) + 0.17 * gauss(u, 0.88, 0.17);
  }
}

/** Per-horse pace styles for this seed (deterministic shuffle). */
export function paceStyles(seed: Uint8Array): PaceStyle[] {
  const rng = new Rng(streamSeed(seed, 'styles', 0));
  const styles = [...STYLE_MULTISET];
  for (let i = styles.length - 1; i > 0; i--) {
    const j = Math.floor(rng.nextFloat() * (i + 1));
    [styles[i], styles[j]] = [styles[j], styles[i]];
  }
  return styles;
}

function buildMotion(
  seed: Uint8Array,
  horse: number,
  finishTime: number,
  lengthM: number,
  label: string,
  style?: PaceStyle,
): HorseMotion {
  const rng = new Rng(streamSeed(seed, label, horse));
  // Velocity random walk: break from the gate, settle, kick late.
  const raw: number[] = [];
  let v = rng.range(0.99, 1.06);
  for (let k = 0; k < SEGMENTS; k++) {
    const u = k / (SEGMENTS - 1);
    const kick = 0.11 * u * u * u; // late-race surge
    const fade = -0.05 * Math.max(0, u - 0.35) * (1 - u); // mid-race sag
    v += rng.range(-0.045, 0.045);
    v = Math.min(1.16, Math.max(0.84, v));
    const env = style ? styleEnvelope(style, (k + 0.5) / SEGMENTS) : 1;
    raw.push(v * (1 + kick + fade) * env);
  }
  const mean = raw.reduce((a, b) => a + b, 0) / SEGMENTS;
  const targetMean = lengthM / finishTime;
  const segSpeeds = raw.map((r) => (r / mean) * targetMean);
  const dt = finishTime / SEGMENTS;
  const segEnds: number[] = [0];
  for (let k = 0; k < SEGMENTS; k++) segEnds.push(segEnds[k] + segSpeeds[k] * dt);
  return { finishTime, lengthM, segSpeeds, segEnds };
}

export function simulateRace(seed: Uint8Array): RaceSim {
  if (seed.length !== 32) throw new Error('race seed must be 32 bytes');
  const outcome = deriveRaceOutcome(seed);
  const winner = outcome.winner;
  const w1 = outcome.primaryWinner;

  // 1) Raw finish times, one independent stream per horse. Step 19:
  // the draw is the old one doubled (centre 31.2 s over the 600 m
  // course) — same shape, same spread proportions, same mean speed.
  const finishTimes: number[] = [];
  for (let h = 0; h < NUM_HORSES; h++) {
    const rng = new Rng(streamSeed(seed, 'time', h));
    const t = 31.2 / rng.range(0.95, 1.05) + rng.range(-0.6, 0.6);
    finishTimes.push(Math.min(MAX_TIME, Math.max(MIN_TIME, t)));
  }

  const marginRng = new Rng(streamSeed(seed, 'margin', 0));
  const r = marginRng.nextFloat();
  const margin = 0.05 + 0.75 * r * r; // skewed small → frequent near-misses

  let sprint: SprintSim | null = null;
  let duel: DuelSim | null = null;
  let order: number[];
  let marginsSec: number[];

  if (!outcome.deadHeat) {
    // 2) The program's winner always wins — by a seed-derived margin.
    const bestOther = Math.min(...finishTimes.filter((_, h) => h !== winner));
    finishTimes[winner] = bestOther - margin;
    if (finishTimes[winner] < MIN_TIME) {
      const lift = MIN_TIME - finishTimes[winner];
      for (let h = 0; h < NUM_HORSES; h++) if (h !== winner) finishTimes[h] += lift;
      finishTimes[winner] = MIN_TIME;
    }

    // 3) Pull third place in tight behind second (contested places).
    const othersSorted = finishTimes
      .map((t, h) => ({ t, h }))
      .filter((x) => x.h !== winner)
      .sort((a, b) => a.t - b.t);
    if (othersSorted.length >= 2) {
      const second = othersSorted[0];
      const third = othersSorted[1];
      if (third.t - second.t > 0.5) {
        const rng3 = new Rng(streamSeed(seed, 'third', 0));
        finishTimes[third.h] = second.t + rng3.range(0.1, 0.42);
      }
    }

    order = finishTimes
      .map((t, h) => ({ t, h }))
      .sort((a, b) => a.t - b.t)
      .map((x) => x.h);
    marginsSec = order.map((h) => finishTimes[h] - finishTimes[winner]);
  } else {
    // 2') DEAD HEAT: the primary winner and the tied rival finish the main
    // race inseparable — identical times at the front of the field.
    const rival = outcome.tiedRival;
    const others = finishTimes
      .map((t, h) => ({ t, h }))
      .filter((x) => x.h !== w1 && x.h !== rival)
      .sort((a, b) => a.t - b.t);
    let tieTime = others[0].t - margin;
    if (tieTime < MIN_TIME) {
      const lift = MIN_TIME - tieTime;
      for (const o of others) finishTimes[o.h] += lift;
      others.forEach((o) => (o.t += lift));
      tieTime = MIN_TIME;
    }
    finishTimes[w1] = tieTime;
    finishTimes[rival] = tieTime;

    // Keep the places behind the tie contested (4th pulled in behind 3rd).
    if (others.length >= 2 && others[1].t - others[0].t > 0.5) {
      const rng3 = new Rng(streamSeed(seed, 'third', 0));
      const pulled = others[0].t + rng3.range(0.1, 0.42);
      finishTimes[others[1].h] = pulled;
      others[1].t = pulled;
    }

    // The sudden-death sprint: only the two finalists, ~5–6 s over 110 m.
    // Its winner is the program's stored winner — by construction, never
    // by staging luck.
    const sprintRng = new Rng(streamSeed(seed, 'sprint', 0));
    const loserTime = sprintRng.range(5.2, 5.8);
    const sr = sprintRng.nextFloat();
    const sprintMargin = 0.03 + 0.09 * sr * sr; // a nose to ~a length
    const loser = winner === w1 ? rival : w1;
    const sprintTimes = new Array<number>(NUM_HORSES).fill(NaN);
    sprintTimes[winner] = loserTime - sprintMargin;
    sprintTimes[loser] = loserTime;
    const sprintMotions: (HorseMotion | null)[] = new Array(NUM_HORSES).fill(null);
    for (const h of [w1, rival]) {
      sprintMotions[h] = buildMotion(seed, h, sprintTimes[h], SPRINT_LENGTH_M, 'sprintpace');
    }
    sprint = {
      winner,
      loser,
      marginSec: sprintMargin,
      finishTimes: sprintTimes,
      motions: sprintMotions,
      duration: loserTime + 1.6,
    };
    // Step 15: the same outcome, restaged as one continuous duel.
    duel = buildDuel(seed, winner, loser, sprintTimes, sprintMargin, loserTime);

    // Full order: sprint winner, the other finalist, then the rest by
    // their main-race times. Margins stay non-decreasing down the places.
    order = [winner, loser, ...others.map((o) => o.h)];
    marginsSec = [0, sprintMargin];
    let prev = sprintMargin;
    for (const o of others) {
      prev = Math.max(prev, o.t - tieTime);
      marginsSec.push(prev);
    }
  }

  const styles = paceStyles(seed);
  const motions: HorseMotion[] = [];
  for (let h = 0; h < NUM_HORSES; h++) {
    motions.push(buildMotion(seed, h, finishTimes[h], TRACK_LENGTH_M, 'pace', styles[h]));
  }

  return {
    seed,
    winner,
    primaryWinner: w1,
    deadHeat: outcome.deadHeat,
    tiedRival: outcome.tiedRival,
    sprint,
    duel,
    order,
    finishTimes,
    marginsSec,
    photoFinish: outcome.deadHeat ? true : marginsSec[1] < 0.12,
    motions,
    duration: Math.max(...finishTimes) + 2.5,
  };
}

function motionPositionAt(m: HorseMotion, t: number): number {
  if (t <= 0) return 0;
  if (t >= m.finishTime) {
    // Coast past the line, easing out.
    const vLast = m.segSpeeds[SEGMENTS - 1];
    return m.lengthM + vLast * 2.2 * (1 - Math.exp(-(t - m.finishTime) / 0.8));
  }
  const dt = m.finishTime / SEGMENTS;
  const k = Math.min(SEGMENTS - 1, Math.floor(t / dt));
  return m.segEnds[k] + m.segSpeeds[k] * (t - k * dt);
}

function motionSpeedAt(m: HorseMotion, t: number): number {
  if (t <= 0) return 0;
  if (t >= m.finishTime) {
    const vLast = m.segSpeeds[SEGMENTS - 1];
    return vLast * (2.2 / 0.8) * Math.exp(-(t - m.finishTime) / 0.8);
  }
  const dt = m.finishTime / SEGMENTS;
  const k = Math.min(SEGMENTS - 1, Math.floor(t / dt));
  return m.segSpeeds[k];
}

/** Metres covered by `horse` at sim time `t` (seconds). Monotonic in t. */
export function positionAt(sim: RaceSim, horse: number, t: number): number {
  return motionPositionAt(sim.motions[horse], t);
}

/** Instantaneous speed (m/s) of `horse` at sim time `t` — drives anim rate + dust. */
export function speedAt(sim: RaceSim, horse: number, t: number): number {
  return motionSpeedAt(sim.motions[horse], t);
}

/** Metres covered by a sprint finalist at sprint time `t`. */
export function sprintPositionAt(sim: RaceSim, horse: number, t: number): number {
  const m = sim.sprint?.motions[horse];
  if (!m) throw new Error(`horse ${horse} is not a sprint finalist`);
  return motionPositionAt(m, t);
}

/** Instantaneous speed (m/s) of a sprint finalist at sprint time `t`. */
export function sprintSpeedAt(sim: RaceSim, horse: number, t: number): number {
  const m = sim.sprint?.motions[horse];
  if (!m) throw new Error(`horse ${horse} is not a sprint finalist`);
  return motionSpeedAt(m, t);
}

// ------------------------------------------------------------- the duel
/**
 * One finalist's duel progress curve: near-linear (each finalist runs
 * on its own clock — the winner's is shorter by exactly the margin),
 * bent by a sine wave inside a x(1−x) envelope. The envelope vanishes
 * at both ends, so the pair start dead level and the winner's curve
 * lands on exactly the sprint distance at exactly the sprint time —
 * while in between, the two waves (roughly opposed in phase) carry the
 * lead back and forth by a length or more. Monotonic for the drawn
 * amplitudes: the wave's steepest slope is under 0.4 of the base pace.
 */
function duelCurve(amp: number, waves: number, phase: number, x: number): number {
  return x + amp * Math.sin(2 * Math.PI * waves * x + phase) * x * (1 - x);
}

function buildDuel(
  seed: Uint8Array,
  winner: number,
  loser: number,
  sprintTimes: number[],
  marginSec: number,
  loserTime: number,
): DuelSim {
  const rng = new Rng(streamSeed(seed, 'duel', 0));
  const ampW = rng.range(0.045, 0.065);
  const ampL = rng.range(0.025, 0.04);
  const waves = rng.nextFloat() < 0.5 ? 2 : 3;
  const phaseL = Math.PI * rng.range(0.7, 1.3);
  // Speed at the line from the curve's slope there: the envelope kills
  // the wave's positional term at x=1 but not its slope — the slope is
  // 1 − amp·sin(phase) (integer waves ⇒ sin(2π·waves + phase) = sin φ).
  const endSpeedW = SPRINT_LENGTH_M / sprintTimes[winner];
  const endSpeedL =
    (SPRINT_LENGTH_M / sprintTimes[loser]) * (1 - ampL * Math.sin(phaseL));
  return {
    winner,
    loser,
    finishTimes: sprintTimes,
    marginSec,
    duration: loserTime + 1.6,
    ampW,
    ampL,
    waves,
    phaseL,
    endSpeedW,
    endSpeedL,
  };
}

function duelPositionRaw(d: DuelSim, horse: number, t: number): number {
  const ft = d.finishTimes[horse];
  if (Number.isNaN(ft)) throw new Error(`horse ${horse} is not a duel finalist`);
  if (t <= 0) return 0;
  if (t >= ft) {
    const vEnd = horse === d.winner ? d.endSpeedW : d.endSpeedL;
    return SPRINT_LENGTH_M + vEnd * 2.2 * (1 - Math.exp(-(t - ft) / 0.8));
  }
  const isW = horse === d.winner;
  const amp = isW ? d.ampW : d.ampL;
  const phase = isW ? 0 : d.phaseL;
  return SPRINT_LENGTH_M * duelCurve(amp, d.waves, phase, t / ft);
}

/** Metres covered by a duel finalist at duel time `t` (0 at the line). */
export function duelPositionAt(sim: RaceSim, horse: number, t: number): number {
  if (!sim.duel) throw new Error('this race has no duel');
  return duelPositionRaw(sim.duel, horse, t);
}

/** Instantaneous speed (m/s) of a duel finalist at duel time `t`. */
export function duelSpeedAt(sim: RaceSim, horse: number, t: number): number {
  if (!sim.duel) throw new Error('this race has no duel');
  const h = 0.015;
  const lo = Math.max(0, t - h);
  const hi = t + h;
  return Math.max(0, (duelPositionRaw(sim.duel, horse, hi) - duelPositionRaw(sim.duel, horse, lo)) / (hi - lo));
}
