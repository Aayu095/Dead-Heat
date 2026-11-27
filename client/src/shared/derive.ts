/**
 * Pure derivation helpers shared by the chain adapters and the race sim.
 *
 * `winningHorseFromSeed` is a byte-for-byte mirror of the on-chain
 * `winning_horse_from_seed` in the dead_heat program (state.rs):
 * first 8 bytes of the seed as a little-endian u64, modulo NUM_HORSES (8).
 * 8 divides 2^64 exactly, so the derivation is perfectly uniform.
 *
 * This module must stay free of TS-only (non-erasable) syntax and DOM
 * imports so Node's type stripping can run it directly in scripts/smoke.ts.
 */

export const NUM_HORSES = 8;

const MASK64 = 0xffffffffffffffffn;

export function winningHorseFromSeed(seed: Uint8Array): number {
  if (seed.length < 8) throw new Error('seed must be at least 8 bytes');
  let v = 0n;
  for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(seed[i]);
  return Number(v % BigInt(NUM_HORSES));
}

/** Read bytes [start, start+8) of the seed as a little-endian u64. */
function leU64(seed: Uint8Array, start: number): bigint {
  let v = 0n;
  for (let i = start + 7; i >= start; i--) v = (v << 8n) | BigInt(seed[i]);
  return v;
}

/**
 * DEAD HEAT modulus (Step 12A): a race is a dead heat iff
 * `seed[8] % DEAD_HEAT_MOD == 0` — ≈20% of races, tuned on-chain so the
 * moment is visible in demos. Mirror of the program's constant.
 */
export const DEAD_HEAT_MOD = 5;

export interface RaceOutcome {
  /** The single stored winner the program settles on (post-sprint). */
  winner: number;
  /** The primary winner (derivation v1) before any sprint. */
  primaryWinner: number;
  /** True when the race dead-heated and went to a sudden-death sprint. */
  deadHeat: boolean;
  /**
   * The horse that tied with the primary winner (deterministic, never
   * equal to it). Computed for every seed, exactly like the program;
   * meaningful only when `deadHeat` is true.
   */
  tiedRival: number;
}

/**
 * Byte-for-byte mirror of the program's `derive_race_outcome` (Step 12A,
 * state.rs — the SETUP_LOG spec is the contract):
 *   w1    = bytes 0..8  LE u64 mod 8                       (unchanged v1)
 *   tie   = seed[8] % DEAD_HEAT_MOD == 0
 *   rival = bytes 9..17 LE u64 mod 8; if rival == w1,
 *           rival = (w1 + 1 + (seed[17] % 7)) mod 8        (never == w1)
 *   sprint winner (dead heats only) =
 *           w1 if bytes 17..25 LE u64 is even, else rival
 * Non-dead-heat races resolve to w1, identical to derivation v1.
 */
export function deriveRaceOutcome(seed: Uint8Array): RaceOutcome {
  if (seed.length < 25) throw new Error('seed must be at least 25 bytes');
  const primaryWinner = winningHorseFromSeed(seed);
  const deadHeat = seed[8] % DEAD_HEAT_MOD === 0;
  let tiedRival = Number(leU64(seed, 9) % BigInt(NUM_HORSES));
  if (tiedRival === primaryWinner) {
    tiedRival = (primaryWinner + 1 + (seed[17] % 7)) % NUM_HORSES;
  }
  const winner = !deadHeat
    ? primaryWinner
    : leU64(seed, 17) % 2n === 0n
      ? primaryWinner
      : tiedRival;
  return { winner, primaryWinner, deadHeat, tiedRival };
}

/** FNV-1a 64-bit over the given bytes — used only to seed the PRNG streams. */
function fnv1a(bytes: Uint8Array): bigint {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * 0x100000001b3n) & MASK64;
  }
  return h;
}

/** Derive an independent 64-bit stream seed for (seed, label, index). */
export function streamSeed(seed: Uint8Array, label: string, index: number): bigint {
  const enc = new TextEncoder().encode(label);
  const buf = new Uint8Array(seed.length + enc.length + 4);
  buf.set(seed, 0);
  buf.set(enc, seed.length);
  new DataView(buf.buffer).setUint32(seed.length + enc.length, index >>> 0, false);
  return fnv1a(buf);
}

/** splitmix64 PRNG — deterministic across JS engines (BigInt arithmetic only). */
export class Rng {
  private s: bigint;

  constructor(seed: bigint) {
    this.s = seed & MASK64;
  }

  nextU64(): bigint {
    this.s = (this.s + 0x9e3779b97f4a7c15n) & MASK64;
    let z = this.s;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
    return (z ^ (z >> 31n)) & MASK64;
  }

  /** Uniform float in [0, 1). */
  nextFloat(): number {
    return Number(this.nextU64() >> 11n) / 9007199254740992;
  }

  range(min: number, max: number): number {
    return min + (max - min) * this.nextFloat();
  }
}

/** Lowercase hex of a byte array (display + commit hashes). */
export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}
