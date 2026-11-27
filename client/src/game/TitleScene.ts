/**
 * TitleScene — the opening screen's living backdrop (Step 9; re-lit to
 * the Arcade Carnival daytime identity in Step 10).
 *
 * A bright daytime racecourse in the game's own art style: azure sky with
 * a low sun and drifting clouds, a structured grandstand (red/white roof,
 * bunting, tiered crowd) with a tree line behind it, white rail and warm
 * dirt, and all 8 approved runners
 * galloping across the track in an endless loop at different depths and
 * speeds, dust at their hooves. It runs in its OWN Phaser game (parented
 * to the title overlay) so the main RaceScene and its clock are
 * completely untouched until the player presses PLAY.
 *
 * main.ts reaches the live scene through `titleSceneRef` (set in create())
 * to call burst() during the gates-opening transition.
 */
import Phaser from 'phaser';
import { RUNNERS } from '../config';
import { paintGrandstand, paintHills } from './standArt';

const VIEW_W = 1280;
/** Lane i (0 = farthest) — y of the horse's centre line on the dirt. */
const LANE_Y = (i: number) => 452 + i * 30;

export class TitleScene extends Phaser.Scene {
  private horses: Phaser.GameObjects.Sprite[] = [];
  private shadows: Phaser.GameObjects.Image[] = [];
  private dust: Phaser.GameObjects.Particles.ParticleEmitter[] = [];
  private dustClock: number[] = [];
  private speeds: number[] = [];
  private bobPhase: number[] = [];
  private dirt!: Phaser.GameObjects.TileSprite;
  private rail!: Phaser.GameObjects.TileSprite;
  private stand!: Phaser.GameObjects.TileSprite;
  private clouds: Phaser.GameObjects.Image[] = [];
  private burstFactor = 1;

  constructor() {
    super('title');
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
    // Crisp pixel art (Step 12D): same NEAREST treatment as the race
    // scene — the title field's horses stay hard-edged, never smeared.
    for (const r of RUNNERS) {
      this.textures.get(`runner-${r.num}`).setFilter(Phaser.Textures.FilterMode.NEAREST);
    }
    this.makeTextures();
    const cx = VIEW_W / 2;

    // --- daytime layers (camera-fixed; the ground drifts so hooves track) ---
    this.add.tileSprite(cx, 170, VIEW_W, 340, 'dusksky').setScrollFactor(0).setDepth(0);
    // distant tree/hill line behind the stand (crests peek over the roof)
    this.add.tileSprite(cx, 262, VIEW_W, 76, 'duskhills').setScrollFactor(0).setDepth(1);
    this.stand = this.add.tileSprite(cx, 322, VIEW_W, 150, 'duskstand').setScrollFactor(0).setDepth(2);
    this.add.tileSprite(cx, 402, VIEW_W, 24, 'duskgrass').setScrollFactor(0).setDepth(3);
    this.dirt = this.add
      .tileSprite(cx, 558, VIEW_W, 330, 'duskdirt')
      .setScrollFactor(0)
      .setDepth(4);
    this.rail = this.add.tileSprite(cx, 428, VIEW_W, 54, 'duskrail').setScrollFactor(0).setDepth(5);

    // lane guides on the dirt (faint)
    const g = this.add.graphics().setDepth(6);
    g.lineStyle(2, 0xffffff, 0.18);
    for (let i = 0; i <= 8; i++) {
      const y = 430 + i * 33;
      g.lineBetween(0, y, VIEW_W, y);
    }

    // --- sun + drifting clouds over the grandstand ---
    this.add
      .image(1064, 92, 'glowtex')
      .setDepth(1)
      .setTint(0xffd94d)
      .setAlpha(0.5)
      .setScale(2.6);
    this.add.circle(1064, 92, 34, 0xffe97a, 1).setDepth(1);
    for (const [x, y, s, a] of [
      [210, 74, 1.5, 0.95],
      [520, 128, 1.05, 0.8],
      [830, 58, 1.8, 0.95],
      [1180, 168, 0.9, 0.7],
      [350, 196, 0.7, 0.6],
      [1010, 128, 1.25, 0.85],
    ] as const) {
      const cloud = this.add.image(x, y, 'cloudtex').setDepth(1).setAlpha(a).setScale(s);
      this.clouds.push(cloud);
    }

    // --- the 8 runners, looping ---
    for (let i = 0; i < 8; i++) {
      this.anims.create({
        key: `title-gallop-${i}`,
        frames: this.anims.generateFrameNumbers(`runner-${i + 1}`, { start: 0, end: 10 }),
        frameRate: 17,
        repeat: -1,
      });
      const depthT = i / 7; // 0 far → 1 near
      const scale = 0.58 + depthT * 0.46;
      const shadow = this.add
        .image(0, LANE_Y(i) + 42 * scale, 'shadowtex')
        .setDepth(8 + i)
        .setAlpha(0.4)
        .setScale(scale);
      const spr = this.add
        .sprite(-240 + i * 205 + Phaser.Math.Between(-40, 40), LANE_Y(i), `runner-${i + 1}`, 0)
        .setDepth(20 + i)
        .setScale(scale);
      spr.play(`title-gallop-${i}`);
      const emitter = this.add.particles(0, 0, 'softdot', {
        speed: { min: 8, max: 40 },
        angle: { min: 150, max: 205 },
        lifespan: { min: 240, max: 520 },
        quantity: 0,
        scale: { start: 0.5, end: 0.05 },
        alpha: { start: 0.3, end: 0 },
        emitting: false,
      });
      emitter.setDepth(15 + i);
      this.horses.push(spr);
      this.shadows.push(shadow);
      this.dust.push(emitter);
      this.dustClock.push(Phaser.Math.Between(0, 90));
      this.speeds.push(125 + depthT * 165 + Phaser.Math.Between(-22, 26));
      this.bobPhase.push(i * 1.37);
    }

    titleSceneRef.current = this;
  }

  /** PLAY pressed: the field bursts forward as the gates open. */
  burst(): void {
    this.cameras.main.shake(140, 0.0028);
    this.tweens.addCounter({
      from: 1,
      to: 2.3,
      duration: 160,
      ease: 'Quad.easeOut',
      yoyo: true,
      hold: 60,
      onUpdate: (tw) => {
        this.burstFactor = tw.getValue() ?? 1;
      },
      onComplete: () => {
        this.burstFactor = 1;
      },
    });
  }

  update(time: number, deltaMs: number): void {
    const dt = Math.min(deltaMs, 100) / 1000;
    const t = time / 1000;
    // Ground drift ≈ mid-pack speed so the run reads as ground being eaten.
    const drift = 205 * this.burstFactor;
    this.dirt.tilePositionX += drift * dt;
    this.rail.tilePositionX += drift * dt;
    this.stand.tilePositionX += drift * 0.05 * dt;
    for (const cloud of this.clouds) {
      cloud.x -= 7 * dt;
      if (cloud.x < -140) cloud.x = VIEW_W + 140;
    }
    for (let i = 0; i < 8; i++) {
      const spr = this.horses[i];
      const speed = this.speeds[i] * this.burstFactor;
      spr.x += speed * dt;
      if (spr.x > VIEW_W + 190) {
        spr.x = -190;
        this.speeds[i] = Phaser.Math.Clamp(this.speeds[i] + Phaser.Math.Between(-14, 14), 95, 330);
      }
      spr.y = LANE_Y(i) + Math.sin(t * 9.5 + this.bobPhase[i]) * Math.min(2.4, speed * 0.008);
      spr.anims.timeScale = Phaser.Math.Clamp(speed / 205, 0.55, 1.6);
      this.shadows[i].setPosition(spr.x, LANE_Y(i) + 42 * spr.scaleY);
      this.dustClock[i] -= deltaMs;
      if (this.dustClock[i] <= 0) {
        this.dust[i].explode(2, spr.x - 36 * spr.scaleY, LANE_Y(i) + 44 * spr.scaleY);
        this.dustClock[i] = Phaser.Math.Clamp(170 - speed * 0.42, 55, 170);
      }
    }
  }

  // ---------------------------------------------------------- textures
  /** Vertical multi-stop gradient drawn as 4px bands. */
  private gradient(
    g: Phaser.GameObjects.Graphics,
    w: number,
    h: number,
    stops: Array<[number, number]>,
  ): void {
    const cols = stops.map(([p, c]) => ({ p, col: Phaser.Display.Color.IntegerToColor(c) }));
    for (let y = 0; y < h; y += 4) {
      const f = y / h;
      let a = cols[0];
      let b = cols[cols.length - 1];
      for (let s = 0; s < cols.length - 1; s++) {
        if (f >= cols[s].p && f <= cols[s + 1].p) {
          a = cols[s];
          b = cols[s + 1];
          break;
        }
      }
      const span = Math.max(0.0001, b.p - a.p);
      const c = Phaser.Display.Color.Interpolate.ColorWithColor(
        a.col,
        b.col,
        100,
        Phaser.Math.Clamp(((f - a.p) / span) * 100, 0, 100),
      );
      g.fillStyle(Phaser.Display.Color.GetColor(c.r, c.g, c.b), 1);
      g.fillRect(0, y, w, 4);
    }
  }

  private makeTextures(): void {
    const g = this.add.graphics();
    // azure daytime sky (the mockup's #1f8fe8 → #4db2f7 → #a5dcff)
    this.gradient(g, 1024, 340, [
      [0, 0x1f8fe8],
      [0.45, 0x4db2f7],
      [1, 0xa5dcff],
    ]);
    g.generateTexture('dusksky', 1024, 340);
    g.clear();
    // grandstand: roof, fascia + bunting, three tiered crowd rows, base
    // (shared painter — see standArt.ts; replaces the confetti-noise band)
    paintGrandstand(g, 1024, 150, 21);
    g.generateTexture('duskstand', 1024, 150);
    g.clear();
    // distant tree/hill line behind the stand
    paintHills(g, 1024, 76, 29);
    g.generateTexture('duskhills', 1024, 76);
    g.clear();
    // emerald infield grass with mowing stripes
    g.fillStyle(0x1cb457, 1).fillRect(0, 0, 256, 24);
    g.fillStyle(0xffffff, 0.08).fillRect(0, 0, 64, 24).fillRect(128, 0, 64, 24);
    for (let i = 0; i < 420; i++) {
      g.fillStyle(i % 2 ? 0x22c55e : 0x12a24a, 0.7);
      g.fillRect(Phaser.Math.Between(0, 254), Phaser.Math.Between(0, 22), 2, 2);
    }
    g.generateTexture('duskgrass', 256, 24);
    g.clear();
    // warm dirt — the same rich brown as the race track
    g.fillStyle(0xc97436, 1).fillRect(0, 0, 256, 256);
    for (let i = 0; i < 1500; i++) {
      g.fillStyle(i % 3 ? 0xa85a24 : 0xd98a48, 0.55);
      g.fillRect(Phaser.Math.Between(0, 254), Phaser.Math.Between(0, 254), 3, 2);
    }
    g.generateTexture('duskdirt', 256, 256);
    g.clear();
    // rail — bright white
    g.fillStyle(0xffffff, 1).fillRect(0, 8, 160, 5);
    g.fillStyle(0xffffff, 1).fillRect(0, 30, 160, 5);
    g.fillStyle(0xe8e2d0, 1).fillRect(6, 0, 7, 54);
    g.generateTexture('duskrail', 160, 54);
    g.clear();
    // soft radial glow (the sun's halo)
    g.fillStyle(0xffffff, 0.1).fillCircle(64, 64, 64);
    g.fillStyle(0xffffff, 0.14).fillCircle(64, 64, 46);
    g.fillStyle(0xffffff, 0.2).fillCircle(64, 64, 30);
    g.fillStyle(0xffffff, 0.3).fillCircle(64, 64, 17);
    g.generateTexture('glowtex', 128, 128);
    g.clear();
    // cloud
    g.fillStyle(0xffffff, 0.95);
    g.fillEllipse(50, 22, 92, 30);
    g.fillEllipse(30, 26, 56, 22);
    g.fillEllipse(74, 26, 60, 24);
    g.generateTexture('cloudtex', 110, 44);
    g.clear();
    // dust + shadow (same recipe as the race scene)
    g.fillStyle(0xd9b98a, 0.16).fillCircle(16, 16, 16);
    g.fillStyle(0xd9b98a, 0.22).fillCircle(16, 16, 11);
    g.fillStyle(0xe3c491, 0.3).fillCircle(16, 16, 6);
    g.generateTexture('softdot', 32, 32);
    g.clear();
    g.fillStyle(0x000000, 0.5).fillEllipse(64, 10, 124, 18);
    g.generateTexture('shadowtex', 128, 20);
    g.clear();
    g.destroy();
  }
}

/** Live-scene handle for main.ts (set by TitleScene.create()). */
export const titleSceneRef: { current: TitleScene | null } = { current: null };
