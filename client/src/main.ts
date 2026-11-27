import { Buffer } from 'buffer';
(globalThis as unknown as { Buffer: typeof Buffer }).Buffer ??= Buffer;

import Phaser from 'phaser';
import './styles.css';
import { fmtSol, LAMPORTS_PER_SOL, pariOdds, PROGRAM_ID, RUNNERS } from './config';
import { DemoAdapter, DemoWorld } from './chain/demoAdapter';
import { DevnetAdapter } from './chain/devnetAdapter';
import type { AdapterMode, ChainAdapter, FormGuideData, MyBetRecord, PendingClaim, RaceView } from './chain/types';
import { raceBridge } from './game/bridge';
import { RaceScene } from './game/RaceScene';
import { TitleScene, titleSceneRef } from './game/TitleScene';
import { startBotDriver } from './game/botDriver';
import { sound } from './game/sound';
import { simulateRace, TRACK_LENGTH_M, type RaceSim } from './game/raceSim';

// ---------------------------------------------------------------- DOM helpers
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const els = {
  modeTag: $('mode-tag'),
  raceLabel: $('race-label'),
  homeBtn: $<HTMLButtonElement>('home-btn'),
  deck: $('deck'),
  sessionBtn: $<HTMLButtonElement>('session-btn'),
  soundBtn: $<HTMLButtonElement>('sound-btn'),
  modeBtn: $<HTMLButtonElement>('mode-btn'),
  walletBtn: $<HTMLButtonElement>('wallet-btn'),
  collectBtn: $<HTMLButtonElement>('collect-btn'),
  betBanner: $('bet-banner'),
  potCard: document.querySelector('.pot-card') as HTMLElement,
  stateLabel: $('state-label'),
  countdownBar: $('countdown-bar'),
  countdownText: $('countdown-text'),
  banner: $('result-banner'),
  potValue: $('pot-value'),
  potSub: $('pot-sub'),
  jackpotCard: $('jackpot-card'),
  jackpotValue: $('jackpot-value'),
  globalRibbon: $('global-ribbon'),
  fgSource: $('fg-source'),
  fgRows: $('fg-rows'),
  fgHistory: $('fg-history'),
  formbook: $('formbook'),
  formbookBtn: $<HTMLButtonElement>('formbook-btn'),
  formbookClose: $<HTMLButtonElement>('formbook-close'),
  historybook: $('historybook'),
  historyBtn: $<HTMLButtonElement>('history-btn'),
  historyClose: $<HTMLButtonElement>('history-close'),
  histSummary: $('hist-summary'),
  histTrophies: $('hist-trophies'),
  histRows: $('hist-rows'),
  fbNote: $('fb-note'),
  runners: $('runners'),
  slipBody: $('slip-body'),
  chips: $('chips'),
  amount: $<HTMLInputElement>('amount'),
  placeBtn: $<HTMLButtonElement>('place-btn'),
  slipNote: $('slip-note'),
  balance: $('balance'),
  sessionState: $('session-state'),
  myBets: $('my-bets'),
  feed: $('feed'),
  titleScreen: $('title-screen'),
  playBtn: $<HTMLButtonElement>('play-btn'),
  howtoBtn: $<HTMLButtonElement>('howto-btn'),
  howtoOverlay: $('howto-overlay'),
  howtoClose: $<HTMLButtonElement>('howto-close'),
  titleSoundBtn: $<HTMLButtonElement>('title-sound-btn'),
  gateTransition: $('gate-transition'),
};

// ------------------------------------------------------------ race feed ticker
// Step 11: the feed is a one-line ticker ribbon under the deck, not a tall
// list box. New events show immediately; a timer then rotates through the
// recent lines. The full log (42 lines) is kept in memory, as before.
const feedLog: Array<{ msg: string; flow: boolean }> = [];
let tickerIdx = 0;
let tickerTimer: ReturnType<typeof setInterval> | null = null;

function showTickerLine(): void {
  const item = feedLog[tickerIdx];
  if (!item) return;
  els.feed.textContent = item.msg;
  els.feed.className = item.flow ? 'demo-flow' : '';
  els.feed.classList.remove('tick-in');
  void els.feed.offsetWidth; // restart the slide-in animation
  els.feed.classList.add('tick-in');
}

function feed(msg: string): void {
  feedLog.unshift({ msg, flow: msg.startsWith('DEMO FLOW') });
  if (feedLog.length > 42) feedLog.pop();
  tickerIdx = 0;
  showTickerLine();
  if (!tickerTimer) {
    tickerTimer = setInterval(() => {
      if (feedLog.length > 1) {
        tickerIdx = (tickerIdx + 1) % Math.min(feedLog.length, 12);
        showTickerLine();
      }
    }, 4000);
  }
}

// ---------------------------------------------------------------- app state
let adapter: ChainAdapter = new DemoAdapter({ globalLoop: true, manualClaims: true });
let raceId = Number(localStorage.getItem('dh-race-id') ?? '1') || 1;
let view: RaceView | null = null;
let selectedHorse: number | null = null;
let playedRaceId = -1;
let windowSecs = 60;
let pollTimer: ReturnType<typeof setInterval> | null = null;
let autoNextTimer: ReturnType<typeof setTimeout> | null = null;
let walletConnected = false;
/** Race the result banner currently belongs to (0 = none). */
let bannerRaceId = 0;
/** Race the scene has been warmed up for. */
let warmupRaceId = -1;
/** Last jackpot value rendered — a rise triggers the bump animation. */
let lastJackpotLamports = 0;
/** Settled race the form guide was last refreshed for. */
let formFetchedForRaceId = -1;

// ------------------------------------------------- Step 20: the player layer
/** Unclaimed winnings currently waiting at the COLLECT counter. */
let pendingClaims: PendingClaim[] = [];
/** Devnet collect scans are RPC work — throttle the passive refresh. */
let lastCollectScanAt = 0;
/** Last pot rendered — a rise triggers the pot card's bump. */
let lastPotLamports = 0;
let betBannerTimer: ReturnType<typeof setTimeout> | null = null;
let historyOpen = false;

/** MY HISTORY ledger — this client's own bets, persisted locally. */
interface MyHistoryEntry extends MyBetRecord {
  mode: AdapterMode;
  placedAt: number;
}
const MY_HISTORY_KEY = 'dh-my-history-v1';
let myHistory: MyHistoryEntry[] = [];
try {
  const raw = localStorage.getItem(MY_HISTORY_KEY);
  if (raw) {
    const parsed = JSON.parse(raw) as MyHistoryEntry[];
    if (Array.isArray(parsed)) myHistory = parsed;
  }
} catch {
  myHistory = [];
}
function saveMyHistory(): void {
  try {
    localStorage.setItem(MY_HISTORY_KEY, JSON.stringify(myHistory.slice(-160)));
  } catch {
    /* storage unavailable — the in-memory shelf still stands */
  }
}
function upsertMyHistory(rec: MyBetRecord & { mode: AdapterMode }): void {
  const i = myHistory.findIndex((e) => e.mode === rec.mode && e.raceId === rec.raceId);
  if (i >= 0) {
    const prev = myHistory[i];
    myHistory[i] = {
      ...prev,
      ...rec,
      // a trophy-only pending scan reports payout 0 — never let it
      // erase a payout figure an earlier reconcile already knew
      payoutLamports: rec.payoutLamports > 0 ? rec.payoutLamports : prev.payoutLamports,
      placedAt: prev.placedAt,
    };
  } else {
    myHistory.push({ ...rec, placedAt: Date.now() });
  }
  saveMyHistory();
}

/** Fold a presented race view into the ledger (my bets + outcomes). */
function reconcileHistoryFromView(v: RaceView): void {
  for (const b of v.bets.filter((x) => x.mine)) {
    const rec: MyBetRecord = {
      raceId: v.raceId,
      horse: b.horse,
      stakeLamports: b.amountLamports,
      status: 'open',
      payoutLamports: 0,
      deadHeat: false,
      payoutClaimed: !!b.claimed,
      trophyClaimed: !!b.trophyClaimed,
    };
    if (v.state === 'Settled' && v.winningHorse !== null) {
      const winnerPool = v.perHorseLamports[v.winningHorse];
      if (winnerPool <= 0) {
        rec.status = 'rolled';
      } else if (b.horse === v.winningHorse) {
        rec.status = 'won';
        rec.payoutLamports = Math.floor(
          (b.amountLamports * (v.totalPotLamports + v.jackpotAddedLamports)) / winnerPool,
        );
        rec.deadHeat = v.deadHeat;
      } else {
        rec.status = 'lost';
      }
    }
    upsertMyHistory({ ...rec, mode: adapter.mode });
  }
  if (historyOpen) renderHistory();
}

/** The COLLECT counter: label + visibility from the pending list. */
function renderCollect(): void {
  const total = pendingClaims.reduce((s, p) => s + p.payoutLamports, 0);
  const trophies = pendingClaims.filter((p) => p.trophy && !p.trophyClaimed).length;
  if (!pendingClaims.length) {
    els.collectBtn.classList.add('hidden');
    return;
  }
  els.collectBtn.classList.remove('hidden');
  els.collectBtn.textContent =
    total > 0 ? `COLLECT · ${fmtSol(total)} SOL${trophies ? ' ★' : ''}` : 'COLLECT TROPHY ★';
}

/**
 * Refresh the COLLECT counter from the adapter. Demo reads are
 * in-memory (always fresh); devnet scans are RPC work, throttled
 * unless forced (wallet connect, mode switch, a watched settle, a
 * collect). Wins discovered here join the history shelf — including
 * wins from earlier sessions, which is what makes the counter (and
 * the shelf) survive reloads.
 */
async function refreshCollect(force = false): Promise<void> {
  if (!adapter.fetchPendingClaims) {
    pendingClaims = [];
    renderCollect();
    return;
  }
  if (adapter.mode === 'devnet' && !walletConnected) {
    pendingClaims = [];
    renderCollect();
    return;
  }
  const now = Date.now();
  if (adapter.mode === 'devnet' && !force && now - lastCollectScanAt < 15_000) return;
  lastCollectScanAt = now;
  try {
    pendingClaims = await adapter.fetchPendingClaims();
  } catch {
    return; // keep the last good counter rather than blanking it
  }
  renderCollect();
  for (const p of pendingClaims) {
    upsertMyHistory({
      raceId: p.raceId,
      horse: p.horse,
      stakeLamports: p.stakeLamports,
      status: 'won',
      payoutLamports: p.payoutLamports,
      deadHeat: p.deadHeat,
      payoutClaimed: p.payoutLamports === 0,
      trophyClaimed: p.trophyClaimed,
      mode: adapter.mode,
    });
  }
  if (adapter.mode === 'devnet' && adapter.fetchMyBets) {
    try {
      for (const r of await adapter.fetchMyBets()) {
        upsertMyHistory({ ...r, mode: 'devnet' });
      }
    } catch {
      /* the shelf keeps its last good render */
    }
  }
  if (adapter.mode === 'demo') {
    // A demo win with nothing left pending has been collected.
    let changed = false;
    for (const e of myHistory) {
      if (
        e.mode === 'demo' &&
        e.status === 'won' &&
        !e.payoutClaimed &&
        !pendingClaims.some((p) => p.raceId === e.raceId)
      ) {
        e.payoutClaimed = true;
        e.trophyClaimed = true;
        changed = true;
      }
    }
    if (changed) saveMyHistory();
  }
  if (historyOpen) renderHistory();
}

/** The anticipation beat: a placed bet announces itself over the stage. */
function showBetBanner(horse: number, amountLamports: number): void {
  const r = RUNNERS[horse];
  els.betBanner.innerHTML =
    `BET PLACED — <b>#${r.num} ${r.name}</b> · ${fmtSol(amountLamports)} SOL`;
  els.betBanner.classList.remove('hidden');
  els.betBanner.classList.remove('pop');
  void els.betBanner.offsetWidth; // restart the pop animation
  els.betBanner.classList.add('pop');
  if (betBannerTimer) clearTimeout(betBannerTimer);
  betBannerTimer = setTimeout(() => els.betBanner.classList.add('hidden'), 4500);
}

/** ?bots=1 — the tote is filled by the 9 labelled bots (shared world,
 * built-in DEMO FLOW off) instead of the built-in flow bettors. */
const urlParams = new URLSearchParams(location.search);
const botsMode = urlParams.has('bots');
/** Step 15 QA hook (?variant=day|golden|night|monsoon): force the
 * track variant for screenshots; live play derives it from the race
 * id so every viewer of a race sees the same track. */
const forcedVariant = urlParams.get('variant');
let demoWorld: DemoWorld | null = null;

function clearAutoNext(): void {
  if (autoNextTimer) {
    clearTimeout(autoNextTimer);
    autoNextTimer = null;
  }
}

// ---------------------------------------------------------------- Phaser boot
// Phaser boots asynchronously: config scenes only enter game.scene.keys when
// the SceneManager's boot queue runs on the game READY event — long after
// this module's top-level code. Reading game.scene.keys['race'] here used to
// return undefined and crash the whole module on `.events` before boot ran.
// Instead the scene announces itself through the bridge when create() runs.
let scene: RaceScene | null = null;
let sceneReady = false;
/** Step 17: while HOME is up, the race scene is STOPPED outright.
 * Scene calls made while parked are dropped, never queued — the
 * restarted scene re-presents from the live view on return, and a
 * queued call would fire stale orders at a fresh stage. */
let sceneParked = false;
const pendingSceneCalls: Array<() => void> = [];
raceBridge.onSceneReady = (s) => {
  scene = s as RaceScene;
  sceneReady = true;
  for (const fn of pendingSceneCalls.splice(0)) fn();
};
function withScene(fn: (s: RaceScene) => void): void {
  if (sceneParked) return;
  if (sceneReady && scene) fn(scene);
  else pendingSceneCalls.push(() => { if (scene) fn(scene); });
}

const raceGame = new Phaser.Game({
  type: Phaser.AUTO,
  parent: 'game-holder',
  width: 1280,
  height: 720,
  backgroundColor: '#4db2f7',
  // Step 12D full-bleed: EXPAND, not FIT. The logical height stays 720
  // (every Step 11 scene coordinate is untouched) while the logical
  // width grows past 1280 to fill the full-width stage — no letterbox,
  // no navy margins. RaceScene re-fits its camera-fixed layers on the
  // scale manager's resize event.
  scale: { mode: Phaser.Scale.EXPAND, autoCenter: Phaser.Scale.NO_CENTER },
  // Pixel-art horses must stay crisp (the user's headline condition):
  // round draw positions to whole pixels; the runner spritesheets also
  // get NEAREST filtering in the scenes (see RaceScene.create).
  roundPixels: true,
  // Drive the loop with setTimeout, not rAF: under headless virtual time
  // (our screenshot/CI harness) rAF is starved and the race clock freezes
  // while every DOM timer races ahead. A timer loop tracks the same clock
  // as the rest of the app in both worlds.
  fps: { target: 60, forceSetTimeOut: true },
  scene: [RaceScene],
});

raceBridge.onOff = () => {
  els.stateLabel.textContent = "THEY'RE OFF!";
  sound.bell();
};

raceBridge.onHoofbeat = (speedMps: number) => {
  sound.hoofbeat(Math.max(0, Math.min(1, speedMps / 18)));
};

raceBridge.onFinish = (sim: RaceSim) => {
  void (async () => {
    const finishedView = view;
    await adapter.completeRace(raceId);
    // The settled view carries jackpotAdded — prefer it for the banner's
    // payout math; fall back to the locked view if the refresh fails.
    await refresh().catch(() => undefined);
    showResult(sim, view ?? finishedView);
  })();
};

raceBridge.onDeadHeat = (sim: RaceSim) => {
  els.stateLabel.textContent = 'DEAD HEAT!';
  sound.sting();
  feed(
    `DEAD HEAT! #${sim.primaryWinner + 1} ${RUNNERS[sim.primaryWinner].name} and ` +
      `#${sim.tiedRival + 1} ${RUNNERS[sim.tiedRival].name} hit the line together — they run on into a duel to settle it!`,
  );
};

raceBridge.onSprint = (sim: RaceSim) => {
  els.stateLabel.textContent = 'THE DUEL';
  feed(
    `The duel — #${sim.primaryWinner + 1} ${RUNNERS[sim.primaryWinner].name} and #${sim.tiedRival + 1} ${RUNNERS[sim.tiedRival].name} run on, winner takes all. The rest are beaten.`,
  );
};

// Step 15: live commentary from the scene (real running order only).
raceBridge.onCommentary = (msg: string) => {
  feed(msg);
};

// ---------------------------------------------------------------- rendering
function lengthsBehind(sim: RaceSim, place: number): string {
  const winnerSpeed = TRACK_LENGTH_M / sim.finishTimes[sim.winner];
  const lengths = (sim.marginsSec[place] * winnerSpeed) / 2.4;
  if (place === 0) return '—';
  return lengths < 0.15 ? 'a nose' : `${lengths.toFixed(1)} lengths`;
}

function renderRace(v: RaceView | null): void {
  // Global loop: the live race's id is the truth (the demo world's,
  // or the keeper's on devnet — Step 14). When the world has moved
  // on to a new race, adopt its id (and drop the old pick/banner).
  if (v && v.raceId !== raceId) {
    raceId = v.raceId;
    localStorage.setItem('dh-race-id', String(raceId));
    selectedHorse = null;
    if (bannerRaceId !== 0 && bannerRaceId !== v.raceId && v.state === 'Betting') {
      els.banner.classList.add('hidden');
      bannerRaceId = 0;
    }
  }
  view = v;
  els.raceLabel.textContent = `Race #${raceId}`;
  // Step 13 declutter: the betting deck folds away while a race runs
  // (Locked) and while its result is up (Settled) — the stage takes
  // the freed height and the race is the whole show. It unfolds on
  // its own when the next Betting window opens.
  els.deck.classList.toggle('collapsed', !!v && v.state !== 'Betting');

  // Golden Jackpot counter — rides every view; a rise gets a bump.
  const jackpot = v ? v.jackpotLamports : lastJackpotLamports;
  els.jackpotValue.textContent = `${fmtSol(jackpot)} SOL`;
  if (jackpot > lastJackpotLamports && lastJackpotLamports >= 0) {
    els.jackpotCard.classList.remove('bump');
    void els.jackpotCard.offsetWidth;
    els.jackpotCard.classList.add('bump');
  }
  lastJackpotLamports = jackpot;

  // Global ribbon (demo): one shared race, live for everyone.
  if (adapter.mode === 'demo') {
    els.globalRibbon.classList.remove('hidden');
    els.globalRibbon.textContent = v
      ? `● GLOBAL RACE #${v.raceId} · LIVE — ONE SHARED POT · EVERY BETTOR IN THE SAME RACE`
      : '● GLOBAL RACE · LIVE — ONE SHARED POT · EVERY BETTOR IN THE SAME RACE';
  } else {
    els.globalRibbon.classList.add('hidden');
  }

  if (!v) {
    els.potValue.textContent = '0 SOL';
    lastPotLamports = 0;
    els.runners.innerHTML = '';
    withScene((s) => s.setYourHorse(null));
    els.stateLabel.textContent = adapter.mode === 'devnet' ? 'NO RACE FOUND' : 'AT THE GATE';
    if (adapter.mode === 'devnet') {
      els.slipNote.innerHTML =
        `No live race found on devnet right now — the keeper may be between races; ` +
        `the live race appears here on its own as soon as it opens. ` +
        `<button id="open-race-link" class="btn ghost" style="margin-top:6px">Open race #${raceId} (operator)</button>`;
      // The jackpot counter still reads the PDA when there is no race.
      void adapter.fetchJackpotLamports?.().then((j) => {
        els.jackpotValue.textContent = `${fmtSol(j)} SOL`;
        lastJackpotLamports = j;
      });
    }
    return;
  }
  els.potValue.textContent = `${fmtSol(v.totalPotLamports)} SOL`;
  // Step 20: the pot visibly GROWS as bets land — a bump on every rise.
  if (v.totalPotLamports > lastPotLamports) {
    els.potCard.classList.remove('bump');
    void els.potCard.offsetWidth;
    els.potCard.classList.add('bump');
  }
  lastPotLamports = v.totalPotLamports;
  els.potSub.textContent =
    v.state === 'Betting'
      ? `8 runners · seed committed ${v.seedCommitHex ? v.seedCommitHex.slice(0, 10) + '…' : ''}`
      : v.state === 'Locked'
        ? v.deadHeat
          ? 'Betting closed · DEAD HEAT at the line · the duel settles it'
          : 'Betting closed · seed revealed · race running'
        : v.jackpotAddedLamports > 0
          ? `Official result · incl. GOLDEN JACKPOT ${fmtSol(v.jackpotAddedLamports)} SOL`
          : 'Official result · settled';

  // tote deck — 8 glossy silk-colour runner buttons (Step 10 arcade layout)
  els.runners.innerHTML = '';
  RUNNERS.forEach((r, h) => {
    const pool = v.perHorseLamports[h];
    const odds = pariOdds(v.totalPotLamports, pool);
    const share = v.totalPotLamports > 0 ? (pool / v.totalPotLamports) * 100 : 0;
    const myBet = v.bets.find((b) => b.mine);
    const hasBet = !!myBet && myBet.horse === h;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className =
      'rbtn' +
      (selectedHorse === h ? ' selected' : '') +
      (v.winningHorse === h && v.state !== 'Betting' ? ' winner' : '');
    btn.style.setProperty('--g1', r.btn[0]);
    btn.style.setProperty('--g2', r.btn[1]);
    btn.style.setProperty('--g3', r.btn[2]);
    btn.innerHTML = `
      ${hasBet ? '<span class="tag-flag bet">YOUR BET</span>' : selectedHorse === h ? '<span class="tag-flag">YOUR PICK</span>' : ''}
      <span class="num">${r.num}</span>
      <span class="name">${r.name}</span>
      <span class="odds">${odds === null ? '—' : odds.toFixed(2)}</span>
      <span class="poolbar"><i style="width:${share.toFixed(1)}%"></i></span>
      <span class="poolpct">${odds === null ? 'NO BETS' : `${share.toFixed(0)}% · ${fmtSol(pool)} SOL`}</span>`;
    btn.addEventListener('click', () => {
      selectedHorse = h;
      renderRace(view);
      renderSlip();
    });
    els.runners.appendChild(btn);
  });

  // my bets
  const mine = v.bets.filter((b) => b.mine);
  els.myBets.innerHTML = mine.length
    ? mine
        .map(
          (b) =>
            `<div class="mb-row"><span>Your bet · #${b.horse + 1} ${RUNNERS[b.horse].name}</span><b>${fmtSol(b.amountLamports)} SOL</b></div>`,
        )
        .join('')
    : '';

  // Step 20: YOUR HORSE — the backed horse carries its marker in
  // the scene for the whole race; no bet in this race, no marker.
  const myBetNow = v.bets.find((b) => b.mine);
  withScene((s) => s.setYourHorse(myBetNow ? myBetNow.horse : null));
  // Step 20: the presented race folds into the MY HISTORY ledger,
  // and the COLLECT counter re-checks (demo: free; devnet: throttled).
  reconcileHistoryFromView(v);
  void refreshCollect(false);

  // state label + race trigger
  if (v.state === 'Betting') {
    els.stateLabel.textContent = 'BETTING OPEN';
    // A fresh race (the global loop opened it on its own): put the
    // field back out to warm up for it.
    if (warmupRaceId !== v.raceId) {
      warmupRaceId = v.raceId;
      // Step 15: the race's track variant is set before the field
      // is shown — the whole race is presented under one sky.
      withScene((s) => s.setRaceContext(v.raceId, forcedVariant));
      withScene((s) => s.showWarmup());
    }
  } else if (v.state === 'Locked') {
    if (playedRaceId !== v.raceId && v.seedRevealed && v.seed) {
      playedRaceId = v.raceId;
      els.stateLabel.textContent = 'BETTING CLOSED';
      const seed = v.seed;
      // A late joiner can land straight in Locked — set the variant
      // here too so their race runs under the same sky as everyone's.
      withScene((s) => s.setRaceContext(v.raceId, forcedVariant));
      withScene((s) => s.gatherAndRun(seed));
    } else if (playedRaceId !== v.raceId) {
      els.stateLabel.textContent = 'WAITING FOR THE SEED';
    }
  } else {
    // Settled. If this race was watched here, the SCENE owns the
    // state label until its own finish hands over to the result
    // (showResult latches bannerRaceId) — the adapter can settle
    // ahead of the staging on a slow client (its 45 s backstop vs a
    // ~25 s race + duel), and stamping OFFICIAL RESULT here would
    // talk over DEAD HEAT! / THE DUEL mid-race.
    if (playedRaceId !== v.raceId || bannerRaceId === v.raceId) {
      els.stateLabel.textContent = 'OFFICIAL RESULT';
    }
    // A race that settled without being watched here (the keeper's
    // auto-settle in the global loop): show its official result from
    // the revealed seed — the same deterministic race, replayed.
    if (playedRaceId !== v.raceId && bannerRaceId !== v.raceId && v.seed) {
      showResult(simulateRace(v.seed), v);
    }
    // The form guide gains a race — refresh it once per settled race.
    if (formFetchedForRaceId !== v.raceId) {
      formFetchedForRaceId = v.raceId;
      void refreshFormGuide();
    }
  }
  renderSlip();
}

// ---------------------------------------------------------------- form guide
async function refreshFormGuide(): Promise<void> {
  try {
    const data = adapter.fetchFormGuide ? await adapter.fetchFormGuide() : null;
    renderFormGuide(data);
  } catch {
    /* the guide keeps its last good render */
  }
}

function renderFormGuide(data: FormGuideData | null): void {
  if (!data || data.totalRaces === 0) {
    els.fgSource.textContent =
      'No completed races yet — the guide fills in as races finish. Nothing here is made up.';
    els.fgRows.innerHTML = RUNNERS.map(
      (r, h) => `
      <div class="fg-row">
        <span class="fg-num" style="--g2:${r.btn[1]};--g3:${r.btn[2]}">${r.num}</span>
        <span class="fg-name">${r.name}</span>
        <span class="fg-form"><i class="fg-chip none">—</i></span>
        <span class="fg-stat">0 starts</span><span class="fg-stat">0 wins</span><span class="fg-stat">—</span>
        <span class="fg-note">No races yet</span>
      </div>`,
    ).join('');
    els.fgHistory.innerHTML = '<div class="fg-empty">No completed races yet.</div>';
    return;
  }
  els.fgSource.textContent =
    data.source === 'demo'
      ? `Built from this demo's own ${data.totalRaces} completed races — every number is a real result`
      : `Built from ${data.totalRaces} settled on-chain races — placings recomputed from each race's revealed seed`;
  els.fgRows.innerHTML = data.horses
    .map((f) => {
      const r = RUNNERS[f.horse];
      const chips = f.lastFive.length
        ? f.lastFive
            .map((p) => `<i class="fg-chip${p === 1 ? ' win' : ''}">${p}</i>`)
            .join('')
        : '<i class="fg-chip none">—</i>';
      return `
      <div class="fg-row">
        <span class="fg-num" style="--g2:${r.btn[1]};--g3:${r.btn[2]}">${r.num}</span>
        <span class="fg-name">${r.name}</span>
        <span class="fg-form">${chips}</span>
        <span class="fg-stat">${f.starts} start${f.starts === 1 ? '' : 's'}</span>
        <span class="fg-stat">${f.wins} win${f.wins === 1 ? '' : 's'}</span>
        <span class="fg-stat">${f.starts ? `${f.winPct}%` : '—'}</span>
        <span class="fg-note">${f.note ?? ''}</span>
      </div>`;
    })
    .join('');
  els.fgHistory.innerHTML = data.history
    .slice(0, 12)
    .map((hst) => {
      const w = RUNNERS[hst.winner];
      const marks = [
        hst.deadHeat ? '<span class="fg-mark dh">DEAD HEAT</span>' : '',
        hst.jackpotRolledLamports > 0
          ? `<span class="fg-mark roll">JACKPOT +${fmtSol(hst.jackpotRolledLamports)}</span>`
          : '',
        hst.jackpotAddedLamports > 0
          ? `<span class="fg-mark won">JACKPOT WON +${fmtSol(hst.jackpotAddedLamports)}</span>`
          : '',
      ].join('');
      return `
      <div class="fg-hist">
        <span class="fg-hist-race">#${hst.raceId}</span>
        <span class="fg-hist-win">#${w.num} ${w.name}</span>
        <span class="fg-hist-pot">${fmtSol(hst.totalPotLamports)} SOL pot</span>
        ${marks}
      </div>`;
    })
    .join('');
}

// ------------------------------------------------------------- FORM BOOK
// Step 12C: the form guide + race history live on their own full-screen
// board, opened from the cashier counter. The global loop keeps running
// underneath — closing the book simply returns to the live game as it
// now stands.
els.formbookBtn.addEventListener('click', () => {
  els.formbook.classList.remove('hidden');
  void refreshFormGuide();
});
els.formbookClose.addEventListener('click', () => {
  els.formbook.classList.add('hidden');
});
els.formbook.addEventListener('click', (e) => {
  if (e.target === els.formbook) els.formbook.classList.add('hidden');
});
document.querySelectorAll<HTMLButtonElement>('.fb-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.fb-tab').forEach((t) => t.classList.toggle('active', t === tab));
    const name = tab.dataset.tab ?? 'form';
    document.querySelectorAll('.fb-page').forEach((p) => {
      p.classList.toggle('hidden', p.id !== `fb-page-${name}`);
    });
  });
});

// ------------------------------------------------------------- MY HISTORY
// Step 20: the player's own shelf — their bets, their win/loss tally
// and their trophies — on its own board, like the FORM BOOK. The
// ledger is local (this client's bets), reconciled against live
// views and the COLLECT scans, so it survives reloads.
function renderHistory(): void {
  const entries = [...myHistory].sort((a, b) => b.placedAt - a.placedAt || b.raceId - a.raceId);
  const settled = entries.filter((e) => e.status !== 'open');
  const wins = entries.filter((e) => e.status === 'won');
  const losses = entries.filter((e) => e.status === 'lost' || e.status === 'rolled');
  const net =
    settled.reduce((s, e) => s + (e.status === 'won' ? e.payoutLamports : 0) - e.stakeLamports, 0);
  els.histSummary.innerHTML = `
    <span class="hist-chip">BETS <b>${entries.length}</b></span>
    <span class="hist-chip">WINS <b>${wins.length}</b></span>
    <span class="hist-chip">LOSSES <b>${losses.length}</b></span>
    <span class="hist-chip">NET <b class="${net >= 0 ? 'up' : 'down'}">${net >= 0 ? '+' : '−'}${fmtSol(Math.abs(net))} SOL</b></span>
    <span class="hist-chip">TROPHIES <b>${wins.length}</b></span>`;
  els.histTrophies.innerHTML = wins.length
    ? wins
        .map((e) => {
          const r = RUNNERS[e.horse];
          return `
      <div class="hist-trophy">
        <img src="trophy/trophy.png" alt="Dead Heat trophy" />
        <div class="hist-trophy-txt">
          <b>${e.deadHeat ? '★ DEAD HEAT CHAMPION ★' : 'RACE WINNER'}</b>
          <span>Race #${e.raceId} · #${r.num} ${r.name}</span>
          <span>${e.trophyClaimed ? 'In your wallet ✓' : 'Waiting at the COLLECT counter'}</span>
        </div>
      </div>`;
        })
        .join('')
    : '<div class="fg-empty">No trophies yet — back a winner to start the shelf.</div>';
  els.histRows.innerHTML = entries.length
    ? entries
        .map((e) => {
          const r = RUNNERS[e.horse];
          const status =
            e.status === 'won'
              ? `<span class="hist-status win">WON +${fmtSol(e.payoutLamports)} SOL · ${e.payoutClaimed ? 'COLLECTED ✓' : 'AT COLLECT'}</span>`
              : e.status === 'lost'
                ? '<span class="hist-status lose">LOST</span>'
                : e.status === 'rolled'
                  ? '<span class="hist-status roll">ROLLED INTO THE JACKPOT</span>'
                  : '<span class="hist-status open">IN PLAY</span>';
          return `
      <div class="hist-row">
        <span class="fg-hist-race">#${e.raceId}</span>
        <span class="hist-mode">${e.mode === 'demo' ? 'DEMO' : 'DEVNET'}</span>
        <span class="fg-hist-win">#${r.num} ${r.name}</span>
        <span class="hist-stake">${fmtSol(e.stakeLamports)} SOL</span>
        ${status}
      </div>`;
        })
        .join('')
    : '<div class="fg-empty">No bets yet — your first bet lands here.</div>';
}

els.historyBtn.addEventListener('click', () => {
  historyOpen = true;
  els.historybook.classList.remove('hidden');
  renderHistory();
  void refreshCollect(true);
});
els.historyClose.addEventListener('click', () => {
  historyOpen = false;
  els.historybook.classList.add('hidden');
});
els.historybook.addEventListener('click', (e) => {
  if (e.target === els.historybook) {
    historyOpen = false;
    els.historybook.classList.add('hidden');
  }
});

// ------------------------------------------------------------- COLLECT
els.collectBtn.addEventListener('click', () => {
  void (async () => {
    if (!adapter.claimPending) return;
    els.collectBtn.disabled = true;
    try {
      const res = await adapter.claimPending();
      if (res.claimedLamports > 0 || res.trophies > 0) {
        feed(
          `COLLECTED! ${res.claimedLamports > 0 ? `${fmtSol(res.claimedLamports)} SOL ` : ''}` +
            `${res.trophies > 0 ? `+ ${res.trophies} ${res.trophies === 1 ? 'trophy' : 'trophies'} ` : ''}` +
            `— all in your wallet!`,
        );
        sound.winJingle();
        for (const e of myHistory) {
          if (e.mode === adapter.mode && res.raceIds.includes(e.raceId)) {
            e.payoutClaimed = true;
            e.trophyClaimed = true;
          }
        }
        saveMyHistory();
        if (historyOpen) renderHistory();
      } else {
        feed('Nothing to collect — the counter is empty.');
      }
      await refresh().catch(() => undefined);
    } catch (e) {
      feed(`Collect: ${(e as Error).message}`);
    }
    els.collectBtn.disabled = false;
    void refreshCollect(true);
  })();
});

function renderSlip(): void {
  const v = view;
  const myBet = v?.bets.find((b) => b.mine);
  const amountLamports = Math.round((parseFloat(els.amount.value) || 0) * LAMPORTS_PER_SOL);
  // The PLACE BET button's sub-line (rendered from data-sub) always says
  // what state the button is in — most importantly WHY it is disabled.
  if (myBet) {
    els.slipBody.textContent = `Bet locked in: #${myBet.horse + 1} ${RUNNERS[myBet.horse].name} · ${fmtSol(myBet.amountLamports)} SOL`;
    els.placeBtn.disabled = true;
    els.placeBtn.textContent = 'BET PLACED';
    els.placeBtn.dataset.sub = 'BET LOCKED IN ✓';
    return;
  }
  if (selectedHorse === null) {
    els.slipBody.textContent = 'Pick a runner from the board';
    els.placeBtn.disabled = true;
    els.placeBtn.textContent = 'PLACE BET';
    els.placeBtn.dataset.sub = 'PICK A RUNNER FIRST';
    return;
  }
  const r = RUNNERS[selectedHorse];
  const odds = v ? pariOdds(v.totalPotLamports + amountLamports, v.perHorseLamports[selectedHorse] + amountLamports) : null;
  els.slipBody.textContent =
    `#${r.num} ${r.name}` +
    (odds ? ` · pays ≈ ${fmtSol(Math.round(amountLamports * odds))} SOL if it wins` : ' · first money on this runner');
  const canBet = !!v && v.state === 'Betting' && walletConnected && amountLamports > 0;
  els.placeBtn.disabled = !canBet;
  els.placeBtn.textContent =
    v && v.state !== 'Betting' ? 'BETTING CLOSED' : adapter.hasSession() ? 'PLACE BET · 1-TAP' : 'PLACE BET';
  els.placeBtn.dataset.sub = !v
    ? 'NO RACE OPEN YET'
    : v.state !== 'Betting'
      ? 'THE GATE HAS SHUT'
      : !walletConnected
        ? 'CONNECT YOUR WALLET'
        : amountLamports <= 0
          ? 'SET A STAKE FIRST'
          : adapter.hasSession()
            ? 'ONE TAP · SESSION KEY READY'
            : 'ONE TAP · NO GAS';
}

function showResult(sim: RaceSim, settledView: RaceView | null): void {
  const w = RUNNERS[sim.winner];
  bannerRaceId = settledView?.raceId ?? raceId;
  const places = sim.order
    .slice(0, 3)
    .map((h, i) => `${i + 1}. #${h + 1} ${RUNNERS[h].name}${i ? ` (${lengthsBehind(sim, i)})` : ''}`)
    .join(' · ');
  const winnerPool = settledView ? settledView.perHorseLamports[sim.winner] : 0;
  const rolled = !!settledView && settledView.state === 'Settled' && winnerPool === 0;
  const jackpotAdded = settledView?.jackpotAddedLamports ?? 0;

  let subHtml = '';
  if (sim.deadHeat) {
    const rival = RUNNERS[sim.tiedRival];
    subHtml += `<div class="rb-sub">Dead-heated with #${rival.num} ${rival.name} at the line — settled in the duel</div>`;
  }
  if (rolled) {
    subHtml += `<div class="rb-sub jackpot">Nobody backed #${w.num} — the whole ${fmtSol(settledView.totalPotLamports)} SOL pot rolls into the GOLDEN JACKPOT</div>`;
  } else if (jackpotAdded > 0) {
    subHtml += `<div class="rb-sub jackpot">＋ GOLDEN JACKPOT ${fmtSol(jackpotAdded)} SOL folded into this pot</div>`;
  }

  let mineHtml = '<div class="rb-mine">You sat this one out</div>';
  let trophyHtml = '';
  const myBet = settledView?.bets.find((b) => b.mine);
  if (settledView && myBet) {
    if (rolled) {
      mineHtml = `<div class="rb-mine lose">Your stake rolled into the GOLDEN JACKPOT — #${w.num} had no backers</div>`;
    } else if (myBet.horse === sim.winner) {
      const distributable = settledView.totalPotLamports + jackpotAdded;
      const payout = Math.floor((myBet.amountLamports * distributable) / winnerPool);
      // Step 20 — JEET KA PAL: the win gets its own headline, and the
      // money is NOT silently banked — it waits at the COLLECT
      // counter for the player to take it (the demo ledger holds it;
      // on devnet it sits unclaimed in the race account, on-chain).
      mineHtml = `
        <div class="rb-jeet">YOU WIN! <span>+${fmtSol(payout)} SOL</span></div>
        <div class="rb-mine win">Your winnings are waiting at the COLLECT counter — hit COLLECT to bank them${sim.deadHeat ? ', with the DEAD HEAT CHAMPION trophy' : ''}</div>`;
      sound.winJingle();
      if (sim.deadHeat) {
        // The special sudden-death edition — mirrors the program's
        // trophy-deadheat.json award for dead-heat winners.
        trophyHtml = `
          <div class="rb-trophy">
            <img src="trophy/trophy.png" alt="Dead Heat Champion trophy" />
            <div class="rb-trophy-txt">★ DEAD HEAT CHAMPION ★<span>Special sudden-death trophy — yours to claim</span></div>
          </div>`;
      }
    } else {
      mineHtml = `<div class="rb-mine lose">Your #${myBet.horse + 1} finished ${sim.order.indexOf(myBet.horse) + 1}th — stake lost</div>`;
    }
  }
  const globalDemo = adapter.mode === 'demo';
  els.banner.innerHTML = `
    <div class="rb-kicker">${
      sim.deadHeat
        ? 'DEAD HEAT · THE DUEL · OFFICIAL RESULT'
        : sim.photoFinish
          ? 'PHOTO FINISH · OFFICIAL RESULT'
          : 'OFFICIAL RESULT'
    }</div>
    <div class="rb-winner">#${w.num} ${w.name} ${sim.deadHeat ? 'WINS THE DUEL' : 'WINS'}</div>
    <div class="rb-places">${places}</div>
    ${subHtml}
    ${mineHtml}
    ${trophyHtml}
    <button class="btn gold" id="next-race-btn">${
      globalDemo ? `GLOBAL RACE #${bannerRaceId + 1} OPENS ON ITS OWN →` : `OPEN RACE #${bannerRaceId + 1} →`
    }</button>`;
  els.banner.classList.remove('hidden');
  $('next-race-btn').addEventListener('click', () => {
    if (globalDemo) {
      // The keeper opens the next race itself — just step aside.
      els.banner.classList.add('hidden');
      bannerRaceId = 0;
    } else {
      void openNextRace();
    }
  });
  // In the global loop the world opens the next race after its
  // intermission — no auto-advance timer is needed (or wanted) here.
  clearAutoNext();
  // Step 20: a watched race just settled — the COLLECT counter
  // re-scans now (forced), so a win is waiting at the counter the
  // moment the result lands.
  void refreshCollect(true);
}

async function openNextRace(): Promise<void> {
  clearAutoNext();
  els.banner.classList.add('hidden');
  bannerRaceId = 0;
  raceId += 1;
  localStorage.setItem('dh-race-id', String(raceId));
  selectedHorse = null;
  withScene((s) => s.setRaceContext(raceId, forcedVariant));
  withScene((s) => s.showWarmup());
  try {
    await adapter.startRace(raceId, windowSecs);
  } catch (e) {
    feed(`Could not open race: ${(e as Error).message}`);
  }
  await refresh();
}

// ---------------------------------------------------------------- data flow
async function refresh(): Promise<void> {
  try {
    let v = await adapter.fetchRace(raceId);
    if (adapter.fetchCurrentRace && (!v || (adapter.mode === 'devnet' && v.state === 'Settled'))) {
      // The global loop has moved on — join the race that is live
      // now. Demo: the stored race is simply gone. Devnet (Step 14):
      // the stored race has SETTLED and the keeper has already
      // opened the next one — a settled view must not pin the UI.
      const fetchCurrentRace = adapter.fetchCurrentRace;
      const current = fetchCurrentRace ? await fetchCurrentRace.call(adapter).catch(() => null) : null;
      if (current && (!v || current.raceId !== raceId)) v = current;
    }
    renderRace(v);
  } catch (e) {
    if (adapter.mode === 'devnet') {
      els.stateLabel.textContent = 'DEVNET NOT DEPLOYED';
    }
    throw e;
  }
}

function startPolling(): void {
  if (pollTimer) clearInterval(pollTimer);
  const interval = adapter.mode === 'devnet' ? 2500 : 1000;
  pollTimer = setInterval(() => {
    void refresh().catch(() => undefined);
  }, interval);
}

// countdown ticker (reads the cached view)
setInterval(() => {
  const v = view;
  if (v && v.state === 'Settled' && v.nextRaceOpensAtUnix) {
    // Global loop intermission: the next window opens on its own.
    const left = Math.max(0, v.nextRaceOpensAtUnix - Date.now() / 1000);
    els.countdownText.textContent = left > 0 ? `next race in ${left.toFixed(0)}s` : 'next race opening…';
    els.countdownBar.style.width = '100%';
    els.countdownBar.classList.remove('hot');
    return;
  }
  if (!v || v.state !== 'Betting' || !v.closesAtUnix) {
    els.countdownText.textContent = v && v.state !== 'Betting' ? '' : '—';
    els.countdownBar.style.width = '0%';
    return;
  }
  const now = Date.now() / 1000;
  const left = Math.max(0, v.closesAtUnix - now);
  const frac = Math.min(1, Math.max(0, left / windowSecs));
  els.countdownBar.style.width = `${frac * 100}%`;
  els.countdownBar.classList.toggle('hot', left < 10);
  els.countdownText.textContent = left > 0 ? `${left.toFixed(0)}s to close` : 'closing…';
}, 200);

// ---------------------------------------------------------------- actions
els.chips.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  if (!btn) return;
  els.amount.value = btn.dataset.sol ?? els.amount.value;
  for (const b of els.chips.querySelectorAll('button')) b.classList.toggle('active', b === btn);
  renderSlip();
});
els.amount.addEventListener('input', renderSlip);

els.placeBtn.addEventListener('click', () => {
  void (async () => {
    if (selectedHorse === null) return;
    const horse = selectedHorse;
    const amountLamports = Math.round((parseFloat(els.amount.value) || 0) * LAMPORTS_PER_SOL);
    els.slipNote.classList.remove('err');
    els.slipNote.textContent = adapter.mode === 'devnet' ? 'Sending open → delegate → apply…' : 'Placing…';
    try {
      await adapter.placeBet(raceId, horse, amountLamports);
      els.slipNote.textContent = 'Bet is in the pot.';
      // Step 20: the anticipation beat + the ledger's open record.
      showBetBanner(horse, amountLamports);
      upsertMyHistory({
        raceId,
        horse,
        stakeLamports: amountLamports,
        status: 'open',
        payoutLamports: 0,
        deadHeat: false,
        payoutClaimed: false,
        trophyClaimed: false,
        mode: adapter.mode,
      });
      await refresh();
    } catch (e) {
      els.slipNote.classList.add('err');
      els.slipNote.textContent = (e as Error).message;
    }
  })();
});

els.walletBtn.addEventListener('click', () => {
  void (async () => {
    try {
      const addr = await adapter.connectWallet();
      walletConnected = true;
      els.walletBtn.textContent = `${addr.slice(0, 4)}…${addr.slice(-4)}`;
      els.sessionBtn.disabled = false;
      feed(`Wallet connected: ${addr}`);
      // Step 20: a fresh wallet means a fresh COLLECT scan — winnings
      // from earlier sessions surface at the counter right away.
      lastCollectScanAt = 0;
      void refreshCollect(true);
      await refresh();
      renderSlip();
    } catch (e) {
      feed(`Wallet: ${(e as Error).message}`);
    }
  })();
});

els.sessionBtn.addEventListener('click', () => {
  void (async () => {
    try {
      els.sessionBtn.disabled = true;
      els.sessionBtn.textContent = 'Creating session…';
      await adapter.ensureSession();
      updateSessionUi();
    } catch (e) {
      feed(`Session: ${(e as Error).message}`);
      els.sessionBtn.disabled = false;
      els.sessionBtn.textContent = 'Create session';
    }
  })();
});

function updateSessionUi(): void {
  const on = adapter.hasSession();
  els.sessionState.textContent = on
    ? 'Session ACTIVE — 1-tap bets, no popups'
    : 'No session — bets need a wallet signature';
  els.sessionState.classList.toggle('on', on);
  els.sessionBtn.textContent = on ? 'Session active ✓' : 'Create session';
  els.sessionBtn.disabled = on || !walletConnected;
  renderSlip();
}

els.modeBtn.addEventListener('click', () => void switchMode(adapter.mode === 'demo' ? 'devnet' : 'demo'));

/**
 * Harness hook (?seedhex=<64 hex chars>): force every demo race to run
 * on one fixed seed — used to screenshot a chosen outcome (e.g. a dead
 * heat) deterministically. Invisible in normal play.
 */
function seedOverrideFromUrl(): ((raceId: number) => Uint8Array | null) | undefined {
  const hex = urlParams.get('seedhex');
  if (!hex || !/^[0-9a-fA-F]{64}$/.test(hex)) return undefined;
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return () => bytes;
}

/**
 * Harness hook (?autosettle=<seconds>): stretch the demo world's
 * auto-settle backstop — headless screenshot runs render the sim far
 * slower than real time, and the default 75 s backstop would settle
 * a race (and let the loop move on) mid-duel. Invisible in normal
 * play; unset means the adapter default.
 */
function qaAutoSettleSecs(): number | undefined {
  const n = Number(urlParams.get('autosettle'));
  return n > 0 ? n : undefined;
}

async function switchMode(mode: 'demo' | 'devnet'): Promise<void> {
  clearAutoNext();
  demoWorld = null;
  bannerRaceId = 0;
  warmupRaceId = -1;
  formFetchedForRaceId = -1;
  lastJackpotLamports = 0;
  const seedOverride = seedOverrideFromUrl();
  if (mode === 'demo' && botsMode) {
    demoWorld = new DemoWorld({ flowEnabled: false, globalLoop: true, seedOverride, autoSettleSecs: qaAutoSettleSecs() });
    adapter = new DemoAdapter({ world: demoWorld, manualClaims: true });
  } else if (mode === 'demo') {
    demoWorld = new DemoWorld({ globalLoop: true, seedOverride, autoSettleSecs: qaAutoSettleSecs() });
    adapter = new DemoAdapter({ world: demoWorld, manualClaims: true });
  } else {
    adapter = new DevnetAdapter();
  }
  // Step 20: the counter belongs to the NEW adapter/wallet — reset
  // it and let the end-of-switch scan refill it.
  pendingClaims = [];
  lastCollectScanAt = 0;
  renderCollect();
  view = null;
  selectedHorse = null;
  playedRaceId = -1;
  walletConnected = false;
  // The global loop runs 60-second windows; ?window= overrides for tests.
  windowSecs = mode === 'devnet' ? 120 : Number(urlParams.get('window')) || 60;
  els.banner.classList.add('hidden');
  els.deck.classList.remove('collapsed');
  els.walletBtn.textContent = 'Connect wallet';
  els.sessionBtn.disabled = true;
  els.sessionBtn.textContent = 'Create session';
  els.modeTag.textContent =
    mode === 'demo'
      ? botsMode
        ? 'LOCAL DEMO · GLOBAL RACE LOOP · BOTS'
        : 'LOCAL DEMO · GLOBAL RACE LOOP'
      : 'DEVNET';
  els.modeTag.classList.toggle('devnet', mode === 'devnet');
  els.modeBtn.textContent = mode === 'demo' ? 'DEVNET mode' : 'DEMO mode';
  // Step 12C: the full honesty notes live in the FORM BOOK's HOW IT
  // WORKS page (fb-note) — the main screen carries no notes block.
  els.fbNote.innerHTML =
    mode === 'demo'
      ? botsMode
        ? 'LOCAL DEMO · GLOBAL RACE LOOP · BOTS — a faithful local mirror of the dead_heat program: same states, same pot math, same seed→winner rule (dead heats settle by a sudden-death duel — the tied pair runs on past the line, winner takes all; unbacked pots roll into the GOLDEN JACKPOT). Races run back-to-back on their own — everyone shares one pot, filled by the 9 labelled bot bettors (BOT · …) driving the same bet path a human uses. The FORM GUIDE is built from this demo\'s own completed races only. On-chain, settlement runs through settle_race / claim_payout and the winner mints a Metaplex Core trophy — proven in the local MagicSVM suite; the program deploys to devnet at submission time.'
        : 'LOCAL DEMO · GLOBAL RACE LOOP — a faithful local mirror of the dead_heat program: same states, same pot math, same seed→winner rule (dead heats settle by a sudden-death duel — the tied pair runs on past the line, winner takes all; unbacked pots roll into the GOLDEN JACKPOT). Races run back-to-back on their own — everyone shares one pot; named demo bettors (Kavya, Rohan, Meera…) keep the tote lively. Winnings wait at the COLLECT counter until you take them — the demo mirror of the on-chain claim. The FORM GUIDE is built from this demo\'s own completed races only. On-chain, settlement runs through settle_race / claim_payout and the winner mints a Metaplex Core trophy — proven in the local MagicSVM suite; the program deploys to devnet at submission time.'
      : `DEVNET — program <code>${PROGRAM_ID.toBase58()}</code> · base RPC api.devnet.solana.com · ER devnet-as.magicblock.app. The keeper opens races back-to-back and this screen joins the live one on its own. Operator: connect the authority wallet, then open a race.`;
  // Step 12D: the main screen no longer carries the footer one-liner
  // (the full-bleed layout has no room for it and the approved mockup
  // has none) — the full notes above remain in the FORM BOOK, and the
  // signboard's mode tag carries the LOCAL DEMO · GLOBAL RACE LOOP
  // label on the main screen.
  wireAdapter();
  withScene((s) => s.setRaceContext(raceId, forcedVariant));
  withScene((s) => s.showWarmup());
  updateSessionUi();
  void refreshFormGuide();
  startPolling();
  if (mode === 'demo') {
    await adapter.connectWallet();
    walletConnected = true;
    els.walletBtn.textContent = 'Demo wallet ✓';
    els.sessionBtn.disabled = false;
    feed('Demo wallet connected — 10 SOL of demo scrip.');
    if (demoWorld) {
      await startBotDriver(demoWorld);
      feed('The bots are on the tote — 9 labelled bettors (BOT · …) fill the shared pot this race.');
    }
    try {
      await adapter.startRace(raceId, windowSecs);
    } catch {
      /* the global loop may already have a race open in this world */
    }
  }
  if (mode === 'devnet') {
    // Step 14: land on the keeper's CURRENT race, not the stored
    // id — a cold visitor's stored id is race #1, long settled.
    // fetchCurrentRace walks the chain tip from the stored id;
    // adopting its id here makes the first refresh below render
    // the live race directly.
    const fetchCurrentRace = adapter.fetchCurrentRace;
    const current = fetchCurrentRace ? await fetchCurrentRace.call(adapter).catch(() => null) : null;
    if (current) {
      raceId = current.raceId;
      localStorage.setItem('dh-race-id', String(raceId));
    }
  }
  await refresh().catch(() => undefined);
  // Step 20: the COLLECT counter's first scan for this mode.
  void refreshCollect(true);
}

let unwireAdapter: (() => void) | null = null;
function wireAdapter(): void {
  // Step 14: drop the PREVIOUS adapter's subscription first. The
  // demo world keeps its own clock after a mode switch; left
  // subscribed, its race events ghost-render over the devnet view
  // (devnet chrome over demo data) and would even adopt demo race
  // ids into localStorage behind the devnet screen's back.
  unwireAdapter?.();
  unwireAdapter = adapter.subscribe((e) => {
    if (e.type === 'race') renderRace(e.race);
    else if (e.type === 'feed') feed(e.message);
    else if (e.type === 'balance') els.balance.textContent = `${fmtSol(e.lamports)} SOL`;
    else if (e.type === 'session') updateSessionUi();
  });
}

// In devnet mode there is no auto-opened race; give the operator a way in.
document.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  if (t.id === 'open-race-link') {
    void (async () => {
      try {
        await adapter.startRace(raceId, windowSecs);
        await refresh();
      } catch (err) {
        feed(`Open race: ${(err as Error).message}`);
      }
    })();
  }
});

// ---------------------------------------------------------------- sound
function renderSoundBtn(): void {
  const label = sound.muted ? 'SOUND OFF' : 'SOUND ON';
  els.soundBtn.textContent = label;
  els.titleSoundBtn.textContent = label;
}
els.soundBtn.addEventListener('click', () => {
  sound.unlock();
  sound.toggleMuted();
  renderSoundBtn();
});
els.titleSoundBtn.addEventListener('click', () => {
  sound.unlock();
  sound.toggleMuted();
  renderSoundBtn();
});
// Autoplay rules: the AudioContext may only start from a user gesture.
window.addEventListener('pointerdown', () => sound.unlock(), { once: true });
window.addEventListener('keydown', () => sound.unlock(), { once: true });
renderSoundBtn();
// Step 21: the app boots onto the title screen — say so to the sound
// engine; the ambience itself starts at the first gesture (unlock).
sound.setTitleVisible(true);

// ------------------------------------------------------- title screen (Step 9)
// The opening runs in its OWN Phaser game over the dusk course; the main
// app (adapter, race clock, polling) does not boot until the player enters,
// so the first betting window is full-length when they arrive.
function createTitleGame(): Phaser.Game {
  return new Phaser.Game({
    type: Phaser.AUTO,
    parent: 'title-holder',
    width: 1280,
    height: 720,
    backgroundColor: '#4db2f7',
    scale: { mode: Phaser.Scale.FIT, autoCenter: Phaser.Scale.CENTER_BOTH },
    roundPixels: true,
    fps: { target: 60, forceSetTimeOut: true },
    scene: [TitleScene],
  });
}
let titleGame: Phaser.Game | null = createTitleGame();

els.howtoBtn.addEventListener('click', () => els.howtoOverlay.classList.remove('hidden'));
els.howtoClose.addEventListener('click', () => els.howtoOverlay.classList.add('hidden'));
els.howtoOverlay.addEventListener('click', (e) => {
  if (e.target === els.howtoOverlay) els.howtoOverlay.classList.add('hidden');
});

let entered = false;
/** Step 13: true while the title screen is up as a HOME overlay —
 * the app underneath (adapter, global loop, devnet session) never
 * stopped, so PLAY just lifts the curtain again. */
let homeOpen = false;

/**
 * The gates transition: bell + the title field bursts, the stall-gate
 * doors sweep shut over the title screen, and the doors open onto the
 * tote — no jarring cut. On the FIRST entry the app boots behind the
 * doors (switchMode); on a return from HOME the app still does not
 * reboot (it never stopped) — only the race scene restarts, in
 * enterGame, before the doors open.
 */
function dismissTitle(boot: boolean): void {
  sound.unlock();
  sound.setTitleVisible(false); // Step 21: the title ambience stops with the race
  sound.bell();
  try {
    titleSceneRef.current?.burst();
  } catch {
    /* title scene not up yet — the transition still runs */
  }
  const gt = els.gateTransition;
  gt.style.display = 'block';
  // Let the burst read for a beat, then the gates snap shut.
  setTimeout(() => gt.classList.add('shut'), 340);
  setTimeout(() => {
    els.titleScreen.style.display = 'none';
    titleGame?.destroy(true);
    titleGame = null;
    titleSceneRef.current = null;
    if (boot) {
      void (async () => {
        await switchMode('demo');
        feed('Welcome to DEAD HEAT. Betting is open — pick a runner, place your bet before the window closes.');
      })();
    }
    // Doors reopen onto the game, slower than they shut.
    gt.classList.add('slow');
    gt.classList.remove('shut');
    setTimeout(() => {
      gt.style.display = 'none';
      gt.classList.remove('slow');
    }, 700);
  }, 760);
}

function enterGame(): void {
  if (homeOpen) {
    homeOpen = false;
    // Step 17: returning from HOME starts the race scene CLEAN —
    // lift the sound gate before the transition bell, restart the
    // scene (create() re-runs: gate idle, current variant), and
    // re-sync it to wherever the world has got to while the player
    // was away; the refresh below presents the live state.
    sound.unsilenceRace();
    sceneParked = false;
    raceGame.scene.start('race');
    warmupRaceId = -1;
    dismissTitle(false);
    void refresh().catch(() => undefined);
    return;
  }
  if (entered) return;
  entered = true;
  dismissTitle(true);
}
els.playBtn.addEventListener('click', enterGame);

/**
 * ← HOME (Step 13, hardened in Step 17): back to the title screen.
 * Step 13 made it a view change only — and the race kept running
 * behind the title, its gallop audible. Step 17: the race SCENE is
 * stopped outright (its clock, tweens and timers die with it, so
 * the race cannot advance behind the title) and the sound engine's
 * race gate closes (no race cue can sound). What still never stops
 * is the app underneath — adapter clock, polling, the global loop,
 * any live devnet session — the WORLD moves on without the player,
 * and PLAY restarts the scene clean and re-presents it.
 */
els.homeBtn.addEventListener('click', () => {
  if (!entered || homeOpen) return;
  homeOpen = true;
  sceneParked = true;
  sceneReady = false;
  raceGame.scene.stop('race');
  sound.silenceRace();
  sound.setTitleVisible(true); // Step 21: the title ambience resumes at HOME
  els.titleScreen.style.display = 'block';
  if (!titleGame) titleGame = createTitleGame();
});

// ---------------------------------------------------------------- boot
// Nothing chain-side starts here: the adapter clock, the bot driver and the
// polling all start inside switchMode, which enterGame calls on PLAY.
// (Harness params for screenshots/CI: ?enter=1 walks in on its own,
// ?howto=1 opens the HOW TO PLAY panel.)
els.balance.textContent = '—';
if (urlParams.has('howto')) {
  setTimeout(() => els.howtoOverlay.classList.remove('hidden'), 500);
}
if (urlParams.has('enter')) {
  setTimeout(enterGame, 900);
}
