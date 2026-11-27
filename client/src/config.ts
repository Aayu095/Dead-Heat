import { PublicKey } from '@solana/web3.js';

/** The dead_heat program (devnet). */
export const PROGRAM_ID = new PublicKey('HwZdVSmKfR4uMzMWSuoJyJwf6xSJxhcX5gaVJJKNZj5G');

/** Base-layer RPC (devnet). */
export const BASE_RPC = 'https://api.devnet.solana.com';
/** Ephemeral Rollup endpoint — in-ER reads/writes route here (official example default). */
export const ER_ENDPOINT = 'https://devnet-as.magicblock.app';

/** MagicBlock program constants (from ephemeral-rollups-sdk / magic-program-api). */
export const MAGIC_PROGRAM_ID = new PublicKey('Magic11111111111111111111111111111111111111');
export const MAGIC_CONTEXT_ID = new PublicKey('MagicContext1111111111111111111111111111111');
export const DELEGATION_PROGRAM_ID = new PublicKey('DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh');
export const VRF_PROGRAM_ID = new PublicKey('Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz');
/** ephemeral-vrf-sdk DEFAULT_EPHEMERAL_QUEUE. */
export const ORACLE_QUEUE = new PublicKey('5hBR571xnXppuCPveTrctfTU7tJLSN94nq7kv7FRK5Tc');
export const CRANK_PROGRAM_ID = new PublicKey('Crank11111111111111111111111111111111111111');
/** Session-keys program (gum / gpl_session). */
export const GUM_PROGRAM_ID = new PublicKey('KeyspM2ssCJbqUhQ4k7sveSiY4WjnYsrXkC8oDbwde5');

export const LAMPORTS_PER_SOL = 1_000_000_000;

export interface RunnerMeta {
  num: number; // 1..8 (horse index + 1)
  coat: string;
  name: string;
  /** Silks colour as baked into the approved sprite art. */
  silks: string;
  silksDark: string;
  /** Arcade runner-button gradient [light, mid, dark]. */
  btn: [string, string, string];
}

/** The 8 runners — colours match the sprite strips in public/assets/. */
export const RUNNERS: RunnerMeta[] = [
  { num: 1, coat: 'brown', name: 'Ember Rush', silks: '#c81e2d', silksDark: '#8c1420', btn: ['#ff6b74', '#d92b3a', '#a3121f'] },
  { num: 2, coat: 'black', name: 'Midnight Crown', silks: '#f0b414', silksDark: '#a87c0a', btn: ['#ffd968', '#e8a812', '#b97e06'] },
  { num: 3, coat: 'white', name: 'Royal Ghost', silks: '#6e28aa', silksDark: '#4a1a75', btn: ['#b678f2', '#7b2fbe', '#571d8c'] },
  { num: 4, coat: 'gray', name: 'Monsoon', silks: '#009696', silksDark: '#006b6b', btn: ['#4fe3e0', '#0ea5a4', '#077574'] },
  { num: 5, coat: 'golden', name: 'Clover King', silks: '#189646', silksDark: '#0f6b32', btn: ['#5ed97a', '#22a03c', '#146b27'] },
  { num: 6, coat: 'chestnut', name: 'Harbour Lights', silks: '#1e3ca0', silksDark: '#142a70', btn: ['#6ea8ff', '#2456c8', '#173a8f'] },
  { num: 7, coat: 'darkbay', name: 'Bonfire', silks: '#f06e14', silksDark: '#a34a0c', btn: ['#ffa25e', '#f06a1d', '#b84a0c'] },
  { num: 8, coat: 'palomino', name: 'Rosé Sprint', silks: '#dc3c82', silksDark: '#9c285a', btn: ['#ff9ec7', '#ec5fa0', '#c23378'] },
];

export function fmtSol(lamports: number, digits = 3): string {
  const v = lamports / LAMPORTS_PER_SOL;
  return v.toFixed(digits).replace(/\.?0+$/, '') || '0';
}

/** Pari-mutuel gross decimal odds for a horse: totalPot / horsePool. null when undefined. */
export function pariOdds(totalPot: number, horsePool: number): number | null {
  if (totalPot <= 0 || horsePool <= 0) return null;
  return totalPot / horsePool;
}
