import type { RaceSim } from './raceSim';

/** The slice of RaceScene the DOM UI drives (structural — avoids a cycle). */
export interface RaceSceneHandle {
  runRace(seed: Uint8Array): void;
  showGate(): void;
  /** Betting window open: runners spread out, warming up on the track. */
  showWarmup(): void;
  /** Window locked: runners gather to the gate, then the race starts. */
  gatherAndRun(seed: Uint8Array): void;
  /** Step 15: present this race's track variant (a pure function of
   * the race id; `forced` is the ?variant= QA hook). */
  setRaceContext(raceId: number, forced?: string | null): void;
  /** Step 20: mark the player's backed horse (gold ring + YOUR #N
   * tag) for as long as they have a bet in the presented race;
   * null clears the marker. */
  setYourHorse(horse: number | null): void;
}

/** Mutable bridge between the Phaser scene and the DOM UI (set by main.ts). */
export const raceBridge: {
  onOff: () => void;
  onFinish: (sim: RaceSim) => void;
  onSceneReady: (scene: RaceSceneHandle) => void;
  /** Called every frame while racing with the leader's speed (m/s). */
  onHoofbeat: (speedMps: number) => void;
  /** Step 12B: the main race ended in a DEAD HEAT (photo-finish beat). */
  onDeadHeat: (sim: RaceSim) => void;
  /** Step 12B: the sudden-death sprint is off (two finalists only).
   * Step 15: this now fires when the DUEL starts — the finalists run
   * on past the line; the hook's meaning (the tie-break is under way,
   * only the two finalists matter) is unchanged. */
  onSprint: (sim: RaceSim) => void;
  /** Step 15: a live commentary line computed from the real running
   * order (lead changes, moves, the duel's swaps) for the race feed. */
  onCommentary: (msg: string) => void;
} = {
  onOff: () => undefined,
  onFinish: () => undefined,
  onSceneReady: () => undefined,
  onHoofbeat: () => undefined,
  onDeadHeat: () => undefined,
  onSprint: () => undefined,
  onCommentary: () => undefined,
};
