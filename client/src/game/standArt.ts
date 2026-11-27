/**
 * standArt — shared generated course art for RaceScene and TitleScene
 * (Step 11 richness pass).
 *
 * The old crowd was a flat field of random confetti dots — it read as TV
 * static. These painters give the grandstand real structure instead:
 * a red/white roof edge, a dark fascia with hanging bunting, three crowd
 * tiers (dark silhouette rows behind lit coloured heads, split by
 * walkways), and a green base band. A second painter draws the distant
 * tree/hill line that sits behind the stand. Everything is drawn with a
 * seeded PRNG so the art is identical on every load.
 */
import Phaser from 'phaser';

/** Deterministic PRNG (mulberry32) for reproducible generated art. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CROWD = [0xffd23e, 0xff5d8f, 0x6ee7ff, 0xffffff, 0xffa53e, 0x7dff6a, 0xff8a5c];
const SILHOUETTES = [0x2a1e52, 0x33245f, 0x241a45, 0x3a2a68];
const BUNTING = [0xf43f38, 0xffd21f, 0xffffff, 0x12b5a5, 0xff8a3c];

/**
 * Step 15 — track-variant palettes. The painters take an optional
 * palette; the default is the classic Day look, byte-for-byte the
 * Step 11 art. Golden Hour warms everything toward the sunset, Night
 * drops the stand into shadow with the crowd lit like phone-torches,
 * Monsoon desaturates toward wet grey-green.
 */
export interface GrandstandPalette {
  roofA: number;
  roofB: number;
  pinstripe: number;
  fasciaA: number;
  fasciaB: number;
  field: number;
  silhouettes: number[];
  crowd: number[];
  crowdAlpha: number;
  shoulder: number;
  walkway: number;
  walkwayLine: number;
  base: number;
}

export const GRANDSTAND_DAY: GrandstandPalette = {
  roofA: 0xd8362c, roofB: 0xf4f4f4, pinstripe: 0xffd21f,
  fasciaA: 0x3a2566, fasciaB: 0x241a45, field: 0x4b3577,
  silhouettes: SILHOUETTES, crowd: CROWD, crowdAlpha: 0.95,
  shoulder: 0x241a45, walkway: 0x1c1440, walkwayLine: 0x8f7bd8, base: 0x2e7d46,
};

export const GRANDSTAND_GOLDEN: GrandstandPalette = {
  roofA: 0xc23a24, roofB: 0xf6e3c8, pinstripe: 0xffc21f,
  fasciaA: 0x472a52, fasciaB: 0x2c1c3e, field: 0x57395f,
  silhouettes: [0x38203e, 0x42264a, 0x301a38, 0x4a2c52], crowd: CROWD, crowdAlpha: 0.95,
  shoulder: 0x301a38, walkway: 0x241233, walkwayLine: 0xa887c8, base: 0x2c6e3c,
};

export const GRANDSTAND_NIGHT: GrandstandPalette = {
  roofA: 0x6e201c, roofB: 0x9aa0ac, pinstripe: 0xc9a227,
  fasciaA: 0x1c1440, fasciaB: 0x110b2a, field: 0x201842,
  silhouettes: [0x0d0820, 0x120c2a, 0x0a0618, 0x160f33],
  crowd: [0xd8b93a, 0xcf6f92, 0x5fb7cc, 0xcfd4dc, 0xd88f3a, 0x5fc76a, 0xd87a52],
  crowdAlpha: 0.8,
  shoulder: 0x0d0820, walkway: 0x08051a, walkwayLine: 0x4a3f7d, base: 0x14402a,
};

export const GRANDSTAND_MONSOON: GrandstandPalette = {
  roofA: 0x9c322c, roofB: 0xd4d7d9, pinstripe: 0xd8b52a,
  fasciaA: 0x2e2450, fasciaB: 0x1e1838, field: 0x382c58,
  silhouettes: [0x1c1433, 0x241b40, 0x181029, 0x2a2145],
  crowd: [0xd8c95e, 0xcc7a96, 0x6fc3d4, 0xe3e6e8, 0xd89a52, 0x74cc7d, 0xcc8a68],
  crowdAlpha: 0.88,
  shoulder: 0x1a1230, walkway: 0x140e2a, walkwayLine: 0x6a5c9c, base: 0x256b3c,
};

export interface HillsPalette {
  back: number;
  backAlpha: number;
  front: number;
  treeDark: number;
  treeLight: number;
}

export const HILLS_DAY: HillsPalette = { back: 0x5da866, backAlpha: 0.7, front: 0x2e7d4f, treeDark: 0x1d4d2c, treeLight: 0x256b3e };
export const HILLS_GOLDEN: HillsPalette = { back: 0x9a8a52, backAlpha: 0.7, front: 0x51682f, treeDark: 0x2f4520, treeLight: 0x3d5c28 };
export const HILLS_NIGHT: HillsPalette = { back: 0x16263f, backAlpha: 0.85, front: 0x0d1d33, treeDark: 0x081426, treeLight: 0x0b1e33 };
export const HILLS_MONSOON: HillsPalette = { back: 0x55695c, backAlpha: 0.75, front: 0x36543f, treeDark: 0x223c2c, treeLight: 0x2b4c37 };

/**
 * Paint a structured grandstand into `g` over a W×H canvas:
 * roof trim → gold pinstripe → fascia → 3 crowd tiers → bunting → base.
 */
export function paintGrandstand(
  g: Phaser.GameObjects.Graphics,
  W: number,
  H: number,
  seed = 7,
  pal: GrandstandPalette = GRANDSTAND_DAY,
): void {
  const rnd = mulberry32(seed);
  const roofH = Math.max(10, Math.round(H * 0.16));
  const fasciaH = Math.max(6, Math.round(H * 0.09));
  const crowdTop = roofH + fasciaH;
  const baseH = Math.max(9, Math.round(H * 0.13));
  const crowdBot = H - baseH;

  // --- roof: red/white trim blocks (the roof's front edge) ---
  const block = 64;
  for (let x = 0, i = 0; x < W; x += block, i++) {
    g.fillStyle(i % 2 === 0 ? pal.roofA : pal.roofB, 1);
    g.fillRect(x, 0, block, roofH);
    g.fillStyle(0x000000, 0.12).fillRect(x, roofH - 3, block, 3);
  }
  // gold pinstripe under the roof
  g.fillStyle(pal.pinstripe, 1).fillRect(0, roofH, W, 2);

  // --- fascia: deep violet band the bunting hangs from (solid bands,
  // not a gradient fill — gradient fills latch the previous fill colour
  // in generated textures and rendered gold) ---
  g.fillStyle(pal.fasciaA, 1).fillRect(0, roofH + 2, W, Math.ceil(fasciaH * 0.55));
  g.fillStyle(pal.fasciaB, 1).fillRect(0, roofH + 2 + Math.ceil(fasciaH * 0.55), W, fasciaH - Math.ceil(fasciaH * 0.55));

  // --- crowd field ---
  g.fillStyle(pal.field, 1).fillRect(0, crowdTop, W, crowdBot - crowdTop);

  // --- three tiers: silhouette row behind, lit heads in front ---
  const tiers = 3;
  const th = (crowdBot - crowdTop) / tiers;
  for (let t = 0; t < tiers; t++) {
    const ty = crowdTop + t * th;
    // back row of people: dark head circles + a shoulder band
    const headR = Phaser.Math.Clamp(th * 0.3, 3.2, 8);
    const headY = ty + th * 0.36;
    g.fillStyle(pal.shoulder, 0.85).fillRect(0, headY, W, th * 0.42);
    for (let x = headR; x < W; x += headR * 2 + 2.5) {
      const jx = x + (rnd() - 0.5) * 3;
      const jy = headY + (rnd() - 0.5) * 2;
      g.fillStyle(pal.silhouettes[Math.floor(rnd() * pal.silhouettes.length)], 1);
      g.fillCircle(jx, jy, headR * (0.85 + rnd() * 0.3));
    }
    // lit crowd in front of the silhouettes
    const dots = Math.round((W * th) / 24);
    for (let i = 0; i < dots; i++) {
      g.fillStyle(pal.crowd[Math.floor(rnd() * pal.crowd.length)], pal.crowdAlpha);
      const s = 2 + rnd() * 1.6;
      g.fillRect(rnd() * (W - 4) + 2, ty + th * 0.3 + rnd() * th * 0.64, s, s);
    }
    // walkway splitting the tiers: dark band + a pale rail line
    g.fillStyle(pal.walkway, 0.85).fillRect(0, ty + th - 3, W, 3);
    g.fillStyle(pal.walkwayLine, 0.35).fillRect(0, ty + th - 4.5, W, 1.5);
  }

  // --- bunting: swagged ropes with carnival triangles over the crowd ---
  const swagW = 128;
  const hangTop = crowdTop + 1;
  const sag = Math.max(7, H * 0.085);
  const triH = Math.max(8, H * 0.085);
  for (let sx = 0, sw = 0; sx < W; sx += swagW, sw++) {
    const curveY = (t: number) => hangTop + 4 * (1 - t) * t * sag;
    g.lineStyle(2, 0xffe97a, 0.9);
    g.beginPath();
    for (let s = 0; s <= 8; s++) {
      const t = s / 8;
      const px = sx + t * swagW;
      const py = curveY(t);
      if (s === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.strokePath();
    for (let k = 0; k < 5; k++) {
      const t = 0.12 + k * 0.19;
      const px = sx + t * swagW;
      const py = curveY(t);
      g.fillStyle(BUNTING[(sw + k) % BUNTING.length], 1);
      g.fillTriangle(px - 7, py, px + 7, py, px, py + triH);
    }
  }

  // --- base band: deep green with a gold top line ---
  g.fillStyle(pal.pinstripe, 0.85).fillRect(0, crowdBot, W, 2);
  g.fillStyle(pal.base, 1).fillRect(0, crowdBot + 2, W, baseH - 2);
  g.fillStyle(0x000000, 0.18).fillRect(0, H - 4, W, 4);
}

/**
 * Paint a distant tree/hill line into `g` over a W×H canvas (transparent
 * above the ridges): a soft back ridge and a darker front ridge with
 * tree clusters along its crest.
 */
export function paintHills(
  g: Phaser.GameObjects.Graphics,
  W: number,
  H: number,
  seed = 13,
  pal: HillsPalette = HILLS_DAY,
): void {
  const rnd = mulberry32(seed);
  const ridge = (baseY: number, amp: number, color: number, alpha: number) => {
    const p1 = rnd() * 6.28;
    const p2 = rnd() * 6.28;
    const f1 = ((2.2 + rnd() * 1.4) / W) * 6.283;
    const f2 = ((5 + rnd() * 3) / W) * 6.283;
    const yAt = (x: number) =>
      baseY + Math.sin(x * f1 + p1) * amp + Math.sin(x * f2 + p2) * amp * 0.45;
    const pts: Array<{ x: number; y: number }> = [{ x: 0, y: H }];
    for (let x = 0; x <= W; x += 16) pts.push({ x, y: yAt(x) });
    pts.push({ x: W, y: H });
    g.fillStyle(color, alpha);
    g.fillPoints(pts, true);
    return yAt;
  };

  ridge(H * 0.34, H * 0.13, pal.back, pal.backAlpha);
  const frontY = ridge(H * 0.54, H * 0.15, pal.front, 1);

  // tree clusters along the front ridge's crest
  for (let x = 24 + rnd() * 40; x < W - 20; x += 70 + rnd() * 95) {
    const y = frontY(x);
    const s = 0.8 + rnd() * 0.7;
    g.fillStyle(pal.treeDark, 1).fillRect(x - 1.5, y - 4 * s, 3, 8 * s);
    g.fillStyle(pal.treeLight, 1);
    g.fillCircle(x, y - 10 * s, 8 * s);
    g.fillCircle(x - 6 * s, y - 6 * s, 6 * s);
    g.fillCircle(x + 6 * s, y - 6 * s, 6.5 * s);
  }
}
