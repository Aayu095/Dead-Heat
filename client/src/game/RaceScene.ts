/**
 * RaceScene — the side-view racecourse.
 *
 * Layered parallax (sky → grandstand → rail → dirt), 8 lanes on one
 * receding ground plane, dust at the hooves, a field-framing camera
 * that keeps the whole field in view and brings the finish post into
 * frame before the leader reaches it (Step 17), a finish the field
 * runs THROUGH at full speed — no freeze, no slow-mo at the line
 * (Step 16) — and a sweeping far bend through the middle of the
 * course (Step 18): lanes converge, horses shrink a touch, the
 * furniture arcs and the grandstand gives way to the tree line,
 * all as a presentation mapping over the sim's metres. The horses'
 * motion comes entirely from raceSim:
 * feed it the on-chain seed and the race you watch IS the race the
 * program settled — same winner, same order, every replay.
 */
import Phaser from 'phaser';
import { RUNNERS } from '../config';
import { raceBridge } from './bridge';
import {
  duelPositionAt,
  duelSpeedAt,
  positionAt,
  simulateRace,
  speedAt,
  SPRINT_LENGTH_M,
  TRACK_LENGTH_M,
  type RaceSim,
} from './raceSim';
import {
  GRANDSTAND_DAY,
  GRANDSTAND_GOLDEN,
  GRANDSTAND_MONSOON,
  GRANDSTAND_NIGHT,
  HILLS_DAY,
  HILLS_GOLDEN,
  HILLS_MONSOON,
  HILLS_NIGHT,
  mulberry32,
  paintGrandstand,
  paintHills,
  type GrandstandPalette,
  type HillsPalette,
} from './standArt';

const VIEW_W = 1280;
const VIEW_H = 720;
const START_X = 300;
// Step 16: the mapping widened (13 → 17 px/m) so the same derived
// time gaps open into bigger visible gaps and the camera travels
// further down the course; the pack no longer sits bunched in one
// screen for most of the race. Presentation only — the sim's times
// and order are untouched.
const PX_PER_M = 17;
const FINISH_X = START_X + TRACK_LENGTH_M * PX_PER_M;
// Step 15: the world grows past the finish post — the run-out plus the
// full duel stretch (a dead heat now runs ON past the line instead of
// restarting at the gate), with room to gallop out beyond both.
// Step 16: the world is sized in metres, because with the finish
// freeze gone a dead heat's duel starts wherever the pair's
// full-speed gallop-out has carried them (~345 m) and runs its
// 110 m from there — the course stays dressed to 530 m so the duel
// line (~460 m) and the gallop-out beyond it are always on course.
// Step 19: the course doubled to 600 m (see raceSim), so the dressed
// world keeps the same +230 m of headroom past the line: the duel
// now starts ~645 m, its line sits ~755 m, and the gallop-out beyond
// both stays on course to 830 m.
const WORLD_END_M = 830;
const WORLD_W = START_X + WORLD_END_M * PX_PER_M;
/**
 * Step 17 — title-screen proportions. Aayushi's Step 16 verdict: the
 * crowd band was a thin strip (92 px) pasted over a huge dirt field
 * (424 px), so ground and grandstand still read as separate layers.
 * On the TITLE screen the stand is 150 px against 330 px of dirt —
 * the band is thick in proportion to the ground, and the two read as
 * one place. The race view now mirrors those ratios: the stand is
 * painted at 148, the sky gives up height to it, and the dirt starts
 * lower and runs a touch tighter (lane step 44 → 40) so the ground
 * no longer dominates the frame. Everything vertical derives from
 * TRACK_TOP / LANE_Y / BAND_TOP below.
 */
const TRACK_TOP = 330;
const LANE_STEP = 40;
const LANE_Y = (i: number) => 378 + i * LANE_STEP;
/** Top edge of the top lane band; the bands tile LANE_STEP each. */
const BAND_TOP = LANE_Y(0) - LANE_STEP / 2;
const BAND_H = 8 * LANE_STEP;
const SKY_H = 252;
const STAND_H = 148;
/** Stand centre: its base tucks to TRACK_TOP + 2, as it always has. */
const STAND_CY = TRACK_TOP + 2 - STAND_H / 2;
/**
 * Step 17 — field-framing camera limits. The frame must always hold
 * the whole field: probed over 400 seeds, the widest racing spread
 * (incl. the run-out and the finish-post extension) needs zoom
 * ≈0.90, so 0.78 leaves headroom for outliers. The caps are 1.0 —
 * the camera NEVER zooms in. The backdrop (dirt included) is
 * camera-fixed, so zooming in does not pan the ground, it CROPS
 * the world vertically: at 1.15 the visible height falls to ~626
 * and the nearest runners are cut off at the bottom of the stage
 * (measured on the first Step 17 burst: the 8th runner reduced to
 * a sliver). At ≤1.0 every lane, hoof and shadow stays in frame.
 * Step 19 — the floor drops for the long course: over 400 seeds the
 * widest racing spread is now 112.6 m (the same speed differences
 * integrated over twice the time), needing zoom 0.603, and the p95
 * spread needs only 0.70 — so 0.55 holds even the freak seed with
 * the finish post blended in, while a typical race still frames at
 * 0.7–1.0. The bounds height (1400) still covers the 1309 px of
 * world height visible at 0.55.
 */
const CAM_ZOOM_MIN = 0.55;
const CAM_ZOOM_MAX = 1.0;
const CAM_ZOOM_MAX_DUEL = 1.0;
/** Half a horse of breathing room at each end of the framed span. */
const FRAME_MARGIN = 105;
// Step 12F: all 8 runner sheets share one geometry, and the horse's
// torso line sits at row ~58.8 of the 128px frame — ~5.2 rows ABOVE
// the frame centre. With the default centre origin, placing a sprite
// at LANE_Y put the frame's centre on the lane line and floated the
// body ~6–7px high (worst on the late runners, whose scale is
// largest), visibly off the stall numeral's line. Anchoring the
// origin on the torso line makes every `LANE_Y` placement a BODY-line
// placement — warm-up, gate, race and sprint alike.
const BODY_ORIGIN_Y = 58.8 / 128;
/**
 * Step 16 — the depth gradient. The title screen reads as a real
 * ground because its field shrinks toward the horizon; the lane race
 * had only a whisper of that (1.16 far → 1.37 near). The spread is
 * wider now — far lanes visibly smaller, near lanes visibly larger —
 * while the horses stay moderate (Step 10) and every placement still
 * anchors on the Step 12F torso line.
 */
const HORSE_SCALE = (i: number) => 1.05 + i * 0.058;

// ------------------------------------------------------------ Step 18: the bend
/**
 * Step 18 — THE BEND. Aayushi: the course is one straight strip and
 * feels like it — make it a bit round, a bit bigger. A full oval
 * would need top-down art we don't have, so the side view and the
 * approved horse art stay, and the course gains three acts: start
 * straight → a sweeping FAR BEND through the middle (40%–70% of the
 * race distance) → home straight to the finish. The bend is a pure
 * presentation mapping over the sim's metres: lane Ys converge
 * toward the far rail as the track turns away, horses shrink a
 * touch at the deepest point, the world-space furniture (lane
 * bands, dividers, distance posts) arcs through the same mapping,
 * and the backdrop crossfades from the grandstand to the tree line
 * — the far turn has no stand. Positions, finish order and times
 * in metres are untouched; smoke stays outcome-exact.
 */
const BEND_A_M = TRACK_LENGTH_M * 0.4; // 40% of the course (240 m on the long course)
const BEND_B_M = TRACK_LENGTH_M * 0.7; // 70% (420 m) — the home straight runs 420 → 600
/** Lane spread multiplier at the deepest point: step 40 → 26 px.
 * A floor, not a crush — adjacent lanes stay a clear step apart so
 * the field never melts into mush on the turn (Step 18 guardrail). */
const BEND_COMPRESS = 0.35;
/** Horses shrink to 0.85× at the deepest point of the turn. */
const BEND_MIN_SCALE = 0.85;
/** The whole lane stack lifts this far toward the horizon at depth. */
const BEND_RISE_PX = 12;
/** Convergence line: just above the far lane's body line. */
const BEND_C = LANE_Y(0) - 10;

/** 0 off the bend, 1 at its deepest — sin², so it eases in AND out
 * with zero slope at both ends: nothing pops as a runner crosses
 * the bend's edges. */
function bendFactor(posM: number): number {
  if (posM <= BEND_A_M || posM >= BEND_B_M) return 0;
  const s = Math.sin((Math.PI * (posM - BEND_A_M)) / (BEND_B_M - BEND_A_M));
  return s * s;
}

/** Map any track-plane Y at course position `posM` through the bend. */
function bendY(y: number, posM: number): number {
  const f = bendFactor(posM);
  if (f === 0) return y;
  return BEND_C + (y - BEND_C) * (1 - BEND_COMPRESS * f) - BEND_RISE_PX * f;
}

const bendLaneY = (i: number, posM: number): number => bendY(LANE_Y(i), posM);
const bendScale = (i: number, posM: number): number =>
  HORSE_SCALE(i) * (1 - (1 - BEND_MIN_SCALE) * bendFactor(posM));
// Step 13: the frame the field WAITS in. The LPC sheet has no true
// standing pose — frame 9 is its most gathered (both front legs down,
// hind legs tucked under the body), the one frame that reads as a
// horse standing on the ground instead of mid-stride. Frozen in the
// stall with the breathing bob it reads as a loaded, waiting runner.
const STAND_FRAME = 9;
/** Where a runner stands in its stall — the gate line itself. */
const GATE_X = (i: number) => START_X - (i % 2) * 10;

// ------------------------------------------------------------ Step 15: variants
/**
 * Track variants — four moods for the same course. The variant is a
 * pure function of the race id, so every viewer of a race (demo loop
 * or devnet) sees the same track the race was run on. The title
 * screen keeps its own classic look and never comes here.
 */
export type TrackVariant = 'day' | 'golden' | 'night' | 'monsoon';
const VARIANT_ORDER: TrackVariant[] = ['day', 'golden', 'night', 'monsoon'];
export function variantForRace(raceId: number): TrackVariant {
  return VARIANT_ORDER[((raceId % 4) + 4) % 4];
}

interface VariantSpec {
  sky: [number, number, number, number]; // gradient TL, TR, BL, BR
  stars: boolean;
  stand: GrandstandPalette;
  hills: HillsPalette;
  grass: { base: number; dotA: number; dotB: number; edgeTop: number; edgeBot: number };
  dirt: { base: number; speckA: number; speckB: number; clod: number; stone: number; wet: boolean };
  rail: number;
  railPost: number;
  sun: { disc: number; discScale: number; discAlpha: number; y: number; glow: number; glowAlpha: number; glowScale: number };
  cloudTint: number;
  skyTint: number; // multiplies the sky layer — the guaranteed mood lever
  mood: { color: number; alpha: number }; // full-stage lighting wash
  dustTint: number;
  splash: boolean; // monsoon: hoof spray instead of dust
}

const VARIANTS: Record<TrackVariant, VariantSpec> = {
  day: {
    sky: [0x1f8fe8, 0x1f8fe8, 0x4db2f7, 0xa5dcff],
    stars: false,
    stand: GRANDSTAND_DAY,
    hills: HILLS_DAY,
    grass: { base: 0x1cb457, dotA: 0x22c55e, dotB: 0x12a24a, edgeTop: 0x0b6e31, edgeBot: 0x7ee2a0 },
    dirt: { base: 0xc97436, speckA: 0xa85a24, speckB: 0xd98a48, clod: 0x8a4a1a, stone: 0xe8b07a, wet: false },
    rail: 0xf2eee0, railPost: 0xd8d2c0,
    sun: { disc: 0xffe97a, discScale: 1, discAlpha: 1, y: 72, glow: 0xffd94d, glowAlpha: 0.5, glowScale: 2.7 },
    cloudTint: 0xffffff,
    skyTint: 0xffffff,
    mood: { color: 0xffffff, alpha: 0 },
    dustTint: 0xffffff,
    splash: false,
  },
  golden: {
    sky: [0x3a4f9e, 0x3a4f9e, 0xf78c3c, 0xffe08a],
    stars: false,
    stand: GRANDSTAND_GOLDEN,
    hills: HILLS_GOLDEN,
    grass: { base: 0x1fa84a, dotA: 0x27b854, dotB: 0x128a3c, edgeTop: 0x0a622c, edgeBot: 0x74d68e },
    dirt: { base: 0xbf6a30, speckA: 0x9c5222, speckB: 0xd9823e, clod: 0x7e4216, stone: 0xeaa668, wet: false },
    rail: 0xf6e8d4, railPost: 0xdcc4a4,
    sun: { disc: 0xffb03a, discScale: 1.35, discAlpha: 1, y: 118, glow: 0xff9a3c, glowAlpha: 0.65, glowScale: 3.4 },
    cloudTint: 0xffd9b0,
    skyTint: 0xffe2b8,
    mood: { color: 0xff8c2e, alpha: 0.1 },
    dustTint: 0xffbe8a,
    splash: false,
  },
  night: {
    sky: [0x03061c, 0x03061c, 0x0a1840, 0x12234f],
    stars: true,
    stand: GRANDSTAND_NIGHT,
    hills: HILLS_NIGHT,
    grass: { base: 0x0e6e34, dotA: 0x127a3a, dotB: 0x0a5c2a, edgeTop: 0x06402a, edgeBot: 0x3f9e66 },
    dirt: { base: 0x74502e, speckA: 0x5c3c20, speckB: 0x8a6238, clod: 0x4c3016, stone: 0xa8825c, wet: false },
    rail: 0xc9d4e2, railPost: 0x9aa8ba,
    // the "sun" disc becomes the moon: pale, smaller, high
    sun: { disc: 0xdfe9ff, discScale: 0.8, discAlpha: 0.95, y: 64, glow: 0xaac4ff, glowAlpha: 0.22, glowScale: 2.2 },
    cloudTint: 0x33477a,
    skyTint: 0x3d5a94,
    mood: { color: 0x0a1440, alpha: 0.34 },
    dustTint: 0x8ea6c4,
    splash: false,
  },
  monsoon: {
    sky: [0x3d4a56, 0x3d4a56, 0x5f7484, 0x6d8598],
    stars: false,
    stand: GRANDSTAND_MONSOON,
    hills: HILLS_MONSOON,
    grass: { base: 0x0f7a3a, dotA: 0x128544, dotB: 0x0b6330, edgeTop: 0x074a24, edgeBot: 0x4aa86a },
    dirt: { base: 0x835631, speckA: 0x6b4423, speckB: 0x96683c, clod: 0x573a1c, stone: 0xb08a5c, wet: true },
    rail: 0xdde3e6, railPost: 0xb4bcc0,
    sun: { disc: 0xffffff, discScale: 1, discAlpha: 0, y: 72, glow: 0x9aa8b2, glowAlpha: 0.07, glowScale: 2.7 },
    cloudTint: 0x5a6a76,
    skyTint: 0xa8bccb,
    mood: { color: 0x33506e, alpha: 0.2 },
    dustTint: 0xd6e6f2,
    splash: true,
  },
};

export class RaceScene extends Phaser.Scene {
  private bridge = raceBridge;
  private horses: Phaser.GameObjects.Sprite[] = [];
  private shadows: Phaser.GameObjects.Image[] = [];
  private dust: Phaser.GameObjects.Particles.ParticleEmitter[] = [];
  private dustClock: number[] = [];
  private sky!: Phaser.GameObjects.TileSprite;
  private hills!: Phaser.GameObjects.TileSprite;
  private stand!: Phaser.GameObjects.TileSprite;
  // Step 18: the far bend's tree-line backdrop (stand slot, crossfaded
  // against the stand as the field rounds the turn) and the lerped
  // crossfade state, 0 = stand owns the backdrop, 1 = the bend does.
  private bendBack!: Phaser.GameObjects.TileSprite;
  private bendView = 0;
  private grass!: Phaser.GameObjects.TileSprite;
  private dirt!: Phaser.GameObjects.TileSprite;
  private rail!: Phaser.GameObjects.TileSprite;
  private sunGlow!: Phaser.GameObjects.Image;
  private sunDisc!: Phaser.GameObjects.Arc;
  private clouds: Phaser.GameObjects.Image[] = [];
  private banner!: Phaser.GameObjects.Text;
  // Step 12D: the EXPAND scale mode grows the logical size past the
  // 1280×720 base to fill the full-bleed stage. viewW/viewH track the
  // live size; every camera-fixed layer is re-fitted by layoutView().
  private viewW = VIEW_W;
  private viewH = VIEW_H;

  private mode: 'warmup' | 'gather' | 'racing' | 'cooldown' = 'warmup';
  private sim: RaceSim | null = null;
  private t = 0;
  private bobPhase: number[] = [];
  // Step 20 — the real opening gates: one barred front door per
  // stall, hinged at the stall's top-front corner. Closed (rotation
  // 0) through the whole betting window with the field standing
  // behind them; at the off they snap up together and the field
  // bursts out under them.
  private gateDoors: Phaser.GameObjects.Graphics[] = [];
  // Step 20 — the player's own horse: a pulsing gold ring on the
  // ground under it and a YOUR #N tag riding above it, in every
  // mode, for as long as the player has a bet in this race.
  private yourHorse = -1;
  private yourRing!: Phaser.GameObjects.Image;
  private yourTag!: Phaser.GameObjects.Text;
  private yourPulse: Phaser.Tweens.Tween | null = null;
  // Staging state: the gather token (a stale delayed start must
  // never fire), the finish beat, and the duel leader for its
  // commentary. Step 16: there is deliberately NO clock control at
  // the finish line any more — no freeze, no slow-mo hold; the
  // field runs through the line at full speed in every case, and a
  // dead heat is announced over the gallop-out, not over a still.
  private gatherSeq = 0;
  private maxFinish = 0;
  private finishBeatFired = false;
  private duelLeaderM = 0;
  // Step 16: the horizon shade over the dirt, and THE DUEL post —
  // movable dressing planted at each dead heat's own duel line.
  private horizon!: Phaser.GameObjects.Image;
  private duelPost!: Phaser.GameObjects.Graphics;
  private duelPostLabel!: Phaser.GameObjects.Text;
  // Dead-heat staging (Step 12B → Step 15): 0 = main race, 1 = photo-
  // finish beat, 2 = the field eases off while the finalists run on,
  // 3 = the duel, 4 = duel decided. Stays 0 for ordinary races.
  private dhStage = 0;
  private duelT = 0;
  /** Step 15: where (in metres) the duel leg starts for each finalist —
   * the pair were inseparable at the line, so they share one base. */
  private duelBaseM = TRACK_LENGTH_M;
  private duelSlowed = false;
  // Step 15 — track variant state.
  private variant: TrackVariant = 'day';
  private moodTint!: Phaser.GameObjects.Image;
  private floods: Phaser.GameObjects.Image[] = [];
  private rain!: Phaser.GameObjects.Particles.ParticleEmitter;
  private sunY = 72;
  // Step 15 — the living ending: after the result lands the field
  // gallops out and eases to a trot instead of freezing.
  private coolX: number[] = [];
  private coolV: number[] = [];
  private victoryHorse = -1;
  private spotlight!: Phaser.GameObjects.Image;
  private confetti!: Phaser.GameObjects.Particles.ParticleEmitter;
  // Step 15 — live commentary from the REAL running order.
  private lastLeader = -1;
  private lastCommentAt = 0;
  private commentCooldowns = new Map<string, number>();
  private orderSnapshots: Array<{ t: number; order: number[]; positions: number[] }> = [];
  private finalStraightCalled = false;
  private fastestBreakCalled = false;
  private duelPrevSign = 0;
  private duelFlyCalled = false;

  constructor() {
    super('race');
  }

  preload(): void {
    for (const r of RUNNERS) {
      this.load.spritesheet(`runner-${r.num}`, `assets/runner-${r.num}-${r.coat}.png`, {
        frameWidth: 128,
        frameHeight: 128,
      });
    }
  }

  create(): void {
    // Crisp pixel art (Step 12D, the user's headline condition): the
    // runner spritesheets sample NEAREST, so a horse scaled to its
    // Step 11 size shows hard pixel squares — never the smeared,
    // burst-pixel look of the HTML mockup. Only the horses: the sky,
    // crowd and dirt are painted art and keep smooth LINEAR sampling
    // so the Step 11 richness does not degrade.
    for (const r of RUNNERS) {
      this.textures.get(`runner-${r.num}`).setFilter(Phaser.Textures.FilterMode.NEAREST);
    }
    this.makeSharedTextures();
    // Step 15: every variant's course is painted up front under its
    // own texture keys — a variant switch is then a pure setTexture
    // swap, with no remove/regenerate step to go wrong mid-session.
    for (const v of VARIANT_ORDER) this.makeVariantTextures(v);
    const cx = VIEW_W / 2;

    // --- parallax layers (camera-fixed tile sprites, offset by scroll) ---
    this.sky = this.add.tileSprite(cx, SKY_H / 2, VIEW_W, SKY_H, 'skytex-day').setScrollFactor(0).setDepth(0);
    // sun with a soft halo — set left of the pot card so it stays visible
    this.sunGlow = this.add.image(945, 72, 'glowtex').setScrollFactor(0).setDepth(1).setTint(0xffd94d).setAlpha(0.5).setScale(2.7);
    this.sunDisc = this.add.circle(945, 72, 33, 0xffe97a, 1).setScrollFactor(0).setDepth(1);
    // distant tree/hill line behind the stand (crests peek over the roof)
    this.hills = this.add.tileSprite(cx, 200, VIEW_W, 76, 'hilltex-day').setScrollFactor(0).setDepth(1);
    this.clouds = [];
    for (let i = 0; i < 8; i++) {
      const c = this.add
        .image(Phaser.Math.Between(0, this.scale.width), Phaser.Math.Between(14, 150), i % 3 === 2 ? 'cloudtex2' : 'cloudtex')
        .setScrollFactor(0)
        .setDepth(1)
        .setAlpha(Phaser.Math.FloatBetween(0.5, 0.95))
        .setScale(Phaser.Math.FloatBetween(0.6, 1.9));
      this.clouds.push(c);
    }
    this.stand = this.add.tileSprite(cx, STAND_CY, VIEW_W, STAND_H, 'standtex-day').setScrollFactor(0).setDepth(2);
    // Step 18: the far bend's backdrop — a tree line in the stand's
    // slot, crossfaded in as the field rounds the turn (the far side
    // of a real course has no grandstand). Painted per variant from
    // the hills palette at stand height; starts invisible.
    this.bendBack = this.add
      .tileSprite(cx, STAND_CY, VIEW_W, STAND_H, 'bendtex-day')
      .setScrollFactor(0)
      .setDepth(1.5)
      .setAlpha(0);
    this.grass = this.add.tileSprite(cx, TRACK_TOP + 10, VIEW_W, 26, 'grasstex-day').setScrollFactor(0).setDepth(3);
    this.dirt = this.add
      // height reaches the very bottom of the 720 view (TRACK_TOP..720) —
      // the old 380 left a band of game background under the track,
      // invisible against the old pale sky but glaring on the azure one
      .tileSprite(cx, TRACK_TOP + (VIEW_H - TRACK_TOP) / 2, VIEW_W, VIEW_H - TRACK_TOP, 'dirttex-day')
      .setScrollFactor(0)
      .setDepth(4);
    this.rail = this.add.tileSprite(cx, TRACK_TOP + 26, VIEW_W, 54, 'railtex-day').setScrollFactor(0).setDepth(5);
    // Step 16: the horizon shade — a camera-fixed gradient over the
    // dirt that makes the ground RECED to the stand (see
    // makeSharedTextures): the dirt's far edge tucks under the rail
    // in ambient shadow instead of ending in a pasted seam.
    this.horizon = this.add
      .image(cx, TRACK_TOP, 'horizontex')
      .setOrigin(0.5, 0)
      .setScrollFactor(0)
      .setDepth(4.45);

    // --- dirt richness (world space, under the rail): alternating warm
    // lane bands, worn patches where hooves have churned the surface,
    // and the soft shadow the rail casts onto the track's far edge ---
    const gb = this.add.graphics().setDepth(4.5);
    // Step 18: the lane bands are polygons THROUGH the bend mapping —
    // sampled every 2 m, both edges arc with the course, so the
    // ground itself turns, not just the horses on it. Off the bend
    // the mapping is the identity and these are the old flat bands.
    const bandPoly = (topY: number, botY: number): Array<{ x: number; y: number }> => {
      const pts: Array<{ x: number; y: number }> = [];
      for (let x = 0; x <= WORLD_W; x += 2 * PX_PER_M) {
        pts.push({ x, y: bendY(topY, (x - START_X) / PX_PER_M) });
      }
      pts.push({ x: WORLD_W, y: bendY(topY, (WORLD_W - START_X) / PX_PER_M) });
      for (let x = WORLD_W; x >= 0; x -= 2 * PX_PER_M) {
        pts.push({ x, y: bendY(botY, (x - START_X) / PX_PER_M) });
      }
      pts.push({ x: 0, y: bendY(botY, (0 - START_X) / PX_PER_M) });
      return pts;
    };
    for (let i = 0; i < 8; i++) {
      const top = BAND_TOP + i * LANE_STEP;
      if (i % 2 === 1) gb.fillStyle(0x7a3c10, 0.1).fillPoints(bandPoly(top, top + LANE_STEP), true);
      else gb.fillStyle(0xffe0b0, 0.05).fillPoints(bandPoly(top, top + LANE_STEP), true);
    }
    // Step 16 — depth banding: the dirt is ONE ground plane receding
    // to a horizon, not eight stacked strips. Far lanes fall under a
    // cool shade, near lanes warm up, both easing lane by lane so
    // the eye reads distance down the track — the same far→near axis
    // as the horse scale gradient and the horizon shade.
    for (let i = 0; i < 8; i++) {
      const top = BAND_TOP + i * LANE_STEP;
      const f = i / 7; // 0 = far side (the horizon), 1 = near side (the viewer)
      gb.fillStyle(0x1e3050, 0.16 * (1 - f)).fillPoints(bandPoly(top, top + LANE_STEP), true);
      gb.fillStyle(0xffa04a, 0.1 * f).fillPoints(bandPoly(top, top + LANE_STEP), true);
    }
    const patchRnd = mulberry32(99);
    for (let i = 0; i < 46; i++) {
      const lane = Math.floor(patchRnd() * 8);
      const dark = patchRnd() > 0.42;
      gb.fillStyle(dark ? 0x8a4a1a : 0xf0b26a, 0.05 + patchRnd() * 0.05);
      const px = patchRnd() * WORLD_W;
      gb.fillEllipse(
        px,
        bendY(LANE_Y(lane) + (patchRnd() * 16 - 8), (px - START_X) / PX_PER_M),
        60 + patchRnd() * 150,
        8 + patchRnd() * 10,
      );
    }
    // the rail's shadow on the dirt's far edge (starts at the rail's foot)
    gb.fillStyle(0x4a2408, 0.18).fillPoints(bandPoly(TRACK_TOP + 53, TRACK_TOP + 59), true);
    gb.fillStyle(0x4a2408, 0.09).fillPoints(bandPoly(TRACK_TOP + 59, TRACK_TOP + 65), true);

    // --- world-space dressing ---
    const g = this.add.graphics().setDepth(6);
    // Step 16: the lane dividers all but disappear — at 0.28 they
    // ruled the dirt into stripes and flattened the ground; at 0.10
    // they still read as lane guides without fencing the plane.
    // Step 18: they are polylines through the bend mapping (2 m
    // samples), so the guides arc around the far turn with the field.
    g.lineStyle(2, 0xf5eeda, 0.1);
    for (let i = 0; i <= 8; i++) {
      const y0 = BAND_TOP + i * LANE_STEP;
      g.beginPath();
      for (let x = 0; x <= WORLD_W; x += 2 * PX_PER_M) {
        const y = bendY(y0, (x - START_X) / PX_PER_M);
        if (x === 0) g.moveTo(x, y);
        else g.lineTo(x, y);
      }
      g.lineTo(WORLD_W, bendY(y0, (WORLD_W - START_X) / PX_PER_M));
      g.strokePath();
    }
    // Step 18: a distance post is a thin quad whose top and bottom
    // follow the mapped band edges at its own metre mark, so the
    // posts lean into the curve instead of standing off it.
    const postQuad = (x: number, m: number): void => {
      const t = bendY(BAND_TOP, m);
      const b = bendY(BAND_TOP + BAND_H, m);
      g.fillPoints(
        [
          { x: x - 2, y: t },
          { x: x + 2, y: t },
          { x: x + 2, y: b },
          { x: x - 2, y: b },
        ],
        true,
      );
    };
    // distance posts every 25 m
    for (let m = 25; m < TRACK_LENGTH_M; m += 25) {
      const x = START_X + m * PX_PER_M;
      g.fillStyle(0xe8e2d0, 0.9);
      postQuad(x, m);
      this.add
        .text(x, bendY(BAND_TOP, m) - 14, `${m}`, { fontFamily: "'Bebas Neue', 'Arial Narrow', sans-serif", fontSize: '17px', color: '#ffffff' })
        .setOrigin(0.5, 1)
        .setDepth(6);
    }
    // Step 15: the stretch past the line gets its own quieter posts.
    // Step 16: they now run the full dressed course (the duel line
    // sits ~460 m out since the gallop-out sets the duel's start).
    for (let m = TRACK_LENGTH_M + 25; m <= WORLD_END_M - 25; m += 25) {
      const x = START_X + m * PX_PER_M;
      g.fillStyle(0xe8e2d0, 0.55);
      postQuad(x, m);
    }
    // Step 16: THE DUEL post is movable dressing, hidden until a
    // dead heat calls for it. With the finish freeze gone, the duel
    // starts wherever the pair's gallop-out has carried them, so
    // startDuel plants this post at duelBase + the sprint distance
    // — the lunge always happens AT the post. Drawn at local x = 0;
    // the objects are positioned by setX.
    this.duelPost = this.add.graphics().setDepth(6).setVisible(false);
    this.duelPost.fillStyle(0xffd21f, 0.9).fillRect(-2, BAND_TOP, 4, BAND_H);
    this.duelPostLabel = this.add
      .text(0, BAND_TOP - 14, 'THE DUEL', {
        fontFamily: "'Bebas Neue', 'Arial Narrow', sans-serif",
        fontSize: '15px',
        color: '#ffd21f',
      })
      .setOrigin(0.5, 1)
      .setDepth(6)
      .setVisible(false);
    // finish line + post
    g.fillStyle(0xffffff, 0.85).fillRect(FINISH_X - 2, BAND_TOP, 4, BAND_H);
    this.add.image(FINISH_X + 14, TRACK_TOP + 4, 'finishtex').setDepth(7).setOrigin(0.5, 0);
    this.add
      .text(FINISH_X + 14, TRACK_TOP - 14, 'FINISH', {
        fontFamily: "'Bebas Neue', 'Arial Narrow', sans-serif",
        fontSize: '21px',
        color: '#ffffff',
      })
      .setOrigin(0.5, 1)
      .setDepth(7);
    // start gate stalls
    for (let i = 0; i < 8; i++) {
      const y = LANE_Y(i);
      g.lineStyle(3, 0x0c7a36, 0.95).strokeRect(START_X - 96, y - 34, 92, 62);
      g.lineStyle(1, 0xffffff, 0.65).lineBetween(START_X - 96, y - 34, START_X - 96, y + 28);
      // the stall number is centred on the horse's body line (LANE_Y) —
      // it used to float above the stall's top edge and read detached
      // from the horse inside (Step 11-fix, user's call)
      this.add
        .text(START_X - 50, y + 11, `${i + 1}`, {
          fontFamily: "'Bebas Neue', 'Arial Narrow', sans-serif",
          fontSize: '19px',
          color: '#ffffff',
        })
        .setOrigin(0.5, 1)
        .setDepth(6);
    }

    // Step 20 — the stalls' barred FRONT DOORS (the real opening
    // gates). Each door is drawn in local space hanging from a hinge
    // at the stall's top-front corner: a deep-green frame with pale
    // vertical bars — the horse stands visible BEHIND the bars all
    // through the betting window, the way a loaded runner shows
    // through a real gate. At the off, openGates() snaps every door
    // up around its hinge in one beat and the field bursts out
    // underneath. Depth sits above the horses (20+i) so the bars
    // read in front of the runner they hold.
    this.gateDoors = [];
    for (let i = 0; i < 8; i++) {
      const door = this.add.graphics().setDepth(30 + i);
      door.fillStyle(0x0a5c2a, 0.92).fillRect(0, 0, 17, 62);
      door.fillStyle(0xf2eee0, 0.95);
      door.fillRect(3, 4, 2.5, 54);
      door.fillRect(7.25, 4, 2.5, 54);
      door.fillRect(11.5, 4, 2.5, 54);
      door.lineStyle(2, 0xffe97a, 0.9).strokeRect(0, 0, 17, 62);
      door.setPosition(START_X - 6, LANE_Y(i) - 34);
      this.gateDoors.push(door);
    }

    // --- horses ---
    // Step 17: create() can run TWICE on this instance — HOME stops
    // the scene and PLAY starts it again (Step 17's full stop). The
    // per-run arrays must be reset here, not just at construction:
    // without this, the second create() appends 8 fresh runners
    // behind the 8 DESTROYED ones from the first run, and
    // showWarmup's loop operates on corpses (spr.stop() throws
    // inside Phaser's AnimationState). The clouds/floods/dust arrays
    // were already re-initialised on their own lines above.
    this.horses = [];
    this.shadows = [];
    this.dustClock = [];
    this.bobPhase = [];
    for (let i = 0; i < 8; i++) {
      this.anims.create({
        key: `gallop-${i}`,
        frames: this.anims.generateFrameNumbers(`runner-${i + 1}`, { start: 0, end: 10 }),
        frameRate: 17,
        repeat: -1,
      });
      // The depth gradient (Step 16, HORSE_SCALE): ~135 px wide at
      // the far rail to ~186 px at the near rail — a touch larger
      // than the old scene at the near side, far from the mockup's
      // giant foreground horses; lane clarity comes first.
      const sc = HORSE_SCALE(i);
      const shadow = this.add
        .image(START_X, LANE_Y(i) + Math.round(38 * sc), 'shadowtex')
        .setDepth(8 + i)
        .setAlpha(0.42)
        .setScale(sc);
      const spr = this.add
        .sprite(START_X, LANE_Y(i), `runner-${i + 1}`, 0)
        .setOrigin(0.5, BODY_ORIGIN_Y) // Step 12F: position = body line
        .setDepth(20 + i)
        .setScale(sc);
      this.shadows.push(shadow);
      this.horses.push(spr);
      this.dustClock.push(0);
      this.bobPhase.push(i * 1.37);
    }
    this.makeDustEmitters();

    // Step 20 — the YOUR HORSE marker: a gold glow ring pooled on
    // the ground under the player's runner (below every horse, so
    // it grounds rather than covers) and a YOUR #N tag riding above
    // it. Both start hidden; setYourHorse() arms them and update()
    // walks them with the horse in every mode.
    this.yourRing = this.add
      .image(0, 0, 'glowtex')
      .setDepth(19)
      .setTint(0xffd21f)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setAlpha(0)
      .setVisible(false);
    this.yourTag = this.add
      .text(0, 0, '', {
        fontFamily: "'Bebas Neue', 'Arial Narrow', sans-serif",
        fontSize: '19px',
        color: '#ffd21f',
        stroke: '#141433',
        strokeThickness: 4,
      })
      .setOrigin(0.5, 1)
      .setDepth(65)
      .setVisible(false);

    this.banner = this.add
      .text(cx, 118, '', {
        fontFamily: "'Alfa Slab One', Georgia, serif",
        fontSize: '52px',
        color: '#ffd21f',
        stroke: '#141433',
        strokeThickness: 9,
      })
      .setOrigin(0.5)
      .setScrollFactor(0)
      .setDepth(60)
      .setAlpha(0);

    // --- Step 15 life layer (camera-fixed, above the world) ---
    // Night floodlight pools washing the dirt.
    this.floods = [];
    for (let i = 0; i < 3; i++) {
      const f = this.add
        .image(0, 430, 'glowtex')
        .setScrollFactor(0)
        .setDepth(4.6)
        .setBlendMode(Phaser.BlendModes.ADD)
        .setAlpha(0)
        .setScale(4.5, 6.5);
      this.floods.push(f);
    }
    // The variant's lighting wash over everything.
    this.moodTint = this.add
      .image(0, 0, 'whitetex')
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(55)
      .setAlpha(0);
    // The winner's spotlight (victory beat).
    this.spotlight = this.add
      .image(0, 0, 'glowtex')
      .setDepth(56)
      .setBlendMode(Phaser.BlendModes.ADD)
      .setTint(0xffe97a)
      .setAlpha(0)
      .setScale(3.4);
    // Confetti for the victory beat (one-shot bursts).
    this.confetti = this.add.particles(0, 0, 'confettitex', {
      speed: { min: 90, max: 250 },
      angle: { min: 225, max: 315 },
      gravityY: 330,
      lifespan: { min: 800, max: 1500 },
      quantity: 0,
      scale: { min: 0.5, max: 1 },
      rotate: { min: 0, max: 360 },
      alpha: { start: 1, end: 0.35 },
      tint: [0xffd21f, 0xf43f38, 0x12b5a5, 0xff5d8f, 0xffffff],
      emitting: false,
    });
    this.confetti.setDepth(58);
    // Monsoon rain — runs from birth but stays invisible until the
    // monsoon variant shows it (visibility is the whole switch).
    this.rain = this.add.particles(0, 0, 'raintex', {
      x: { min: -100, max: 2100 },
      y: -24,
      speedY: { min: 950, max: 1300 },
      speedX: { min: -95, max: -55 },
      lifespan: { min: 1100, max: 1500 },
      frequency: 16,
      quantity: 5,
      scale: 1,
      alpha: { start: 0.65, end: 0.15 },
      tint: 0xbfd4e6,
    });
    this.rain.setScrollFactor(0).setDepth(57).setVisible(false);

    // Step 17: the bounds box is deliberately generous vertically —
    // the field-framing camera zooms OUT below 1, which makes the
    // visible world taller than the 720 world; a tight box would
    // make Phaser centre/clamp the view and fight the framing.
    // scrollY is never driven, so the extra room is never shown:
    // every backdrop layer is camera-fixed and covers the screen.
    this.cameras.main.setBounds(0, -200, WORLD_W, 1400);
    // Step 12D: fit the camera-fixed layers to the live EXPAND size
    // now and on every later resize (window resizes, deck growth).
    this.layoutView();
    this.scale.on('resize', this.layoutView, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      this.scale.off('resize', this.layoutView, this);
    });
    this.showWarmup();
    // Phaser boots asynchronously — main.ts cannot reach this scene through
    // game.scene.keys at module-evaluation time. Announce readiness instead.
    this.bridge.onSceneReady(this);
  }

  /**
   * Step 12D — re-fit everything that is pinned to the CAMERA (sky,
   * hills, stand, grass, dirt, rail, sun, banner) to the live logical
   * size. World-space art (track, gate, posts, horses) never moves:
   * the EXPAND mode only widens/heightens the window onto the same
   * world, and the Step 11 art is re-fitted, never redrawn — the tile
   * sprites simply repeat their existing textures across the wider
   * stage, and the dirt stretches from TRACK_TOP to the live bottom.
   */
  private layoutView(): void {
    const W = this.scale.width;
    const H = this.scale.height;
    if (!W || !H || !this.sky) return;
    this.viewW = W;
    this.viewH = H;
    const cx = W / 2;
    this.sky.setPosition(cx, SKY_H / 2);
    this.sky.width = W;
    this.hills.setPosition(cx, 200);
    this.hills.width = W;
    this.stand.setPosition(cx, STAND_CY);
    this.stand.width = W;
    // Step 18: the bend's tree line shares the stand's slot and fit.
    if (this.bendBack) {
      this.bendBack.setPosition(cx, STAND_CY);
      this.bendBack.width = W;
    }
    this.grass.setPosition(cx, TRACK_TOP + 10);
    this.grass.width = W;
    this.dirt.setPosition(cx, TRACK_TOP + (H - TRACK_TOP) / 2);
    this.dirt.width = W;
    this.dirt.height = H - TRACK_TOP;
    // Step 16: the horizon shade stretches with the dirt it covers.
    if (this.horizon) {
      this.horizon.setPosition(cx, TRACK_TOP);
      this.horizon.setDisplaySize(W, H - TRACK_TOP);
    }
    this.rail.setPosition(cx, TRACK_TOP + 26);
    this.rail.width = W;
    // the sun keeps its Step 11 spot relative to the view (left of the
    // pot card, between the countdown ribbon and the card); Step 15:
    // its height is the variant's (low at golden hour, high moon…)
    const sunX = Math.round(W * (945 / VIEW_W));
    this.sunGlow.setPosition(sunX, this.sunY);
    this.sunDisc.setPosition(sunX, this.sunY);
    // Step 17: the banner rides over the sky — the thicker stand
    // (Step 17 proportions) now owns the band at y≈190.
    this.banner.setPosition(cx, 118);
    // Step 15 layers re-fit with the view.
    if (this.moodTint) this.moodTint.setDisplaySize(W, H);
    if (this.floods) {
      const fx = [0.22, 0.5, 0.78];
      this.floods.forEach((f, i) => f.setPosition(Math.round(W * fx[i]), Math.round(H * 0.6)));
    }
    this.cameras.main.setBounds(0, -200, WORLD_W, 1400);
  }

  /**
   * Step 19 — keep the camera-fixed backdrop FULL-BLEED at any zoom.
   * layoutView fits every backdrop layer to the live view at zoom 1,
   * but Phaser still applies the camera's zoom to scrollFactor-0
   * objects (around the view centre): as the field-framing camera
   * breathed out, the whole backdrop — dirt included — shrank
   * toward the centre into an island, and on the long course's deep
   * zoom-outs (0.55–0.70) runners were visibly galloping off the
   * dirt onto the stage background. (The mechanism is as old as the
   * zoom itself; at Step 17's 0.9-ish working zooms the bands were
   * a few percent and went unnoticed.) The counter-transform below
   * restores each fitted layer's layout composition exactly: scale
   * by 1/z and re-place its layout position through the same zoom,
   * so the backdrop is invariant while the world zooms beneath it.
   * Runs every frame from update()'s parallax block, in every mode.
   * Deliberate exclusions: the clouds (their drift rewrites x every
   * frame, and soft blobs read fine a touch smaller) and the rain
   * emitter (particle space, not a fitted layer).
   */
  private fitBackdrop(): void {
    if (!this.sky) return;
    const z = this.cameras.main.zoom;
    const W = this.viewW;
    const H = this.viewH;
    if (!W || !H || !z) return;
    const cx = W / 2;
    const cy = H / 2;
    const inv = 1 / z;
    // A layer whose layout (zoom-1) position is (bx, by) with base
    // scale (sx, sy) renders at its layout composition when placed
    // at c + (b − c)/z with scale s/z.
    const fix = (
      o:
        | Phaser.GameObjects.Image
        | Phaser.GameObjects.TileSprite
        | Phaser.GameObjects.Shape,
      bx: number,
      by: number,
      sx: number,
      sy: number,
    ): void => {
      o.setScale(sx * inv, sy * inv);
      o.setPosition(cx + (bx - cx) * inv, cy + (by - cy) * inv);
    };
    fix(this.sky, cx, SKY_H / 2, 1, 1);
    fix(this.hills, cx, 200, 1, 1);
    fix(this.stand, cx, STAND_CY, 1, 1);
    if (this.bendBack) fix(this.bendBack, cx, STAND_CY, 1, 1);
    fix(this.grass, cx, TRACK_TOP + 10, 1, 1);
    fix(this.dirt, cx, TRACK_TOP + (H - TRACK_TOP) / 2, 1, 1);
    fix(this.rail, cx, TRACK_TOP + 26, 1, 1);
    // the sun pair keep their variant scales (applyVariant owns them)
    const sunSpec = VARIANTS[this.variant].sun;
    const sunX = Math.round(W * (945 / VIEW_W));
    fix(this.sunGlow, sunX, this.sunY, sunSpec.glowScale, sunSpec.glowScale);
    fix(this.sunDisc, sunX, this.sunY, sunSpec.discScale, sunSpec.discScale);
    // the floodlight pools keep their painted stretch
    if (this.floods) {
      const fx = [0.22, 0.5, 0.78];
      this.floods.forEach((f, i) => fix(f, Math.round(W * fx[i]), Math.round(H * 0.6), 4.5, 6.5));
    }
    // the horizon shade and the mood wash are display-sized rather
    // than scaled: re-derive their display size through the zoom.
    if (this.horizon) {
      this.horizon.setDisplaySize(W * inv, (H - TRACK_TOP) * inv);
      this.horizon.setPosition(cx, cy + (TRACK_TOP - cy) * inv);
    }
    if (this.moodTint) {
      this.moodTint.setDisplaySize(W * inv, H * inv);
      this.moodTint.setPosition(cx + (0 - cx) * inv, cy + (0 - cy) * inv);
    }
    // the banner: position only — flashBanner's pop tween owns its
    // scale, and a correctly placed banner at zoom size beats a
    // full-size one drifting down over the stand.
    if (this.banner) this.banner.setPosition(cx, cy + (118 - cy) * inv);
  }

  // ---------------------------------------------------------- Step 15: variants
  /**
   * Called by the DOM UI whenever a race is presented (id adopted,
   * betting opened, or a late joiner lands mid-race). The variant is
   * a pure function of the race id — every viewer of the same race
   * sees the same track. Idempotent: a repeat call for the same
   * variant is a no-op. `forced` is the ?variant= QA hook.
   */
  setRaceContext(raceId: number, forced?: string | null): void {
    const v =
      forced && (VARIANT_ORDER as string[]).includes(forced)
        ? (forced as TrackVariant)
        : variantForRace(raceId);
    if (v !== this.variant) this.applyVariant(v);
  }

  private applyVariant(v: TrackVariant): void {
    this.variant = v;
    const spec = VARIANTS[v];
    // re-skin the layers from the pre-painted variant textures
    this.sky.setTexture(`skytex-${v}`);
    this.hills.setTexture(`hilltex-${v}`);
    this.stand.setTexture(`standtex-${v}`);
    this.bendBack.setTexture(`bendtex-${v}`);
    this.grass.setTexture(`grasstex-${v}`);
    this.dirt.setTexture(`dirttex-${v}`);
    this.rail.setTexture(`railtex-${v}`);
    // sun / moon
    this.sunY = spec.sun.y;
    this.sunDisc.setFillStyle(spec.sun.disc, spec.sun.discAlpha);
    this.sunDisc.setScale(spec.sun.discScale);
    this.sunGlow.setTint(spec.sun.glow).setAlpha(spec.sun.glowAlpha).setScale(spec.sun.glowScale);
    const sunX = Math.round(this.viewW * (945 / VIEW_W));
    this.sunGlow.setPosition(sunX, this.sunY);
    this.sunDisc.setPosition(sunX, this.sunY);
    // clouds take the sky's mood
    this.sky.setTint(spec.skyTint);
    for (const c of this.clouds) c.setTint(spec.cloudTint);
    // the lighting wash + floodlights
    this.moodTint.setTint(spec.mood.color).setAlpha(spec.mood.alpha);
    for (const f of this.floods) f.setAlpha(v === 'night' ? 0.2 : 0);
    // hoof particles in the variant's material (dust / spray)
    this.makeDustEmitters();
    // rain only in the monsoon (the emitter runs from birth behind
    // setVisible(false) — toggling visibility is the whole switch,
    // so there is no start/stop state to get wrong)
    this.rain.setVisible(v === 'monsoon');
  }

  /** (Re)build the per-horse hoof emitters in the variant's material. */
  private makeDustEmitters(): void {
    for (const e of this.dust) e.destroy();
    this.dust = [];
    const spec = VARIANTS[this.variant];
    for (let i = 0; i < 8; i++) {
      const emitter = this.add.particles(0, 0, 'softdot',
        spec.splash
          ? {
              // monsoon spray: kicked-up water, pops up and falls fast
              speed: { min: 20, max: 72 },
              angle: { min: 115, max: 185 },
              lifespan: { min: 150, max: 330 },
              quantity: 0,
              scale: { start: 0.34, end: 0.02 },
              alpha: { start: 0.5, end: 0 },
              tint: spec.dustTint,
              emitting: false,
            }
          : {
              speed: { min: 8, max: 42 },
              angle: { min: 150, max: 205 },
              lifespan: { min: 260, max: 560 },
              quantity: 0,
              scale: { start: 0.55, end: 0.05 },
              alpha: { start: 0.32, end: 0 },
              tint: spec.dustTint,
              emitting: false,
            });
      emitter.setDepth(15 + i);
      this.dust.push(emitter);
    }
  }

  /** A quick crowd bounce — the stand hops when the race ignites. */
  private crowdBounce(times = 3): void {
    this.tweens.killTweensOf(this.stand);
    this.tweens.add({
      targets: this.stand,
      y: STAND_CY - 3,
      duration: 130,
      ease: 'Quad.easeOut',
      yoyo: true,
      repeat: times - 1,
      onComplete: () => this.stand.setY(STAND_CY),
    });
  }

  // ---------------------------------------------------------- public control
  /** Kept for the bridge contract — the gate scene is now the warm-up. */
  showGate(): void {
    this.showWarmup();
  }

  /**
   * Betting window open (Step 13 — replaces the Step 11 parade): the
   * field WAITS at the gate. Every runner stands in its own stall on
   * the gate line, in the sheet's gathered stand frame with the
   * animation stopped — calm, straight, readable. No galloping in place, no scattered warm-up echelon (the user's
   * hands-on verdict on the old parade: horses "running without
   * moving" on their own patch of dirt). The only motion is the slow
   * breathing bob in update() — ≤±1px, so every body stays on its
   * stall numeral's line (Step 12F).
   */
  showWarmup(): void {
    this.mode = 'warmup';
    this.sim = null;
    this.t = 0;
    this.dhStage = 0;
    this.duelT = 0;
    this.gatherSeq += 1; // a pending gather start is now stale
    this.finishBeatFired = false;
    this.duelLeaderM = 0;
    this.duelSlowed = false;
    this.victoryHorse = -1;
    this.coolX = [];
    this.coolV = [];
    // Step 18: the gate sits on the start straight — the backdrop is
    // the stand's, full stop, whatever the last race left behind.
    this.bendView = 0;
    if (this.stand) this.stand.setAlpha(1);
    if (this.bendBack) this.bendBack.setAlpha(0);
    if (this.duelPost) this.duelPost.setVisible(false);
    if (this.duelPostLabel) this.duelPostLabel.setVisible(false);
    if (this.spotlight) this.spotlight.setAlpha(0);
    // Step 20: a fresh race loads behind CLOSED gates — any door a
    // previous race left flipped open comes back down, instantly.
    for (const door of this.gateDoors) {
      this.tweens.killTweensOf(door);
      door.setRotation(0);
      door.setVisible(true);
    }
    if (this.cameras.main) this.cameras.main.setZoom(1);
    this.resetCommentary();
    for (let i = 0; i < 8; i++) {
      const spr = this.horses[i];
      this.tweens.killTweensOf(spr);
      this.tweens.killTweensOf(this.shadows[i]);
      spr.setAlpha(1); // a dead heat may have dimmed/faded the field
      spr.setScale(HORSE_SCALE(i)); // a victory pulse may have grown it
      spr.stop();
      spr.setFrame(STAND_FRAME);
      spr.setPosition(GATE_X(i), LANE_Y(i));
      this.shadows[i].setScale(HORSE_SCALE(i)); // placeRunner may have shrunk it on the bend
      this.shadows[i].setPosition(GATE_X(i), LANE_Y(i) + Math.round(38 * spr.scaleY));
    }
    this.cameras.main.scrollX = 0;
  }

  /**
   * Window locked: the field is already standing in the gate, so
   * there is nothing to gather — just the held breath before the off
   * (Step 20: ~0.6 s in the stalls, doors still shut), then the bell,
   * the doors snap open together and the race breaks from the line
   * the horses have been standing on.
   */
  gatherAndRun(seed: Uint8Array): void {
    if (this.mode === 'racing' || this.mode === 'gather') return;
    this.mode = 'gather';
    const seq = ++this.gatherSeq;
    this.time.delayedCall(600, () => {
      if (this.mode === 'gather' && this.gatherSeq === seq) {
        this.openGates();
        this.runRace(seed);
      }
    });
  }

  /**
   * Step 20 — the gates fly open: every stall door snaps up around
   * its top hinge in the same 160 ms beat (a real gate opens all at
   * once or it isn't a start), with a puff of dirt at each door's
   * foot as the field bursts through.
   */
  private openGates(): void {
    for (let i = 0; i < 8; i++) {
      const door = this.gateDoors[i];
      if (!door) continue;
      this.tweens.killTweensOf(door);
      this.tweens.add({
        targets: door,
        rotation: -1.85,
        duration: 160,
        ease: 'Quad.easeIn',
      });
      this.dust[i]?.explode(6, START_X + 6, LANE_Y(i) + 30);
    }
  }

  /**
   * Step 20 — arm (or clear) the YOUR HORSE marker. Called by the
   * DOM UI whenever the presented race's own-bet state changes: the
   * marker belongs to THIS race's bet, so a fresh race with no bet
   * clears it and a placed bet lights it up — in the stall, through
   * the race, and into the gallop-out.
   */
  setYourHorse(horse: number | null): void {
    this.yourHorse = horse !== null && horse >= 0 && horse < 8 ? horse : -1;
    if (this.yourPulse) {
      this.yourPulse.stop();
      this.yourPulse = null;
    }
    if (this.yourHorse < 0) {
      if (this.yourRing) this.yourRing.setVisible(false);
      if (this.yourTag) this.yourTag.setVisible(false);
      return;
    }
    this.yourTag.setText(`YOUR #${this.yourHorse + 1}`);
    this.yourRing.setVisible(true).setAlpha(0.5).setScale(2.1);
    this.yourTag.setVisible(true);
    this.yourPulse = this.tweens.add({
      targets: this.yourRing,
      scale: 2.5,
      alpha: 0.32,
      duration: 620,
      ease: 'Sine.easeInOut',
      yoyo: true,
      repeat: -1,
    });
  }

  runRace(seed: Uint8Array): void {
    this.sim = simulateRace(seed);
    this.mode = 'racing';
    this.t = 0;
    this.dhStage = 0;
    this.duelT = 0;
    this.maxFinish = Math.max(...this.sim.finishTimes);
    this.finishBeatFired = false;
    this.duelLeaderM = 0;
    this.duelSlowed = false;
    this.duelBaseM = TRACK_LENGTH_M;
    this.victoryHorse = -1;
    this.spotlight.setAlpha(0);
    this.resetCommentary();
    for (let i = 0; i < 8; i++) {
      this.horses[i].setAlpha(1);
      this.horses[i].play(`gallop-${i}`);
      this.horses[i].anims.timeScale = 0.4;
      // Step 20: the burst out of the gate kicks up a proper cloud —
      // one fat puff at each stall mouth as the doors fly open.
      this.dust[i]?.explode(16, GATE_X(i) + 34, LANE_Y(i) + Math.round(40 * HORSE_SCALE(i)));
    }
    this.flashBanner("THEY'RE OFF!", 1100);
    this.crowdBounce(2);
    this.bridge.onOff();
  }

  private resetCommentary(): void {
    this.lastLeader = -1;
    this.lastCommentAt = 0;
    this.commentCooldowns.clear();
    this.orderSnapshots = [];
    this.finalStraightCalled = false;
    this.fastestBreakCalled = false;
    this.duelPrevSign = 0;
    this.duelFlyCalled = false;
  }

  // ---------------------------------------------------------- dead heat → the duel
  /**
   * Step 15 — the tie is settled by RUNNING ON, not by restarting.
   * The main race ended in a dead heat: after the held photo-finish
   * beat, the beaten field eases off and dims while the two finalists
   * — still locked together past the line — run on into the duel.
   * Nobody teleports, nobody returns to a gate: the race simply
   * refuses to end until one of them takes it.
   */
  private beginDuelPrep(): void {
    const sim = this.sim;
    if (!sim || !sim.duel || this.mode !== 'racing') return;
    this.dhStage = 2;
    const finalists = [sim.primaryWinner, sim.tiedRival];
    for (let i = 0; i < 8; i++) {
      if (!finalists.includes(i)) {
        this.tweens.add({ targets: this.horses[i], alpha: 0.5, duration: 500 });
      }
    }
    // Step 16: no "THEY RUN ON!" banner — DEAD HEAT! is still on
    // screen over the gallop-out, and a second banner would stomp
    // it. The dimming field and the pair running on tell the story;
    // the DOM feed carries the words.
    this.crowdBounce(3);
    this.time.delayedCall(700, () => {
      if (this.mode === 'racing' && this.dhStage === 2) this.startDuel();
    });
  }

  private startDuel(): void {
    const sim = this.sim;
    if (!sim || !sim.duel || this.mode !== 'racing') return;
    // The pair were inseparable at the line and through the beat —
    // the duel starts from their shared position, dead level.
    const a = positionAt(sim, sim.primaryWinner, this.t);
    const b = positionAt(sim, sim.tiedRival, this.t);
    this.duelBaseM = (a + b) / 2;
    // Step 16: plant THE DUEL post at THIS duel's line — the pair's
    // full-speed gallop-out set the start, the sprint distance sets
    // the line, and the lunge happens at the post.
    const postX = START_X + (this.duelBaseM + SPRINT_LENGTH_M) * PX_PER_M;
    this.duelPost.setX(postX).setVisible(true);
    this.duelPostLabel.setX(postX).setVisible(true);
    this.dhStage = 3;
    this.duelT = 0;
    this.duelLeaderM = 0;
    this.duelSlowed = false;
    this.duelPrevSign = 0;
    this.duelFlyCalled = false;
    for (const h of [sim.primaryWinner, sim.tiedRival]) {
      this.horses[h].setAlpha(1);
      this.horses[h].play(`gallop-${h}`);
    }
    this.flashBanner('WINNER TAKES ALL!', 1000);
    this.bridge.onSprint(sim);
    // (no bridge.onOff here: its DOM contract is "THEY'RE OFF!" +
    // the start bell — firing it would stomp THE DUEL label in the
    // same tick. Hoofbeat audio never stopped; it streams via
    // onHoofbeat every frame.)
  }

  // ---------------------------------------------------------- the living ending
  /**
   * Step 15 — the winner's moment: a spotlight finds them, the crowd
   * bounces and confetti goes up, all over a scene that is still
   * alive — the field is galloping out behind the result panel,
   * easing down to a trot, not frozen mid-stride.
   */
  private victoryBeat(horse: number): void {
    this.victoryHorse = horse;
    const spr = this.horses[horse];
    this.spotlight.setPosition(spr.x, spr.y - 55);
    this.tweens.killTweensOf(this.spotlight);
    this.spotlight.setAlpha(0);
    this.tweens.add({ targets: this.spotlight, alpha: 0.5, duration: 600, ease: 'Quad.easeOut' });
    this.confetti.explode(70, spr.x, spr.y - 70);
    this.time.delayedCall(380, () => {
      if (this.victoryHorse === horse) this.confetti.explode(40, spr.x + 26, spr.y - 84);
    });
    this.tweens.killTweensOf(spr);
    const base = HORSE_SCALE(horse);
    this.tweens.add({
      targets: spr,
      scaleX: base * 1.07,
      scaleY: base * 1.07,
      duration: 300,
      ease: 'Quad.easeOut',
      yoyo: true,
      hold: 200,
    });
    this.crowdBounce(4);
  }

  /**
   * Hand the scene from the sim's curves to the cooldown integrator:
   * every horse keeps its current position and speed, then eases
   * toward a trot (~3.2 m/s) over the next stretch of track. Runs
   * until the next race's showWarmup resets the stage.
   */
  private enterCooldown(): void {
    if (this.mode !== 'racing' || !this.sim) return;
    const sim = this.sim;
    this.mode = 'cooldown';
    this.coolX = [];
    this.coolV = [];
    for (let i = 0; i < 8; i++) {
      let posM: number;
      let speed: number;
      if (sim.duel && this.dhStage >= 3 && (i === sim.primaryWinner || i === sim.tiedRival)) {
        posM = this.duelBaseM + duelPositionAt(sim, i, this.duelT);
        speed = duelSpeedAt(sim, i, this.duelT);
      } else {
        posM = positionAt(sim, i, this.t);
        speed = speedAt(sim, i, this.t);
      }
      this.coolX.push(START_X + posM * PX_PER_M);
      this.coolV.push(Math.max(2.6, Math.min(speed, 12)));
      this.horses[i].play(`gallop-${i}`);
    }
  }

  // ---------------------------------------------------------- commentary
  /**
   * Step 15 — live commentary from the REAL running order. Every line
   * is computed from the horses' actual positions this frame: lead
   * changes, horses gaining ground against a ~2.5 s-old snapshot,
   * gaps closing, the duel's lead swaps. Nothing is scripted ahead
   * and nothing is invented — if the race is a procession, the feed
   * stays quiet rather than lying about excitement.
   */
  private comment(key: string, msg: string, now: number, cooldownMs: number): void {
    if (now - this.lastCommentAt < 1400) return;
    if (now - (this.commentCooldowns.get(key) ?? -Infinity) < cooldownMs) return;
    this.commentCooldowns.set(key, now);
    this.lastCommentAt = now;
    this.bridge.onCommentary(msg);
  }

  private raceCommentary(now: number, t: number, positions: number[], leaderPos: number): void {
    const order = positions
      .map((p, h) => ({ p, h }))
      .sort((a, b) => b.p - a.p)
      .map((x) => x.h);
    const leader = order[0];
    // keep a short rolling history of the field for move detection
    const snaps = this.orderSnapshots;
    if (!snaps.length || t - snaps[snaps.length - 1].t >= 1.25) {
      snaps.push({ t, order: [...order], positions: [...positions] });
      while (snaps.length > 4) snaps.shift();
    }
    const old = snaps.length > 1 ? snaps[0] : null;

    if (!this.fastestBreakCalled && t >= 1.15) {
      this.fastestBreakCalled = true;
      this.comment('break', `#${leader + 1} ${RUNNERS[leader].name} breaks fastest!`, now, 60000);
    }
    if (this.lastLeader >= 0 && leader !== this.lastLeader && t > 3) {
      this.comment('lead', `#${leader + 1} ${RUNNERS[leader].name} takes the lead!`, now, 2200);
    }
    this.lastLeader = leader;

    // Step 19: both triggers are fractions of the course (245/300 and
    // 190/300 on the short course) so they ride the long course.
    if (!this.finalStraightCalled && leaderPos >= TRACK_LENGTH_M * (245 / 300)) {
      this.finalStraightCalled = true;
      this.comment('straight', `Into the final straight — #${leader + 1} ${RUNNERS[leader].name} leads!`, now, 60000);
    }
    if (leaderPos > TRACK_LENGTH_M * (190 / 300) && leaderPos - positions[order[1]] < 1.6) {
      this.comment('neck', `Neck and neck at the front!`, now, 7000);
    }
    if (old && t - old.t >= 2) {
      // a horse climbing two or more places into contention
      for (const h of order.slice(0, 4)) {
        const was = old.order.indexOf(h);
        const is = order.indexOf(h);
        if (was - is >= 2) {
          this.comment(`move-${h}`, `#${h + 1} ${RUNNERS[h].name} is making a move!`, now, 9000);
          break;
        }
      }
      // a challenger visibly closing on the leader
      for (const h of order.slice(1, 3)) {
        const gapNow = leaderPos - positions[h];
        const gapThen = old.positions[old.order[0]] - old.positions[h];
        if (gapThen - gapNow >= 5 && gapNow < 14) {
          this.comment(`close-${h}`, `#${h + 1} ${RUNNERS[h].name} is closing fast!`, now, 9000);
          break;
        }
      }
    }
  }

  private duelCommentary(now: number, posA: number, posB: number): void {
    const sim = this.sim;
    if (!sim) return;
    const gap = posA - posB; // primaryWinner-relative
    const sign = gap > 0.3 ? 1 : gap < -0.3 ? -1 : 0;
    if (sign !== 0 && this.duelPrevSign !== 0 && sign !== this.duelPrevSign) {
      const newLeader = sign > 0 ? sim.primaryWinner : sim.tiedRival;
      this.comment('duel-flip', `#${newLeader + 1} ${RUNNERS[newLeader].name} edges back in front!`, now, 1100);
    }
    if (sign !== 0) this.duelPrevSign = sign;
    if (Math.abs(gap) < 1.0 && this.duelLeaderM > 40) {
      this.comment('duel-neck', `Nothing between them in the duel!`, now, 6000);
    }
    if (!this.duelFlyCalled && this.duelLeaderM > 82) {
      this.duelFlyCalled = true;
      this.comment('duel-fly', `They're flying — this duel goes right to the line!`, now, 60000);
    }
  }

  // ---------------------------------------------------------- internals
  /**
   * Step 18 — the one placement path for a running horse: the sim's
   * metres go through the bend mapping (lane convergence + shrink +
   * lift) and the shadow follows the same mapping, so horse, shadow
   * and ground all turn together and nothing pops at the bend's
   * edges. Off the bend the mapping is the identity and this is
   * exactly the Step 16/17 placement. Dust call sites read the same
   * mapped lane Y via bendLaneY, so the spray turns too.
   */
  private placeRunner(i: number, posM: number, bob: number): void {
    const spr = this.horses[i];
    const s = bendScale(i, posM);
    const y = bendLaneY(i, posM);
    spr.x = START_X + posM * PX_PER_M;
    spr.y = y + bob;
    spr.setScale(s);
    const sh = this.shadows[i];
    sh.setPosition(spr.x, y + Math.round(38 * s));
    sh.setScale(s);
  }

  /**
   * Step 17 — the field-framing camera. One rule replaces the old
   * leader-chase rig: THE WHOLE FIELD IS ALWAYS IN FRAME. The caller
   * supplies the world-x span that must be visible (already widened
   * with margins, and — in the final straight — extended to the
   * finish post); the zoom breathes out as the span stretches and
   * settles back to 1 as it bunches, and the view centres on the
   * span. Zoom and scroll are lerped, so the breathing is a glide,
   * never a snap. (Step 16's
   * longer world let the tail of the field fall off the left edge —
   * a bettor could not see the whole race. The gaps she asked for
   * now open INSIDE the frame.)
   */
  private frameCamera(deltaMs: number, minX: number, maxX: number, zoomMax: number): void {
    const cam = this.cameras.main;
    const span = Math.max(1, maxX - minX);
    const targetZoom = Phaser.Math.Clamp(this.viewW / span, CAM_ZOOM_MIN, zoomMax);
    cam.zoom += (targetZoom - cam.zoom) * Math.min(1, deltaMs / 300);
    const visW = this.viewW / cam.zoom;
    const target = Phaser.Math.Clamp((minX + maxX) / 2 - visW / 2, 0, Math.max(0, WORLD_W - visW));
    cam.scrollX += (target - cam.scrollX) * Math.min(1, deltaMs / 110);
  }

  /** The framed span of the whole field right now, margins included. */
  private fieldSpan(): [number, number] {
    let minX = Infinity;
    let maxX = -Infinity;
    for (let i = 0; i < 8; i++) {
      const x = this.horses[i].x;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    return [minX - FRAME_MARGIN, maxX + FRAME_MARGIN];
  }

  private flashBanner(text: string, holdMs: number): void {
    this.banner.setText(text);
    this.tweens.killTweensOf(this.banner);
    this.banner.setAlpha(0).setScale(0.85);
    this.tweens.add({
      targets: this.banner,
      alpha: 1,
      scale: 1,
      duration: 180,
      ease: 'Back.easeOut',
      yoyo: true,
      hold: holdMs,
    });
  }

  update(_time: number, deltaMs: number): void {
    const cam = this.cameras.main;
    // parallax offsets
    this.sky.tilePositionX = cam.scrollX * 0.08;
    this.hills.tilePositionX = cam.scrollX * 0.18;
    this.stand.tilePositionX = cam.scrollX * 0.3;
    this.grass.tilePositionX = cam.scrollX;
    this.dirt.tilePositionX = cam.scrollX;
    this.rail.tilePositionX = cam.scrollX;
    for (const c of this.clouds) {
      c.x -= deltaMs * 0.004;
      if (c.x < -190) c.x = this.viewW + 190;
    }

    // Step 18 — the backdrop follows the FIELD around the course:
    // over the straights the grandstand owns the background; on the
    // far bend it crossfades to the tree line (the far turn has no
    // stand), and back again for the home straight. Driven by the
    // field's centre and lerped, so the swap is a glide as the field
    // enters and leaves the turn — never a cut. Runs in every mode:
    // at the gate and past the finish the factor is 0 and the stand
    // simply stays.
    if (this.bendBack && this.horses.length === 8) {
      let mn = Infinity;
      let mx = -Infinity;
      for (let i = 0; i < 8; i++) {
        const hx = this.horses[i].x;
        if (hx < mn) mn = hx;
        if (hx > mx) mx = hx;
      }
      const centreM = ((mn + mx) / 2 - START_X) / PX_PER_M;
      const target = bendFactor(centreM);
      // ~200 ms time constant: a glide, not a cut — but tight enough
      // that the swap completes while the field is ON the bend (at
      // 350 ms the stand was still ghosting through the tree line in
      // the Step 18 verification crops).
      this.bendView += (target - this.bendView) * Math.min(1, deltaMs / 200);
      if (Math.abs(target - this.bendView) < 0.002) this.bendView = target;
      this.stand.setAlpha(1 - this.bendView);
      this.bendBack.setAlpha(this.bendView);
      this.bendBack.tilePositionX = cam.scrollX * 0.3;
    }

    this.fitBackdrop();

    // Step 20: the YOUR HORSE marker walks with its horse in every
    // mode — standing in the stall, racing, duelling, galloping out.
    if (this.yourHorse >= 0 && this.horses[this.yourHorse]) {
      const spr = this.horses[this.yourHorse];
      this.yourRing.setPosition(spr.x, spr.y + Math.round(36 * spr.scaleY));
      // The tag hugs the jockey's head: the lanes are 40 px apart
      // while a horse stands ~110 px tall, so a high float lands
      // the tag over the horse two lanes up and reads as THEIR
      // marker. At 58×scale it sits just over this horse's head,
      // and ring + tag bracket the one runner.
      this.yourTag.setPosition(spr.x, spr.y - Math.round(58 * spr.scaleY));
    }

    if (this.mode === 'warmup') {
      // Gate idle (Step 13): the field stands in its stalls — no
      // gallop, no dust. Only a slow breathing bob (≤±1px, ~7 s
      // period): spr.y is the horse's body line (BODY_ORIGIN_Y), and
      // at ±1px it stays on the stall numeral's line (Step 12F).
      const now = _time / 1000;
      for (let i = 0; i < 8; i++) {
        this.horses[i].y = LANE_Y(i) + Math.sin(now * 0.9 + this.bobPhase[i]) * 1;
      }
      return;
    }
    if (this.mode === 'gather') return; // the gather tweens own the horses

    if (this.mode === 'cooldown') {
      // Step 15 — the living ending: the result is already up, but
      // the field gallops out and eases down to a trot over the next
      // stretch of track. Nothing freezes behind the result panel.
      const camZ = this.cameras.main;
      const dt = deltaMs / 1000;
      for (let i = 0; i < 8; i++) {
        this.coolV[i] += (3.2 - this.coolV[i]) * (1 - Math.exp(-dt / 1.8));
        this.coolX[i] += this.coolV[i] * PX_PER_M * dt;
        const spr = this.horses[i];
        spr.x = this.coolX[i];
        spr.y = LANE_Y(i) + Math.sin(_time * 0.007 + this.bobPhase[i]) * Math.min(2.2, this.coolV[i] * 0.14);
        spr.anims.timeScale = Phaser.Math.Clamp(this.coolV[i] / 19, 0.22, 1.3);
        this.shadows[i].setPosition(spr.x, LANE_Y(i) + Math.round(38 * spr.scaleY));
      }
      if (this.victoryHorse >= 0) {
        const w = this.horses[this.victoryHorse];
        this.spotlight.setPosition(w.x, w.y - 55);
        const visW = this.viewW / camZ.zoom;
        const target = Phaser.Math.Clamp(w.x - visW * 0.42, 0, WORLD_W - visW);
        camZ.scrollX += (target - camZ.scrollX) * Math.min(1, deltaMs / 140);
      }
      camZ.zoom += (1 - camZ.zoom) * Math.min(1, deltaMs / 400);
      return;
    }

    if (this.mode !== 'racing' || !this.sim) return;
    const sim = this.sim;

    if (this.dhStage === 4) return; // duel decided — cooldown handoff owns the field

    if (this.dhStage === 2) {
      // Duel prep (Step 15): the beaten field eases off past the
      // line while the two finalists — still locked together — run
      // on. The finalists share one averaged position: they were
      // inseparable at the line and they stay that way until the
      // duel itself separates them.
      this.t += deltaMs / 1000;
      const t2 = this.t;
      const shared =
        (positionAt(sim, sim.primaryWinner, t2) + positionAt(sim, sim.tiedRival, t2)) / 2;
      let topSpeed = 0;
      for (let i = 0; i < 8; i++) {
        const isF = i === sim.primaryWinner || i === sim.tiedRival;
        const pos = isF ? shared : positionAt(sim, i, t2);
        const speed = speedAt(sim, i, t2);
        if (speed > topSpeed) topSpeed = speed;
        const bob = Math.sin(t2 * 9 + this.bobPhase[i]) * Math.min(2.6, speed * 0.16);
        this.placeRunner(i, pos, bob);
        this.horses[i].anims.timeScale = Phaser.Math.Clamp(speed / 19, 0.12, 1.5);
      }
      this.bridge.onHoofbeat(topSpeed);
      // Step 17: the whole field is still the story during the prep —
      // it is framed entire, exactly as in the main race.
      const [prepMin, prepMax] = this.fieldSpan();
      this.frameCamera(deltaMs, prepMin, prepMax, CAM_ZOOM_MAX);
      return;
    }

    if (this.dhStage === 3 && sim.duel) {
      // ---- THE DUEL (Step 15): the finalists run on, locked together ----
      const duel = sim.duel;
      // Slow-motion lunge: as the leader closes on the duel line the
      // clock eases so the last strides can be read, then releases
      // into the gallop-out once both are home.
      const sf =
        this.duelLeaderM >= SPRINT_LENGTH_M - 12 && this.duelT < duel.finishTimes[duel.loser]
          ? 0.35
          : 1;
      const dtS = (deltaMs / 1000) * sf;
      this.duelT += dtS;
      this.t += dtS; // the beaten field coasts in the same slowed world
      const dst = this.duelT;
      let leaderSpeed = 0;
      const rel: Record<number, number> = {};
      this.duelLeaderM = 0;
      for (const h of [sim.primaryWinner, sim.tiedRival]) {
        const r = duelPositionAt(sim, h, dst);
        rel[h] = r;
        if (r > this.duelLeaderM) this.duelLeaderM = r;
        const speed = duelSpeedAt(sim, h, dst);
        if (speed > leaderSpeed) leaderSpeed = speed;
        const spr = this.horses[h];
        const bob = Math.sin(dst * 9 + this.bobPhase[h]) * Math.min(2.6, speed * 0.16);
        this.placeRunner(h, this.duelBaseM + r, bob);
        spr.anims.timeScale = Phaser.Math.Clamp(speed / 19, 0.15, 1.5);
        this.dustClock[h] -= deltaMs;
        if (speed > 5 && this.dustClock[h] <= 0) {
          this.dust[h].explode(2, spr.x - 40 * spr.scaleY, bendLaneY(h, this.duelBaseM + r) + Math.round(40 * spr.scaleY));
          this.dustClock[h] = Phaser.Math.Clamp(195 - speed * 7.5, 45, 160);
        }
      }
      // the beaten six gallop out and ease off behind the duel
      for (let i = 0; i < 8; i++) {
        if (i === sim.primaryWinner || i === sim.tiedRival) continue;
        const pos = positionAt(sim, i, this.t);
        const speed = speedAt(sim, i, this.t);
        const bob = Math.sin(this.t * 9 + this.bobPhase[i]) * Math.min(2.6, speed * 0.16);
        this.placeRunner(i, pos, bob);
        this.horses[i].anims.timeScale = Phaser.Math.Clamp(speed / 19, 0.1, 1.5);
      }
      this.bridge.onHoofbeat(leaderSpeed);
      this.duelCommentary(_time, rel[sim.primaryWinner], rel[sim.tiedRival]);
      // Step 17 — the duel is framed on the pair, and THE DUEL post
      // is blended into the frame over the pair's last ~60 m, so the
      // lunge happens at a post the viewer has already seen coming —
      // the same climax framing as the main finish.
      const aX = this.horses[sim.primaryWinner].x;
      const bX = this.horses[sim.tiedRival].x;
      let duelMax = Math.max(aX, bX) + FRAME_MARGIN;
      const postBlend = Phaser.Math.Clamp((this.duelLeaderM - (SPRINT_LENGTH_M - 60)) / 25, 0, 1);
      if (postBlend > 0) {
        const postX = START_X + (this.duelBaseM + SPRINT_LENGTH_M) * PX_PER_M;
        duelMax = Math.max(duelMax, Phaser.Math.Linear(duelMax, postX + 120, postBlend));
      }
      this.frameCamera(deltaMs, Math.min(aX, bX) - FRAME_MARGIN, duelMax, CAM_ZOOM_MAX_DUEL);
      if (dst >= duel.duration) {
        this.dhStage = 4;
        this.flashBanner(`#${duel.winner + 1} TAKES THE DUEL!`, 1500);
        this.victoryBeat(duel.winner);
        this.enterCooldown();
        this.time.delayedCall(1150, () => this.bridge.onFinish(sim));
      }
      return;
    }

    // Step 16: the race clock is never touched — full speed through
    // the line, through the gallop-out, in every finish.
    this.t += deltaMs / 1000;
    const t = this.t;

    let leaderPos = 0;
    let leaderSpeed = 0;
    const positions: number[] = [];
    for (let i = 0; i < 8; i++) {
      const pos = positionAt(sim, i, t);
      positions.push(pos);
      if (pos > leaderPos) leaderPos = pos;
      const speed = speedAt(sim, i, t);
      if (speed > leaderSpeed) leaderSpeed = speed;
      const spr = this.horses[i];
      const bob = Math.sin(t * 9 + this.bobPhase[i]) * Math.min(2.6, speed * 0.16);
      this.placeRunner(i, pos, bob);
      spr.anims.timeScale = Phaser.Math.Clamp(speed / 19, 0.15, 1.5);
      // dust at the hooves, rate ∝ speed — emitted on the mapped
      // lane line, so the spray follows the field around the bend
      this.dustClock[i] -= deltaMs;
      if (speed > 5 && this.dustClock[i] <= 0) {
        this.dust[i].explode(2, spr.x - 40 * spr.scaleY, bendLaneY(i, pos) + Math.round(40 * spr.scaleY));
        this.dustClock[i] = Phaser.Math.Clamp(195 - speed * 7.5, 45, 160);
      }
    }

    // Gallop audio cue for the DOM-side sound engine (it throttles ∝ speed).
    this.bridge.onHoofbeat(leaderSpeed);

    // Step 17 — field-framing camera (replaces the front-four chase
    // rig): the whole field stays in frame from the break to the
    // gallop-out. In the final straight the framed span extends to
    // the FINISH POST — blended in over the leader's last ~35% of
    // the course (Step 19: 195 m → 260 m of 300, now 390 m → 520 m
    // of 600, as fractions so it rides the course length) — so the
    // climax is framed BEFORE the leader reaches it and the field
    // visibly crosses the line on screen (Step 16's race never
    // showed the ending at a line at all).
    if (this.dhStage === 0) this.raceCommentary(_time, t, positions, leaderPos);
    const [spanMin, spanMax] = this.fieldSpan();
    let frameMax = spanMax;
    const finishBlend = Phaser.Math.Clamp(
      (leaderPos - TRACK_LENGTH_M * 0.65) / (TRACK_LENGTH_M * (65 / 300)),
      0,
      1,
    );
    if (finishBlend > 0) {
      frameMax = Math.max(frameMax, Phaser.Math.Linear(frameMax, FINISH_X + 120, finishBlend));
    }
    this.frameCamera(deltaMs, spanMin, frameMax, CAM_ZOOM_MAX);

    // DEAD HEAT (Step 16): both finalists are home and cannot be
    // split — and NOTHING stops. There is no approach slow-mo and no
    // near-freeze hold any more (the Step 13/15 staging): the
    // announcement lands while the pair is still galloping out at
    // full speed, and half a second later the duel staging takes
    // over from the run-on — the beaten field dims, the pair run
    // on. The moment reads because the race refuses to end, not
    // because the picture froze.
    if (sim.deadHeat && this.dhStage === 0 && t >= sim.finishTimes[sim.primaryWinner] + 0.18) {
      this.dhStage = 1;
      this.flashBanner('DEAD HEAT!', 1200);
      this.bridge.onDeadHeat(sim);
      this.time.delayedCall(500, () => this.beginDuelPrep());
    }

    // Finish beat (Step 13): the whole field is home — the result
    // gets a breath before the banner lands. The horses are still
    // coasting through the run-out (their motion curves ease them
    // out; nobody stops dead at the line), and the scene keeps
    // integrating until sim.duration as before. Step 15: the
    // winner's victory beat lands with the result.
    if (!sim.deadHeat && !this.finishBeatFired && t >= this.maxFinish + 1.15) {
      this.finishBeatFired = true;
      this.time.delayedCall(600, () => {
        if (this.mode === 'racing' && this.sim === sim && !sim.deadHeat) {
          this.victoryBeat(sim.winner);
          this.bridge.onFinish(sim);
        }
      });
    }

    // Step 15: no hard stop at sim.duration — the field hands over
    // to the cooldown integrator and gallops out behind the result.
    if (t >= sim.duration && !sim.deadHeat) {
      this.enterCooldown();
    }
  }

  // ---------------------------------------------------------- generated textures
  /** Textures every variant shares (posts, particles, glows). */
  private makeSharedTextures(): void {
    const g = this.add.graphics();
    // finish post with chequer band
    g.fillStyle(0xf5f2e8, 1).fillRect(0, 0, 16, 110);
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 2; c++)
        if ((r + c) % 2 === 0) g.fillStyle(0x1c1c1c, 1).fillRect(c * 8, r * 8, 8, 8);
    g.generateTexture('finishtex', 16, 110);
    g.clear();
    // soft dust dot (radial-ish: concentric circles)
    g.fillStyle(0xd9b98a, 0.16).fillCircle(16, 16, 16);
    g.fillStyle(0xd9b98a, 0.22).fillCircle(16, 16, 11);
    g.fillStyle(0xe3c491, 0.3).fillCircle(16, 16, 6);
    g.generateTexture('softdot', 32, 32);
    g.clear();
    // horse shadow — Step 16: a soft pool, not a hard disc. Three
    // concentric ellipses fall off to nothing at the rim, grounding
    // each horse on the ground plane the way the title field reads.
    g.fillStyle(0x000000, 0.14).fillEllipse(64, 10, 124, 18);
    g.fillStyle(0x000000, 0.16).fillEllipse(64, 10, 100, 14);
    g.fillStyle(0x000000, 0.2).fillEllipse(64, 10, 74, 10);
    g.generateTexture('shadowtex', 128, 20);
    g.clear();
    // Step 16 — the horizon shade: a vertical gradient laid over
    // the dirt (camera-fixed) so the ground RECEDES to the stand
    // instead of jutting at the viewer as a flat wall. A cool
    // ambient-occlusion band tucks the dirt's far edge under the
    // rail and the stand's base — no pasted seam, no floating
    // layers — it clears through the mid-ground, and a warm breath
    // at the near edge brings the ground toward the viewer. Painted
    // as 4px strips between colour/alpha stops.
    {
      const stops: Array<[number, number, number]> = [
        // [fraction down the dirt, colour, alpha]
        [0, 0x101c38, 0.36],
        [0.08, 0x101c38, 0.18],
        [0.3, 0x101c38, 0],
        [0.72, 0xff9a44, 0],
        [1, 0xff9a44, 0.1],
      ];
      const HH = 256;
      for (let y = 0; y < HH; y += 4) {
        const f = y / HH;
        let a = stops[0];
        let b = stops[stops.length - 1];
        for (let s = 0; s < stops.length - 1; s++) {
          if (f >= stops[s][0] && f <= stops[s + 1][0]) {
            a = stops[s];
            b = stops[s + 1];
            break;
          }
        }
        const span = Math.max(0.0001, b[0] - a[0]);
        const k = Phaser.Math.Clamp((f - a[0]) / span, 0, 1);
        const c = Phaser.Display.Color.Interpolate.ColorWithColor(
          Phaser.Display.Color.IntegerToColor(a[1]),
          Phaser.Display.Color.IntegerToColor(b[1]),
          100,
          k * 100,
        );
        g.fillStyle(Phaser.Display.Color.GetColor(c.r, c.g, c.b), a[2] + (b[2] - a[2]) * k);
        g.fillRect(0, y, 4, 4);
      }
      g.generateTexture('horizontex', 4, HH);
      g.clear();
    }
    // cloud
    g.fillStyle(0xffffff, 0.9);
    g.fillEllipse(50, 22, 92, 30);
    g.fillEllipse(30, 26, 56, 22);
    g.fillEllipse(74, 26, 60, 24);
    g.generateTexture('cloudtex', 110, 44);
    g.clear();
    // wider, fluffier cloud for variety
    g.fillStyle(0xffffff, 0.92);
    g.fillEllipse(75, 26, 132, 36);
    g.fillEllipse(40, 31, 80, 26);
    g.fillEllipse(112, 31, 86, 28);
    g.fillEllipse(76, 18, 74, 26);
    g.generateTexture('cloudtex2', 150, 48);
    g.clear();
    // soft radial glow (the sun's halo — same recipe as the title scene)
    g.fillStyle(0xffffff, 0.1).fillCircle(64, 64, 64);
    g.fillStyle(0xffffff, 0.14).fillCircle(64, 64, 46);
    g.fillStyle(0xffffff, 0.2).fillCircle(64, 64, 30);
    g.fillStyle(0xffffff, 0.3).fillCircle(64, 64, 17);
    g.generateTexture('glowtex', 128, 128);
    g.clear();
    // plain white — the mood wash is this, tinted and scaled
    g.fillStyle(0xffffff, 1).fillRect(0, 0, 4, 4);
    g.generateTexture('whitetex', 4, 4);
    g.clear();
    // confetti fleck (tinted per-particle by the emitter)
    g.fillStyle(0xffffff, 1).fillRect(0, 0, 9, 6);
    g.generateTexture('confettitex', 9, 6);
    g.clear();
    // rain streak — a thin vertical fade
    g.fillGradientStyle(0xffffff, 0xffffff, 0xffffff, 0xffffff, 0, 0, 0.6, 0.6);
    g.fillRect(0, 0, 3, 26);
    g.generateTexture('raintex', 3, 26);
    g.clear();
    g.destroy();
  }

  /** The course's painted layers in one variant's palette (Step 15). */
  private makeVariantTextures(variant: TrackVariant): void {
    const spec = VARIANTS[variant];
    const g = this.add.graphics();
    // sky gradient (Step 17: painted at the new, shorter sky height)
    g.fillGradientStyle(spec.sky[0], spec.sky[1], spec.sky[2], spec.sky[3], 1);
    g.fillRect(0, 0, 1024, SKY_H);
    if (spec.stars) {
      const srnd = mulberry32(4242);
      for (let i = 0; i < 130; i++) {
        g.fillStyle(0xffffff, 0.35 + srnd() * 0.6);
        const s = srnd() < 0.12 ? 3 : 2;
        g.fillRect(srnd() * 1020, srnd() * 190, s, s);
      }
    }
    g.generateTexture(`skytex-${variant}`, 1024, SKY_H);
    g.clear();
    // grandstand: roof, fascia + bunting, three tiered crowd rows, base
    // (shared painter — see standArt.ts; replaces the confetti-noise band)
    // Step 17: painted at the title screen's thickness (148 vs the old
    // 92) — the painter is height-parametric, so the tiers, bunting
    // and base all scale with the band.
    paintGrandstand(g, 1024, STAND_H, 7, spec.stand);
    g.generateTexture(`standtex-${variant}`, 1024, STAND_H);
    g.clear();
    // distant tree/hill line behind the stand
    paintHills(g, 1024, 76, 13, spec.hills);
    g.generateTexture(`hilltex-${variant}`, 1024, 76);
    g.clear();
    // Step 18: the far bend's tree line — the hills painter at stand
    // height, a different seed so it doesn't read as a stretched
    // copy of the peek layer behind the stand. This is the backdrop
    // the stand crossfades to while the field rounds the turn.
    paintHills(g, 1024, STAND_H, 29, spec.hills);
    g.generateTexture(`bendtex-${variant}`, 1024, STAND_H);
    g.clear();
    // grass — emerald infield with mowing stripes at the track's far edge
    const gr = spec.grass;
    g.fillStyle(gr.base, 1).fillRect(0, 0, 256, 26);
    g.fillStyle(0xffffff, 0.14).fillRect(0, 0, 64, 26).fillRect(128, 0, 64, 26);
    g.fillStyle(gr.edgeTop, 1).fillRect(0, 0, 256, 2);
    g.fillStyle(gr.edgeBot, 0.5).fillRect(0, 24, 256, 2);
    for (let i = 0; i < 500; i++) {
      g.fillStyle(i % 2 ? gr.dotA : gr.dotB, 0.7);
      g.fillRect(Phaser.Math.Between(0, 254), Phaser.Math.Between(0, 24), 2, 2);
    }
    g.generateTexture(`grasstex-${variant}`, 256, 26);
    g.clear();
    // dirt track — rich warm brown with clods and pale stones worked in
    const d = spec.dirt;
    g.fillStyle(d.base, 1).fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1500; i++) {
      g.fillStyle(i % 3 ? d.speckA : d.speckB, 0.55);
      g.fillRect(Phaser.Math.Between(0, 254), Phaser.Math.Between(0, 254), 3, 2);
    }
    for (let i = 0; i < 260; i++) {
      g.fillStyle(d.clod, 0.5);
      g.fillRect(Phaser.Math.Between(0, 252), Phaser.Math.Between(0, 252), 4, 3);
    }
    for (let i = 0; i < 120; i++) {
      g.fillStyle(d.stone, 0.5);
      g.fillRect(Phaser.Math.Between(0, 253), Phaser.Math.Between(0, 253), 2, 2);
    }
    if (d.wet) {
      // monsoon sheen: standing-water streaks catching the grey light
      const wrnd = mulberry32(77);
      for (let i = 0; i < 46; i++) {
        g.fillStyle(0xd8e4ea, 0.05 + wrnd() * 0.05);
        g.fillRect(wrnd() * 220, wrnd() * 250, 24 + wrnd() * 60, 2);
      }
    }
    g.generateTexture(`dirttex-${variant}`, 256, 256);
    g.clear();
    // rail: posts + two white rails
    g.fillStyle(spec.rail, 1).fillRect(0, 8, 160, 5);
    g.fillStyle(spec.rail, 1).fillRect(0, 30, 160, 5);
    g.fillStyle(spec.railPost, 1).fillRect(6, 0, 7, 54);
    g.generateTexture(`railtex-${variant}`, 160, 54);
    g.clear();
    g.destroy();
  }
}
