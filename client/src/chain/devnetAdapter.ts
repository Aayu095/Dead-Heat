/**
 * DEVNET adapter — the real chain wiring against the dead_heat IDL.
 *
 * Status today: the program is NOT deployed (builder wallet unfunded), so
 * reads resolve to "no race account" and writes fail at the RPC — the UI
 * surfaces that honestly instead of faking success. The moment the program
 * is deployed to devnet, this adapter drives it unchanged:
 *
 *  - Reads: Race/Bet accounts via Anchor; when the race account is owned
 *    by the delegation program (i.e. it lives in the ER), reads are routed
 *    to the ER endpoint.
 *  - Bet flow (per Step 3's program design): open_bet on base (wallet
 *    signature — it moves wallet funds) → delegate_bet on base →
 *    apply_bet inside the ER, signed by the session key when a session
 *    exists (one-tap), else by the wallet.
 *  - Session: created once via the session-keys program through the
 *    official gum SDK (`createSessionV2`, target = dead_heat, 1h validity,
 *    0.005 SOL top-up — the Step 5 harness parameters). The session
 *    keypair lives client-side in localStorage, like the official example.
 *  - Operator flow (startRace): init_jackpot once (settlement v2 needs
 *    the singleton) → initialize_race with the betting window →
 *    delegate_race → schedule_lock_race in the ER so the crank locks the
 *    race and fires the VRF request when the window ends.
 *  - Settlement (completeRace, Step 12B): undelegate_race in the ER
 *    (race + Bet PDAs as remaining accounts, exactly the proven harness
 *    flow) brings everything back to base, then settle_race on base
 *    with the Jackpot PDA and every Bet PDA as a writable remaining
 *    account — settlement v2 folds the Golden Jackpot into a backed
 *    race (recorded as `jackpot_added`) or rolls an unbacked pot in.
 *  - Reads surface the Step 12 fields (dead_heat / tied_rival /
 *    jackpot_added) and the live Jackpot PDA balance; the FORM GUIDE is
 *    built from settled Race accounts with placings recomputed from
 *    each race's revealed seed — real on-chain records only.
 */
import { AnchorProvider, BN, Program, type Wallet } from '@coral-xyz/anchor';
import { SessionTokenManager } from '@magicblock-labs/gum-sdk';
import {
  Connection,
  Keypair,
  PublicKey,
  SYSVAR_SLOT_HASHES_PUBKEY,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import {
  BASE_RPC,
  CRANK_PROGRAM_ID,
  DELEGATION_PROGRAM_ID,
  ER_ENDPOINT,
  GUM_PROGRAM_ID,
  MAGIC_CONTEXT_ID,
  MAGIC_PROGRAM_ID,
  ORACLE_QUEUE,
  PROGRAM_ID,
  VRF_PROGRAM_ID,
} from '../config';
import idlJson from '../idl/dead_heat.json';
import { simulateRace } from '../game/raceSim';
import { buildFormGuide } from '../shared/form';
import type {
  AdapterEvent,
  BetView,
  ChainAdapter,
  ClaimResult,
  CompletedRaceRecord,
  FormGuideData,
  MyBetRecord,
  PendingClaim,
  RaceView,
} from './types';

const SESSION_LS_KEY = 'dh-session-secret';
const SESSION_SEED = 'session_token_v2';
/** Metaplex Core — the trophy program (claim_trophy's CPI target). */
const MPL_CORE_PROGRAM_ID = new PublicKey('CoREENxT6tW1HoK8ypY1SxRMZTcVPm7R94rH4PZNhX7d');
/** Bet account layout: discriminator(8) + race(32) → bettor at 40. */
const BETTOR_MEMCMP_OFFSET = 40;
/** Step 20 scans stay bounded: at most this many distinct races per scan. */
const MY_BETS_RACE_CAP = 60;

/**
 * Step 14: reads must work for a COLD visitor — no Phantom, no
 * connected wallet — or the live race can never be shown to them.
 * Anchor still needs a Wallet object to construct a Program, so
 * reads fall back to this read-only stub (its signers throw).
 * Every write path guards on a connected wallet first and keeps
 * using the real one, so the stub can never sign anything.
 */
const READONLY_WALLET = {
  publicKey: Keypair.generate().publicKey,
  signTransaction: (tx: Transaction): Promise<Transaction> => {
    throw new Error('Read-only mode — connect a wallet to sign');
  },
  signAllTransactions: (txs: Transaction[]): Promise<Transaction[]> => {
    throw new Error('Read-only mode — connect a wallet to sign');
  },
} as Wallet;

/** Step 14: fetchCurrentRace scan bounds (see its doc comment). */
const RACE_ID_LS_KEY = 'dh-race-id'; // written by main.ts on adoption
const CURRENT_SCAN_CHUNK = 100; // getMultipleAccountsInfo's per-call cap
const CURRENT_SCAN_MAX = 1000; // races either way from the stored id
const CURRENT_GAP_PROBES = 7; // keeper-gap retries for the next race
const CURRENT_GAP_INTERVAL_MS = 2000;

interface PhantomProvider {
  isPhantom?: boolean;
  publicKey: PublicKey | null;
  connect(): Promise<{ publicKey: PublicKey }>;
  signTransaction(tx: Transaction): Promise<Transaction>;
  signAllTransactions(txs: Transaction[]): Promise<Transaction[]>;
}

function phantom(): PhantomProvider {
  const p = (window as unknown as { solana?: PhantomProvider }).solana;
  if (!p?.isPhantom) throw new Error('Phantom wallet not found — install Phantom to use devnet mode');
  return p;
}

function racePda(raceId: number): PublicKey {
  const le = Buffer.alloc(8);
  le.writeBigUInt64LE(BigInt(raceId));
  return PublicKey.findProgramAddressSync([Buffer.from('race'), le], PROGRAM_ID)[0];
}
function betPda(race: PublicKey, bettor: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('bet'), race.toBuffer(), bettor.toBuffer()],
    PROGRAM_ID,
  )[0];
}
function bufferPda(account: PublicKey): PublicKey {
  // Buffer PDAs live under the OWNER program (see the IDL's pda spec).
  return PublicKey.findProgramAddressSync([Buffer.from('buffer'), account.toBuffer()], PROGRAM_ID)[0];
}
function delegationRecordPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('delegation'), account.toBuffer()],
    DELEGATION_PROGRAM_ID,
  )[0];
}
function delegationMetadataPda(account: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('delegation-metadata'), account.toBuffer()],
    DELEGATION_PROGRAM_ID,
  )[0];
}
function programIdentityPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('identity')], PROGRAM_ID)[0];
}
function crankSignerPda(authority: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from('crank-executor'), authority.toBuffer()],
    CRANK_PROGRAM_ID,
  )[0];
}
function jackpotPda(): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('jackpot')], PROGRAM_ID)[0];
}

export class DevnetAdapter implements ChainAdapter {
  readonly mode = 'devnet' as const;
  private listeners = new Set<(e: AdapterEvent) => void>();
  private baseConn = new Connection(BASE_RPC, 'confirmed');
  private erConn = new Connection(ER_ENDPOINT, 'confirmed');
  private walletPk: PublicKey | null = null;
  private sessionKeypair: Keypair | null = null;
  private sessionTokenPda: PublicKey | null = null;

  subscribe(cb: (e: AdapterEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }
  private emit(e: AdapterEvent): void {
    for (const cb of [...this.listeners]) cb(e);
  }
  private feed(message: string): void {
    this.emit({ type: 'feed', message });
  }

  // ------------------------------------------------------------ wallet / provider
  async connectWallet(): Promise<string> {
    const p = phantom();
    const { publicKey } = await p.connect();
    this.walletPk = publicKey;
    this.restoreSession();
    this.emit({ type: 'balance', lamports: await this.getBalanceLamports() });
    return publicKey.toBase58();
  }
  walletAddress(): string | null {
    return this.walletPk?.toBase58() ?? null;
  }
  async getBalanceLamports(): Promise<number> {
    if (!this.walletPk) return 0;
    return this.baseConn.getBalance(this.walletPk);
  }

  private anchorWallet(): Wallet {
    const p = phantom();
    const pk = this.walletPk;
    if (!pk) throw new Error('Wallet not connected');
    return {
      publicKey: pk,
      signTransaction: (tx: Transaction) => p.signTransaction(tx),
      signAllTransactions: (txs: Transaction[]) => p.signAllTransactions(txs),
    } as Wallet;
  }

  private program(conn: Connection): Program {
    // Step 14: with no wallet connected, build the Program on the
    // read-only stub — reads (fetchRace / fetchCurrentRace / form
    // guide / jackpot) must not demand Phantom or a connection.
    const wallet = this.walletPk ? this.anchorWallet() : READONLY_WALLET;
    const provider = new AnchorProvider(conn, wallet, { commitment: 'confirmed' });
    return new Program(idlJson as never, provider);
  }

  /** Send a pre-built transaction: session key signs locally when present in `signers`. */
  private async sendTx(
    conn: Connection,
    tx: Transaction,
    feePayer: PublicKey,
    localSigners: Keypair[],
    walletSigns: boolean,
  ): Promise<string> {
    const {
      value: { blockhash, lastValidBlockHeight },
    } = await conn.getLatestBlockhashAndContext();
    tx.recentBlockhash = blockhash;
    tx.feePayer = feePayer;
    if (localSigners.length) tx.partialSign(...localSigners);
    const signed = walletSigns ? await phantom().signTransaction(tx) : tx;
    const sig = await conn.sendRawTransaction(signed.serialize(), { skipPreflight: false });
    const conf = await conn.confirmTransaction({ blockhash, lastValidBlockHeight, signature: sig }, 'confirmed');
    if (conf.value.err) throw new Error(`Transaction failed: ${JSON.stringify(conf.value.err)}`);
    return sig;
  }

  // ------------------------------------------------------------ session
  private restoreSession(): void {
    try {
      const raw = localStorage.getItem(SESSION_LS_KEY);
      if (!raw || !this.walletPk) return;
      const kp = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(raw) as number[]));
      this.sessionKeypair = kp;
      this.sessionTokenPda = PublicKey.findProgramAddressSync(
        [Buffer.from(SESSION_SEED), PROGRAM_ID.toBytes(), kp.publicKey.toBytes(), this.walletPk.toBytes()],
        GUM_PROGRAM_ID,
      )[0];
    } catch {
      this.sessionKeypair = null;
      this.sessionTokenPda = null;
    }
  }

  hasSession(): boolean {
    return this.sessionKeypair !== null && this.sessionTokenPda !== null;
  }

  async ensureSession(): Promise<boolean> {
    if (!this.walletPk) throw new Error('Connect Phantom first');
    if (this.hasSession()) {
      const info = await this.baseConn.getAccountInfo(this.sessionTokenPda!);
      if (info) return true;
    }
    // SessionTokenManager's constructor takes (wallet, connection) per the SDK.
    const manager = new SessionTokenManager(this.anchorWallet() as never, this.baseConn);
    const kp = Keypair.generate();
    const validUntil = new BN(Math.floor(Date.now() / 1000) + 3600); // 1 hour, as in the Step 5 harness
    const topUpLamports = new BN(5_000_000); // 0.005 SOL to the session signer
    const tx = await manager.program.methods
      .createSessionV2(true, validUntil, topUpLamports)
      .accounts({
        targetProgram: PROGRAM_ID,
        sessionSigner: kp.publicKey,
        feePayer: this.walletPk,
        authority: this.walletPk,
      })
      .transaction();
    // The session signer co-signs its own creation; the wallet approves.
    await this.sendTx(this.baseConn, tx, this.walletPk, [kp], true);
    this.sessionKeypair = kp;
    localStorage.setItem(SESSION_LS_KEY, JSON.stringify(Array.from(kp.secretKey)));
    this.sessionTokenPda = PublicKey.findProgramAddressSync(
      [Buffer.from(SESSION_SEED), PROGRAM_ID.toBytes(), kp.publicKey.toBytes(), this.walletPk.toBytes()],
      GUM_PROGRAM_ID,
    )[0];
    this.emit({ type: 'session', active: true });
    this.feed('Session created — bets now apply in one tap inside the rollup.');
    return true;
  }

  // ------------------------------------------------------------ reads
  /** The Golden Jackpot balance from the Jackpot PDA (0 until init_jackpot). */
  async fetchJackpotLamports(): Promise<number> {
    try {
      const program = this.program(this.baseConn);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const acc: any = await (program.account as any).jackpot.fetchNullable(jackpotPda());
      return acc ? acc.amount.toNumber() : 0;
    } catch {
      return 0; // not deployed yet — the counter honestly reads zero
    }
  }

  async fetchRace(raceId: number): Promise<RaceView | null> {
    const race = racePda(raceId);
    // Route reads to the ER while the account is delegated.
    const baseInfo = await this.baseConn.getAccountInfo(race);
    const delegated = !!baseInfo && baseInfo.owner.equals(DELEGATION_PROGRAM_ID);
    const program = this.program(delegated ? this.erConn : this.baseConn);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const acc: any = await (program.account as any).race.fetchNullable(race);
    if (!acc) return null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const betAccs: any[] = await (program.account as any).bet.all([
      { memcmp: { offset: 8, bytes: race.toBase58() } },
    ]);
    const perHorse = new Array(8).fill(0) as number[];
    const bets: BetView[] = betAccs.map((b) => {
      const a = b.account;
      perHorse[a.horse] += a.amount.toNumber();
      return {
        bettor: a.bettor.toBase58(),
        horse: a.horse,
        amountLamports: a.amount.toNumber(),
        applied: a.applied,
        mine: this.walletPk ? a.bettor.equals(this.walletPk) : false,
        claimed: !!a.claimed,
        trophyClaimed: !!a.trophyClaimed,
      };
    });
    const stateName = (Object.keys(acc.state)[0] ?? 'betting') as string;
    const revealed = !!acc.seedRevealed;
    return {
      raceId,
      state: (stateName.charAt(0).toUpperCase() + stateName.slice(1)) as RaceView['state'],
      totalPotLamports: acc.totalPot.toNumber(),
      perHorseLamports: perHorse,
      closesAtUnix: acc.bettingClosesAt.toNumber() === 0 ? null : acc.bettingClosesAt.toNumber(),
      seedRevealed: revealed,
      seed: revealed ? Uint8Array.from(acc.seed as number[]) : null,
      winningHorse: revealed ? acc.winningHorse : null,
      deadHeat: revealed ? !!acc.deadHeat : false,
      tiedRival: revealed && acc.deadHeat ? acc.tiedRival : null,
      jackpotLamports: await this.fetchJackpotLamports(),
      jackpotAddedLamports: acc.jackpotAdded ? acc.jackpotAdded.toNumber() : 0,
      nextRaceOpensAtUnix: null, // the global loop is keeper-driven on devnet
      seedCommitHex: Buffer.from(acc.seedCommit as number[]).toString('hex'),
      bets,
    };
  }

  /**
   * Step 14 — the keeper's CURRENT race, so a cold visitor lands on
   * the live race instead of clicking through from race #1.
   *
   * The stored race id (localStorage `dh-race-id`, written by main.ts
   * whenever it adopts a race) is only the scan's starting point: a
   * fresh profile stores 1 while the keeper may be dozens of races
   * ahead. Race ids are sequential and race accounts are never
   * closed, so the chain tip is the highest id whose account EXISTS
   * on base — delegated races included, since delegation leaves the
   * base account in place (owned by the delegation program). The
   * walk is existence-only (getMultipleAccountsInfo chunks), so it
   * never stops at an old non-Settled race: race 34 is wedged in the
   * ER forever (see the deploy log) and a state-based scan from 1
   * would pin every cold visitor to it.
   *
   * The current race is the tip when it has not Settled. A Settled
   * tip means the keeper is in the brief gap before opening the next
   * race: wait for race tip+1 to appear (bounded), else return the
   * settled tip itself — the UI shows its result and its poll
   * advances to the next race the moment the keeper opens it. A
   * stored id AHEAD of the tip (manual NEXT RACE clicks persist +1s)
   * walks downward instead. Null only when no race exists within the
   * scanned range at all — the UI's honest no-race state.
   */
  async fetchCurrentRace(): Promise<RaceView | null> {
    let stored = 1;
    try {
      stored = Number(localStorage.getItem(RACE_ID_LS_KEY) ?? '1') || 1;
    } catch {
      /* storage unavailable — start from the first race */
    }
    const tip = (await this.findChainTip(stored)) ?? (await this.findChainTipBelow(stored));
    if (tip === null) return null;
    const tipView = await this.fetchRace(tip);
    if (!tipView) return null;
    if (tipView.state !== 'Settled') return tipView;
    // Keeper gap: the next race is being created — give it a few
    // bounded chances to appear before settling for the last result.
    for (let i = 0; i < CURRENT_GAP_PROBES; i++) {
      await new Promise((r) => setTimeout(r, CURRENT_GAP_INTERVAL_MS));
      const [exists] = await this.racesExist([tip + 1]);
      if (exists) {
        const next = await this.fetchRace(tip + 1);
        if (next) return next;
      }
    }
    return tipView;
  }

  /** Existence of race accounts on BASE (delegated races included). */
  private async racesExist(raceIds: number[]): Promise<boolean[]> {
    const infos = await this.baseConn.getMultipleAccountsInfo(raceIds.map(racePda));
    return infos.map((i) => i !== null);
  }

  /**
   * Highest existing race id at or above `from`, walking in chunks;
   * null when nothing exists from `from` up to the scan bound.
   */
  private async findChainTip(from: number): Promise<number | null> {
    let tip: number | null = null;
    for (let base = from; base < from + CURRENT_SCAN_MAX; base += CURRENT_SCAN_CHUNK) {
      const ids = Array.from({ length: CURRENT_SCAN_CHUNK }, (_, i) => base + i);
      const exists = await this.racesExist(ids);
      let last = -1;
      for (let i = 0; i < exists.length; i++) if (exists[i]) last = i;
      if (last === -1) break; // first fully-empty chunk — the tip is behind us
      tip = base + last;
      if (last < exists.length - 1) break; // nulls after the tip inside this chunk
    }
    return tip;
  }

  /**
   * Highest existing race id BELOW `from` (the stored id ran ahead
   * of the chain), walking down in chunks; null when none is found.
   */
  private async findChainTipBelow(from: number): Promise<number | null> {
    const floor = Math.max(1, from - CURRENT_SCAN_MAX);
    for (let top = from - 1; top >= floor; top -= CURRENT_SCAN_CHUNK) {
      const start = Math.max(floor, top - CURRENT_SCAN_CHUNK + 1);
      const ids = Array.from({ length: top - start + 1 }, (_, i) => start + i);
      const exists = await this.racesExist(ids);
      for (let i = exists.length - 1; i >= 0; i--) if (exists[i]) return start + i;
    }
    return null;
  }

  /**
   * FORM GUIDE from settled on-chain races only: every Race account in
   * state Settled with a revealed seed becomes a record; placings are
   * recomputed from the seed through the same sim the scene plays, and
   * a race whose total_winning_stake is 0 rolled its pot (total_pot)
   * into the jackpot. No account, no record — nothing is invented.
   */
  async fetchFormGuide(): Promise<FormGuideData | null> {
    const program = this.program(this.baseConn);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const raceAccs: any[] = await (program.account as any).race.all();
    const records: CompletedRaceRecord[] = [];
    for (const r of raceAccs) {
      const a = r.account;
      const stateName = (Object.keys(a.state)[0] ?? '') as string;
      if (stateName !== 'settled' || !a.seedRevealed) continue;
      const seed = Uint8Array.from(a.seed as number[]);
      const totalPot = a.totalPot.toNumber();
      const rolled = a.totalWinningStake.toNumber() === 0 ? totalPot : 0;
      records.push({
        raceId: a.raceId.toNumber(),
        order: simulateRace(seed).order,
        winner: a.winningHorse,
        totalPotLamports: totalPot,
        jackpotAddedLamports: a.jackpotAdded ? a.jackpotAdded.toNumber() : 0,
        jackpotRolledLamports: rolled,
        deadHeat: !!a.deadHeat,
      });
    }
    return buildFormGuide(records, 'devnet');
  }

  // ------------------------------------------------------------ betting
  async placeBet(raceId: number, horse: number, amountLamports: number): Promise<void> {
    if (!this.walletPk) throw new Error('Connect Phantom first');
    const wallet = this.walletPk;
    const race = racePda(raceId);
    const bet = betPda(race, wallet);
    const base = this.program(this.baseConn);

    // 1) open_bet on base (wallet-signed; moves the stake into the Bet PDA).
    const existing = await this.baseConn.getAccountInfo(bet);
    if (existing) {
      throw new Error('You already have a bet in this race (one Bet PDA per bettor per race)');
    }
    const openTx = await base.methods
      .openBet(new BN(raceId), horse, new BN(amountLamports))
      .accounts({ race, bet, bettor: wallet, systemProgram: SystemProgram.programId })
      .transaction();
    await this.sendTx(this.baseConn, openTx, wallet, [], true);
    this.feed(`Bet opened on base layer for #${horse + 1}`);

    // 2) delegate_bet on base (PDAs per the IDL spec).
    const delegateTx = await base.methods
      .delegateBet()
      .accounts({
        payer: wallet,
        race,
        bettor: wallet,
        bufferBet: bufferPda(bet),
        delegationRecordBet: delegationRecordPda(bet),
        delegationMetadataBet: delegationMetadataPda(bet),
        bet,
        ownerProgram: PROGRAM_ID,
        delegationProgram: DELEGATION_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .transaction();
    await this.sendTx(this.baseConn, delegateTx, wallet, [], true);
    this.feed('Bet delegated into the Ephemeral Rollup');

    // 3) apply_bet inside the ER — session-signed when a session exists.
    const er = this.program(this.erConn);
    // The race enters the ER only in the window's apply phase: the
    // keeper holds it on base while bets open (open_bet validates the
    // Race as a base-layer Account<>) and delegates it shortly before
    // the window closes. Wait for the race to appear on the ER, then
    // apply — with a session this needs no further wallet popup.
    this.feed('Bet opened — waiting for the race to enter the rollup…');
    const applyDeadline = Date.now() + 150_000;
    for (;;) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const erRace: any = await (er.account as any).race.fetchNullable(race);
      if (erRace) {
        const st = Object.keys(erRace.state)[0] as string;
        if (st !== 'betting') {
          throw new Error(
            'The race locked before your bet could be applied — the stake stays custodied in your bet account.',
          );
        }
        break;
      }
      if (Date.now() > applyDeadline) {
        throw new Error('The race never entered the rollup — bet opened but not applied.');
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    const useSession = this.hasSession();
    const payer = useSession ? this.sessionKeypair!.publicKey : wallet;
    // The optional session_token account defeats the untyped-IDL inference;
    // the account set itself is exactly the IDL's apply_bet accounts.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const applyBuilder = er.methods.applyBet(new BN(raceId)) as any;
    const applyTx = await applyBuilder
      .accounts({
        payer,
        bettor: wallet,
        race,
        bet,
        sessionToken: useSession ? this.sessionTokenPda : null,
      })
      .transaction();
    // The validator activates freshly delegated accounts only after
    // a commit lag (measured ~60s on devnet): an apply sent too early
    // fails with "Account is immutable" even though every account is
    // correct. Retry while the race is still Betting; a landed apply
    // whose confirm merely timed out also counts as success.
    let applyErr: unknown = null;
    for (let attempt = 0; attempt < 24; attempt++) {
      try {
        await this.sendTx(
          this.erConn,
          applyTx,
          payer,
          useSession ? [this.sessionKeypair!] : [],
          !useSession,
        );
        applyErr = null;
        break;
      } catch (e) {
        applyErr = e;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const betNow: any = await (er.account as any).bet.fetchNullable(bet);
        if (betNow?.applied) {
          applyErr = null;
          break;
        }
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const raceNow: any = await (er.account as any).race.fetchNullable(race);
        if (!raceNow || Object.keys(raceNow.state)[0] !== 'betting') break;
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
    if (applyErr) throw applyErr instanceof Error ? applyErr : new Error(String(applyErr));
    this.feed(
      useSession
        ? `Bet applied in the ER with your session key — no wallet popup`
        : `Bet applied in the ER (wallet-signed)`,
    );
    this.emit({ type: 'balance', lamports: await this.getBalanceLamports() });
  }

  // ------------------------------------------------------------ operator flow
  async startRace(raceId: number, windowSecs: number): Promise<void> {
    if (!this.walletPk) throw new Error('Connect Phantom first (operator wallet)');
    const wallet = this.walletPk;
    const race = racePda(raceId);
    const base = this.program(this.baseConn);

    // Settlement v2 REQUIRES the Jackpot singleton — create it once.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const jackpotAcc: any = await (base.account as any).jackpot.fetchNullable(jackpotPda());
    if (!jackpotAcc) {
      const jackpotTx = await base.methods
        .initJackpot()
        .accounts({ jackpot: jackpotPda(), authority: wallet, systemProgram: SystemProgram.programId })
        .transaction();
      await this.sendTx(this.baseConn, jackpotTx, wallet, [], true);
      this.feed('Golden Jackpot initialized — unbacked pots will roll into it');
    }

    const initTx = await base.methods
      .initializeRace(new BN(raceId), new BN(windowSecs))
      .accounts({ race, authority: wallet, systemProgram: SystemProgram.programId })
      .transaction();
    await this.sendTx(this.baseConn, initTx, wallet, [], true);
    this.feed(`Race ${raceId} initialized on base with a ${windowSecs}s betting window`);

    const delegateTx = await base.methods
      .delegateRace(new BN(raceId))
      .accounts({
        payer: wallet,
        bufferPda: bufferPda(race),
        delegationRecordPda: delegationRecordPda(race),
        delegationMetadataPda: delegationMetadataPda(race),
        pda: race,
        ownerProgram: PROGRAM_ID,
        delegationProgram: DELEGATION_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .transaction();
    await this.sendTx(this.baseConn, delegateTx, wallet, [], true);
    this.feed('Race delegated into the Ephemeral Rollup');

    // Crank: fire every 1.5s, enough iterations to cover the window + slack.
    const iterations = Math.ceil(windowSecs / 1.5) + 40;
    const er = this.program(this.erConn);
    const scheduleTx = await er.methods
      .scheduleLockRace(
        new BN(raceId),
        { taskId: new BN(raceId), executionIntervalMillis: new BN(1500), iterations: new BN(iterations) },
      )
      .accounts({
        magicProgram: MAGIC_PROGRAM_ID,
        payer: wallet,
        crankSigner: crankSignerPda(wallet),
        race,
        oracleQueue: ORACLE_QUEUE,
        programIdentity: programIdentityPda(),
        vrfProgram: VRF_PROGRAM_ID,
        slotHashes: SYSVAR_SLOT_HASHES_PUBKEY,
        systemProgram: SystemProgram.programId,
      })
      .transaction();
    await this.sendTx(this.erConn, scheduleTx, wallet, [], true);
    this.feed('Crank scheduled — the race will lock itself when the window ends');
  }

  /**
   * Settlement (Step 12B): bring the race home from the ER, then settle
   * on base. undelegate_race runs in the ER with every Bet PDA as a
   * remaining account (the proven harness flow); settle_race then takes
   * the Jackpot PDA plus every Bet PDA as a writable remaining account
   * and applies settlement v2 (jackpot folds in, or the pot rolls over).
   * Permissionless on-chain — failures (already settled, race still
   * locked) are reported in the feed, never thrown into the UI loop.
   */
  async completeRace(raceId: number): Promise<void> {
    if (!this.walletPk) {
      this.feed('Settlement needs a connected wallet (settle_race is permissionless, but someone must pay the fee).');
      return;
    }
    const wallet = this.walletPk;
    const race = racePda(raceId);
    try {
      const base = this.program(this.baseConn);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const betAccs: any[] = await (base.account as any).bet.all([
        { memcmp: { offset: 8, bytes: race.toBase58() } },
      ]);
      const betPdas = betAccs.map((b) => b.publicKey as PublicKey);

      const baseInfo = await this.baseConn.getAccountInfo(race);
      const delegated = !!baseInfo && baseInfo.owner.equals(DELEGATION_PROGRAM_ID);
      if (delegated) {
        const er = this.program(this.erConn);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const undelegateTx = await (er.methods.undelegateRace(new BN(raceId)) as any)
          .accounts({
            payer: wallet,
            race,
            magicProgram: MAGIC_PROGRAM_ID,
            magicContext: MAGIC_CONTEXT_ID,
          })
          .remainingAccounts(betPdas.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
          .transaction();
        await this.sendTx(this.erConn, undelegateTx, wallet, [], true);
        this.feed('Race undelegated back to the base layer');
      }

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const settleTx = await (base.methods.settleRace(new BN(raceId)) as any)
        .accounts({ race, jackpot: jackpotPda(), payer: wallet })
        .remainingAccounts(betPdas.map((pubkey) => ({ pubkey, isWritable: true, isSigner: false })))
        .transaction();
      await this.sendTx(this.baseConn, settleTx, wallet, [], true);
      const settled = await this.fetchRace(raceId);
      if (settled && settled.jackpotAddedLamports > 0) {
        this.feed(
          `Race settled — the Golden Jackpot folded ${(settled.jackpotAddedLamports / 1e9).toFixed(3)} SOL into the pot. Winners claim with claim_payout.`,
        );
      } else {
        this.feed('Race settled on base — winners claim with claim_payout.');
      }
      this.emit({ type: 'balance', lamports: await this.getBalanceLamports() });
    } catch (e) {
      this.feed(`Settlement: ${(e as Error).message}`);
    }
  }

  // ------------------------------------------------- Step 20: COLLECT + MY HISTORY
  /**
   * One scan of the player's own Bet accounts (memcmp on the bettor
   * field), each joined with its Race account read on BASE (settled
   * races live on base after undelegation). Only APPLIED bets are
   * returned — an opened-but-unapplied bet never entered the tote.
   * This single scan backs fetchPendingClaims, fetchMyBets and
   * claimPending, so the COLLECT counter and the history shelf can
   * never disagree with each other or with the chain.
   */
  private async scanMyBets(): Promise<MyBetScan[]> {
    if (!this.walletPk) return [];
    const wallet = this.walletPk;
    const base = this.program(this.baseConn);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const betAccs: any[] = await (base.account as any).bet.all([
      { memcmp: { offset: BETTOR_MEMCMP_OFFSET, bytes: wallet.toBase58() } },
    ]);
    const raceCache = new Map<string, unknown>();
    const rows: MyBetScan[] = [];
    for (const b of betAccs) {
      const a = b.account;
      if (!a.applied) continue;
      const racePk = a.race as PublicKey;
      const key = racePk.toBase58();
      if (!raceCache.has(key)) {
        if (raceCache.size >= MY_BETS_RACE_CAP) continue;
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        raceCache.set(key, await (base.account as any).race.fetchNullable(racePk));
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const r: any = raceCache.get(key);
      if (!r) continue;
      rows.push({
        betPk: b.publicKey as PublicKey,
        racePk,
        raceId: r.raceId.toNumber(),
        horse: a.horse,
        stakeLamports: a.amount.toNumber(),
        claimed: !!a.claimed,
        trophyClaimed: !!a.trophyClaimed,
        raceState: (Object.keys(r.state)[0] ?? '') as string,
        winningHorse: r.seedRevealed ? r.winningHorse : null,
        deadHeat: !!r.deadHeat,
        totalPotLamports: r.totalPot.toNumber(),
        totalWinningStakeLamports: r.totalWinningStake ? r.totalWinningStake.toNumber() : 0,
        jackpotAddedLamports: r.jackpotAdded ? r.jackpotAdded.toNumber() : 0,
      });
    }
    rows.sort((x, y) => x.raceId - y.raceId);
    return rows;
  }

  /** A scan row is a collectible win when its race settled backed, the
   *  player backed the winner, and something (payout or trophy) is
   *  still unclaimed. A rolled-over race (winning stake 0) pays
   *  nothing and its claims revert on-chain — never pending. */
  private isPendingWin(row: MyBetScan): boolean {
    return (
      row.raceState === 'settled' &&
      row.winningHorse !== null &&
      row.horse === row.winningHorse &&
      row.totalWinningStakeLamports > 0 &&
      (!row.claimed || !row.trophyClaimed)
    );
  }

  /** The program's exact payout: floor(stake × (pot + jackpot) / winning stake). */
  private payoutOf(row: MyBetScan): number {
    if (row.totalWinningStakeLamports <= 0) return 0;
    return Math.floor(
      (row.stakeLamports * (row.totalPotLamports + row.jackpotAddedLamports)) /
        row.totalWinningStakeLamports,
    );
  }

  /** The COLLECT counter's data: unclaimed winnings across all races. */
  async fetchPendingClaims(): Promise<PendingClaim[]> {
    const rows = await this.scanMyBets();
    return rows.filter((r) => this.isPendingWin(r)).map((r) => ({
      raceId: r.raceId,
      horse: r.horse,
      stakeLamports: r.stakeLamports,
      payoutLamports: r.claimed ? 0 : this.payoutOf(r),
      deadHeat: r.deadHeat,
      trophy: true,
      trophyClaimed: r.trophyClaimed,
    }));
  }

  /** MY HISTORY backfill: every applied bet with its outcome. */
  async fetchMyBets(): Promise<MyBetRecord[]> {
    const rows = await this.scanMyBets();
    return rows.map((r) => {
      let status: MyBetRecord['status'] = 'open';
      let payout = 0;
      if (r.raceState === 'settled') {
        if (r.totalWinningStakeLamports <= 0) status = 'rolled';
        else if (r.winningHorse !== null && r.horse === r.winningHorse) {
          status = 'won';
          payout = this.payoutOf(r);
        } else status = 'lost';
      }
      return {
        raceId: r.raceId,
        horse: r.horse,
        stakeLamports: r.stakeLamports,
        status,
        payoutLamports: payout,
        deadHeat: r.deadHeat && status === 'won',
        payoutClaimed: r.claimed,
        trophyClaimed: r.trophyClaimed,
      };
    });
  }

  /**
   * Collect everything pending, oldest race first: claim_payout for
   * each unclaimed winning bet, then claim_trophy for each unclaimed
   * trophy (the program requires the payout first — error 6015).
   * The instruction/account shapes are exactly the ones proven
   * on-chain by tools/verify-claim.ts. A failure on one race is
   * reported in the feed and does not block the others.
   */
  async claimPending(): Promise<ClaimResult> {
    if (!this.walletPk) throw new Error('Connect Phantom first');
    const wallet = this.walletPk;
    const base = this.program(this.baseConn);
    const rows = (await this.scanMyBets()).filter((r) => this.isPendingWin(r));
    const result: ClaimResult = { claimedLamports: 0, trophies: 0, raceIds: [] };
    for (const row of rows) {
      try {
        if (!row.claimed) {
          const payout = this.payoutOf(row);
          const tx = await base.methods
            .claimPayout(new BN(row.raceId))
            .accounts({ race: row.racePk, bet: row.betPk, bettor: wallet })
            .transaction();
          await this.sendTx(this.baseConn, tx, wallet, [], true);
          result.claimedLamports += payout;
          this.feed(`Race ${row.raceId}: payout collected — ${(payout / 1e9).toFixed(3)} SOL is in your wallet.`);
        }
        if (!row.trophyClaimed) {
          const trophyAsset = PublicKey.findProgramAddressSync(
            [Buffer.from('trophy'), row.racePk.toBuffer(), wallet.toBuffer()],
            PROGRAM_ID,
          )[0];
          const trophyAuthority = PublicKey.findProgramAddressSync(
            [Buffer.from('trophy_authority')],
            PROGRAM_ID,
          )[0];
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const tx = await (base.methods.claimTrophy(new BN(row.raceId)) as any)
            .accounts({
              race: row.racePk,
              bet: row.betPk,
              bettor: wallet,
              trophyAsset,
              trophyAuthority,
              mplCoreProgram: MPL_CORE_PROGRAM_ID,
              systemProgram: SystemProgram.programId,
            })
            .transaction();
          await this.sendTx(this.baseConn, tx, wallet, [], true);
          result.trophies += 1;
          this.feed(
            row.deadHeat
              ? `Race ${row.raceId}: ★ DEAD HEAT CHAMPION trophy minted to your wallet!`
              : `Race ${row.raceId}: winner trophy minted to your wallet.`,
          );
        }
        result.raceIds.push(row.raceId);
      } catch (e) {
        this.feed(`Race ${row.raceId} collect: ${(e as Error).message}`);
      }
    }
    if (result.raceIds.length) {
      this.emit({ type: 'balance', lamports: await this.getBalanceLamports() });
    }
    return result;
  }
}

/** Step 20 internal: one of the player's applied bets + its race. */
interface MyBetScan {
  betPk: PublicKey;
  racePk: PublicKey;
  raceId: number;
  horse: number;
  stakeLamports: number;
  claimed: boolean;
  trophyClaimed: boolean;
  raceState: string;
  winningHorse: number | null;
  deadHeat: boolean;
  totalPotLamports: number;
  totalWinningStakeLamports: number;
  jackpotAddedLamports: number;
}
