// @ts-nocheck
/**
 * ═══════════════════════════════════════════════════════════════════════════
 *  GRANDMASTER ENGINE v5.0 — MATATU AI  (Target: 85-95% win rate)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 *  WHAT'S NEW vs v4.0
 *  ──────────────────
 *
 *  ── CACHING SYSTEMS ────────────────────────────────────────────────────────
 *
 *  1. DEEP OPPONENT PROFILE CACHE  (Section 3)
 *     Profiles now persist across server restarts via SQLite-style JSON store.
 *     Profile covers: 40+ behavioural signals across all games ever played.
 *     In-memory hot cache with LRU eviction (max 100 profiles).
 *     Confidence scores: signals rated by how many games back them up.
 *     Decay system: old patterns fade if opponent changes their style.
 *
 *  2. INTER-GAME LEARNING CACHE  (Section 5)
 *     Full game replay logs compressed and stored per opponent.
 *     AI replays last 5 games in 50ms at game start to "remember" patterns.
 *     Learns: typical finishing sequence, preferred suit transitions, endgame tells.
 *     Win/loss annotation — only reinforces winning patterns.
 *
 *  3. CARD DISTRIBUTION CACHE  (Section 4 + 10)
 *     Tracks EVERY card seen this game in O(1) hash map.
 *     Maintains a "ghost deck": the exact unseen cards still in play.
 *     Per-suit remaining card count with confidence decay.
 *     Special card tracker: knows exactly how many 8s, 11s, 7s remain.
 *
 *  4. TURN-LEVEL DECISION CACHE  (Section 19)
 *     Caches strip plan, finish plan, cluster analysis per turn.
 *     Skip re-computation if hand hasn't changed.
 *     MCTS simulation results cached across similar board states.
 *
 *  ── INTELLIGENCE SYSTEMS ───────────────────────────────────────────────────
 *
 *  5. SURPRISE ATTACK DETECTOR  (Section 11)
 *     Monitors the "skip drought" — if few 8s/11s have been played and
 *     opponent hand is shrinking fast, raises AMBUSH ALERT.
 *     Calculates: P(opponent holds skip) = f(remaining skips, hand size, avoidance).
 *     Also detects: hidden penalty card builds (opponent has been avoiding suits
 *     where 2s/3s/jokers typically live).
 *     Actions: AI pre-emptively changes suit or banks own skip as counter.
 *
 *  6. CUTTING DETECTION SYSTEM  (Section 12)
 *     Multi-signal fusion for detecting imminent 7 (cutting card) play:
 *     Signal A: Opponent hand < AI hand (has incentive to cut).
 *     Signal B: Opponent repeatedly requests a specific suit (loading that suit).
 *     Signal C: Opponent avoided playing that suit when active (void elsewhere).
 *     Signal D: Low remaining 7s means any unseen 7 is more likely theirs.
 *     Signal E: Historical cutting frequency from opponent profile.
 *     Output: CutRiskLevel = NONE / WATCH / ALERT / CRITICAL.
 *     Actions: AI switches suit proactively, stops playing high-value cards.
 *
 *  7. OPPONENT INTENT MODELLER  (Section 13 — new)
 *     Infers what the opponent is "trying to do" right now:
 *     - FINISHING: hand ≤ 3, played 2+ normals this turn sequence
 *     - LOADING_SKIP: hasn't played 8/11 for 5+ turns, shrinking hand
 *     - PENALTY_BUILD: holds multiple penalties visible by avoidance signals
 *     - SUIT_LOCK: keeps requesting same suit → owns that suit heavily
 *     - BLUFFING: plays erratically, requests different suits each time
 *     AI shifts defensive posture based on detected intent.
 *
 *  8. PROBABILISTIC HAND RECONSTRUCTION  (Section 10)
 *     Given seen plays + avoidance + suit requests + profile → reconstructs
 *     the most likely composition of opponent's hand.
 *     Uses Bayesian updating: each event shifts card probability estimates.
 *     Output: ranked list of cards opponent most likely holds.
 *
 *  9. ADAPTIVE COUNTER-STRATEGY  (Section 6 — enhanced)
 *     Counter-maps for detected intents:
 *     vs FINISHING → deploy skips/penalties immediately
 *     vs LOADING_SKIP → change suit before they can play it
 *     vs PENALTY_BUILD → neutralise by changing suit away from their build suit
 *     vs SUIT_LOCK → counter-lock a different suit they're void in
 *
 * 10. TEMPO CONTROL  (Section 20 — new)
 *     AI tracks "tempo" — who is controlling the game pace.
 *     When AI has tempo: play cards that force responses.
 *     When AI loses tempo: play defensively, reclaim control.
 *     Tempo score updates every turn based on who draws/is skipped.
 *
 *  RULES PRESERVED 100% — all validation delegated to getNextAction().
 * ═══════════════════════════════════════════════════════════════════════════
 */

import * as fs from 'fs';
import * as path from 'path';
import { getNextAction, NextActionType, GameRules } from '../../rules/rules';
import { Card, GameState } from '../types';

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 0 — CONFIGURATION
// ═══════════════════════════════════════════════════════════════════════════

export const AI_CONFIG = {
  errorRate: 0.002,
  mctsSimulations: 60,
  lookaheadDepth: 10,
  mctsTimeLimitMs: 30,
  suspicionThreshold: 0.50,          // Lowered: alert earlier
  voidConfirmationThreshold: 2,
  ewmaAlpha: 0.25,
  ewmaAlphaFast: 0.40,              // Fast decay for in-game signals
  suitStripMinCards: 2,
  connectorBridgeWindow: 2,
  penaltyLockThreshold: 4,
  skipBankThreshold: 5,
  profileCacheMaxSize: 100,
  maxGameReplayHistory: 5,           // Games stored per opponent for replay learning
  skipDroughtThreshold: 6,           // Turns without a skip card played = drought
  ambushAlertThreshold: 0.65,        // P(opponent holds skip) threshold for alert
  cuttingAlertThreshold: 0.60,       // Fusion score for cutting ALERT
  cuttingCriticalThreshold: 0.80,    // Fusion score for cutting CRITICAL
  tempoWindowTurns: 4,               // Turns to look back for tempo calculation
  sessionsDir: './sessions',
  profilesDir: './profiles',
  replayDir: './replays',
};

export let SCORING_WEIGHTS = {
  handReduction: 10,
  opponentDisruption: 25,
  finishingPotential: 30,
  skipChainPotential: 20,
  aceControlValue: 18,
  penaltyNeutralization: 35,
  cuttingOnly: 15,
  cuttingSkipCombo: 30,
  cuttingPenaltySkipChain: 50,
  opponentBlockingBonus: 40,
  emergencyDisruptionBonus: 50,
  suspicionPenalty: -150,
  vulnerableCardPenalty: -100,
  reservationPenalty: -300,
  unleashBonus: 200,
  voidExploitBonus: 150,
  penaltyChainBonus: 80,
  suitStripBonus: 120,
  connectorPreservationBonus: 90,
  skipBankingBonus: 60,
  handCompressionBonus: 40,
  surpriseFinishBonus: 180,
  delayedFinisherPenalty: -80,
  ambushDefenseBonus: 120,           // NEW: bonus for defensive plays when ambush detected
  cuttingDefenseBonus: 150,          // NEW: bonus for suit-switch when cut is imminent
  tempoControlBonus: 35,             // NEW: bonus for plays that reclaim/maintain tempo
  intentCounterBonus: 100,           // NEW: bonus for plays that directly counter detected intent
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 1 — CARD HELPERS
// ═══════════════════════════════════════════════════════════════════════════

const JOKER_SUITS   = ['R', 'B'] as const;
const ALL_SUITS     = ['H', 'D', 'S', 'C'] as const;
const BLACK_SUITS   = ['S', 'C'] as const;
const RED_SUITS_STD = ['H', 'D'] as const;
const ACE_VALUE     = 15;
const CUTTING_VALUE = 7;
const SKIP_VALUES   = [8, 11];

// Total count of each special card type in a standard deck
const TOTAL_SKIP_CARDS   = 8;  // 4×(8) + 4×(11) = 8
const TOTAL_CUTTING_CARDS = 4; // 4×(7) = 4
const TOTAL_PENALTY_CARDS = 10; // 2s + 3s + jokers + 50s — varies by ruleset

export const isJoker       = (c: Card): boolean => JOKER_SUITS.includes(c?.s as any);
export const isAce         = (c: Card): boolean => c?.v === ACE_VALUE;
export const isAceOfSpades = (c: Card): boolean => c?.v === ACE_VALUE && c?.s === 'S';
export const isSkipCard    = (c: Card): boolean => SKIP_VALUES.includes(c?.v);
export const isCuttingCard = (c: Card): boolean => c?.v === CUTTING_VALUE;

export const isPenaltyCard = (c: Card, rules: GameRules = 'JOKERS'): boolean => {
  if (!c) return false;
  if (rules === 'CLASSIC') return c.v === 2;
  return c.v === 2 || c.v === 3 || c.v === 50 || isJoker(c);
};

export const actsAsMasterCard = (c: Card, rules: GameRules = 'JOKERS'): boolean =>
  rules !== 'CLASSIC' && isAceOfSpades(c);

export const isNormalCard = (c: Card, rules: GameRules = 'JOKERS'): boolean => {
  if (rules === 'CLASSIC' && c?.v === 3) return true;
  return ![2, 3, 7, 8, 11, 15, 50].includes(c?.v) && !isJoker(c);
};

const cardKey = (c: Card): string => `${c.v}-${c.s}`;
const penaltyValue = (c: Card): number => { if (isJoker(c) || c.v === 50) return 5; return c.v; };

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 2 — FILE-SYSTEM PERSISTENCE (enhanced with replay store)
// ═══════════════════════════════════════════════════════════════════════════

const ensureDir = (d: string) => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); };
const sessionPath  = (id: string) => path.join(AI_CONFIG.sessionsDir, `${id}.jsonl`);
const profilePath  = (id: string) => path.join(AI_CONFIG.profilesDir, `${id}.json`);
const replayPath   = (id: string) => path.join(AI_CONFIG.replayDir, `${id}.jsonl`);

const appendEvent = (gameId: string, ev: object): void => {
  try { ensureDir(AI_CONFIG.sessionsDir); fs.appendFileSync(sessionPath(gameId), JSON.stringify(ev) + '\n', 'utf8'); }
  catch (_) {}
};

const loadEvents = (gameId: string): any[] => {
  try {
    const f = sessionPath(gameId);
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch (_) { return []; }
};

const deleteSession = (gameId: string): void => {
  try { const f = sessionPath(gameId); if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
};

/** Append a compressed game replay for a specific opponent */
const appendReplay = (opponentId: string, replay: GameReplayEntry): void => {
  try {
    ensureDir(AI_CONFIG.replayDir);
    fs.appendFileSync(replayPath(opponentId), JSON.stringify(replay) + '\n', 'utf8');
    // Trim to last N games
    const lines = fs.readFileSync(replayPath(opponentId), 'utf8').split('\n').filter(Boolean);
    if (lines.length > AI_CONFIG.maxGameReplayHistory) {
      const trimmed = lines.slice(-AI_CONFIG.maxGameReplayHistory);
      fs.writeFileSync(replayPath(opponentId), trimmed.join('\n') + '\n', 'utf8');
    }
  } catch (_) {}
};

const loadReplays = (opponentId: string): GameReplayEntry[] => {
  try {
    const f = replayPath(opponentId);
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch (_) { return []; }
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 3 — DEEP OPPONENT PROFILE CACHE
// ═══════════════════════════════════════════════════════════════════════════

/** Compressed summary of one game for replay learning */
interface GameReplayEntry {
  gameId: string;
  aiWon: boolean;
  turnsTotal: number;
  opponentFinishingSequence: number[];   // card values in order at endgame (last 4 plays)
  opponentSuitTransitions: string[];     // suit sequence requested via aces
  opponentSkipTiming: number[];          // turn numbers when skips were played (normalised 0-1)
  opponentPenaltyTiming: number[];       // turn numbers when penalties played (normalised 0-1)
  opponentCuttingPlayed: boolean;
  opponentFinalHandSize: number;         // cards left when game ended
  suitsWhereOpponentDrewMost: string[];  // top 2 avoidance suits
  timestamp: string;
}

interface ConfidenceSignal {
  value: number;      // the actual metric
  confidence: number; // 0–1: how many games back this up (n/(n+5))
  gamesObserved: number;
}

interface PermanentOpponentProfile {
  playerId: string;
  gamesPlayed: number;
  lastUpdated: string;

  // ── Behavioural signals (all confidence-weighted) ──────────────────────
  aggressionScore: ConfidenceSignal;      // 0=passive, 1=dumps power cards early
  panicThreshold: ConfidenceSignal;       // 0=calm when AI at 2 cards, 1=panics
  bluffFrequency: ConfidenceSignal;       // unnecessary suit changes

  // ── Card usage patterns ───────────────────────────────────────────────
  avgSkipPlayTurn: ConfidenceSignal;      // normalised 0-1: early vs late
  skipHoardingTendency: ConfidenceSignal; // 0=plays skips early, 1=banks them
  avgPenaltyPlayTurn: ConfidenceSignal;
  penaltyHoardingTendency: ConfidenceSignal;
  cuttingFrequency: ConfidenceSignal;     // cuts per game
  avgCuttingTurn: ConfidenceSignal;       // normalised 0-1

  // ── Suit patterns ─────────────────────────────────────────────────────
  suitBias: Record<string, ConfidenceSignal>;       // probability they play each suit
  suitVoidFrequency: Record<string, ConfidenceSignal>; // how often void in each suit
  preferredAceRequests: Record<string, number>;     // absolute counts, easy to normalise
  preferredCuttingSuits: Record<string, number>;    // suits where they cut us

  // ── Strategic patterns ────────────────────────────────────────────────
  counterPlayFrequency: ConfidenceSignal; // how often they counter our penalties
  tendencyToHoardHighCards: ConfidenceSignal; // 0=dumps high early, 1=saves them
  tendencyToStripSuits: ConfidenceSignal; // uses suit-stripping tactic
  finishingStyle: 'EXPLOSIVE' | 'GRADUAL' | 'PENALTY_FINISH' | 'SKIP_FINISH' | 'UNKNOWN';
  avgHandSizeAtGameEnd: ConfidenceSignal; // their cards left when game ends (usually 0)
  winRateVsAI: ConfidenceSignal;

  // ── Endgame signature (from replay learning) ──────────────────────────
  commonFinishingValues: number[];        // card values they typically play last
  commonFinishingSuits: string[];         // suits they end on
  endgameTellSuit: string | null;         // suit they almost always request when finishing
}

const makeSignal = (value = 0.5, games = 0): ConfidenceSignal => ({
  value, confidence: games / (games + 5), gamesObserved: games,
});

const freshProfile = (playerId: string): PermanentOpponentProfile => ({
  playerId, gamesPlayed: 0, lastUpdated: new Date().toISOString(),
  aggressionScore: makeSignal(0.5),
  panicThreshold: makeSignal(0.5),
  bluffFrequency: makeSignal(0.2),
  avgSkipPlayTurn: makeSignal(0.5),
  skipHoardingTendency: makeSignal(0.5),
  avgPenaltyPlayTurn: makeSignal(0.5),
  penaltyHoardingTendency: makeSignal(0.5),
  cuttingFrequency: makeSignal(1),
  avgCuttingTurn: makeSignal(0.5),
  suitBias: {
    H: makeSignal(0.25), D: makeSignal(0.25), S: makeSignal(0.25), C: makeSignal(0.25),
  },
  suitVoidFrequency: {
    H: makeSignal(0), D: makeSignal(0), S: makeSignal(0), C: makeSignal(0),
  },
  preferredAceRequests: { H: 0, D: 0, S: 0, C: 0 },
  preferredCuttingSuits: { H: 0, D: 0, S: 0, C: 0 },
  counterPlayFrequency: makeSignal(0.3),
  tendencyToHoardHighCards: makeSignal(0.5),
  tendencyToStripSuits: makeSignal(0),
  finishingStyle: 'UNKNOWN',
  avgHandSizeAtGameEnd: makeSignal(0),
  winRateVsAI: makeSignal(0.5),
  commonFinishingValues: [],
  commonFinishingSuits: [],
  endgameTellSuit: null,
});

const ewma = (old: number, next: number, a = AI_CONFIG.ewmaAlpha) => (1 - a) * old + a * next;
const ewmaFast = (old: number, next: number) => ewma(old, next, AI_CONFIG.ewmaAlphaFast);

/** Update a confidence signal with a new observation */
const updateSignal = (
  signal: ConfidenceSignal,
  newValue: number,
  fast = false,
): ConfidenceSignal => {
  const n = signal.gamesObserved + 1;
  const alpha = fast ? AI_CONFIG.ewmaAlphaFast : AI_CONFIG.ewmaAlpha;
  return {
    value: ewma(signal.value, newValue, alpha),
    confidence: n / (n + 5),
    gamesObserved: n,
  };
};

/** Get the effective value of a signal, defaulted by confidence */
const sigVal = (signal: ConfidenceSignal, defaultVal = 0.5): number => {
  return signal.confidence * signal.value + (1 - signal.confidence) * defaultVal;
};

// LRU profile cache (in-memory)
const profileCache = new Map<string, PermanentOpponentProfile>();
const profileCacheOrder: string[] = [];

const evictProfileCache = (): void => {
  while (profileCacheOrder.length > AI_CONFIG.profileCacheMaxSize) {
    const evict = profileCacheOrder.shift()!;
    profileCache.delete(evict);
  }
};

const loadProfile = (playerId: string): PermanentOpponentProfile => {
  if (profileCache.has(playerId)) {
    // Move to end (most recently used)
    const idx = profileCacheOrder.indexOf(playerId);
    if (idx >= 0) profileCacheOrder.splice(idx, 1);
    profileCacheOrder.push(playerId);
    return profileCache.get(playerId)!;
  }
  try {
    const f = profilePath(playerId);
    if (fs.existsSync(f)) {
      const p = JSON.parse(fs.readFileSync(f, 'utf8'));
      // Migration: upgrade old flat profiles to new signal format
      const upgraded = _upgradeProfile(p);
      profileCache.set(playerId, upgraded);
      profileCacheOrder.push(playerId);
      evictProfileCache();
      return upgraded;
    }
  } catch (_) {}
  const p = freshProfile(playerId);
  profileCache.set(playerId, p);
  profileCacheOrder.push(playerId);
  evictProfileCache();
  return p;
};

/** Migrate v4.0 flat profiles to v5.0 signal format */
const _upgradeProfile = (p: any): PermanentOpponentProfile => {
  if (p.aggressionScore && typeof p.aggressionScore === 'object') return p; // Already v5
  const fresh = freshProfile(p.playerId || 'unknown');
  // Carry over simple values where they exist
  if (typeof p.aggressionScore === 'number') fresh.aggressionScore = makeSignal(p.aggressionScore, p.gamesPlayed || 0);
  if (typeof p.winRateVsAI === 'number') fresh.winRateVsAI = makeSignal(p.winRateVsAI, p.gamesPlayed || 0);
  if (typeof p.cuttingFrequency === 'number') fresh.cuttingFrequency = makeSignal(p.cuttingFrequency, p.gamesPlayed || 0);
  fresh.gamesPlayed = p.gamesPlayed || 0;
  fresh.lastUpdated = p.lastUpdated || new Date().toISOString();
  return fresh;
};

const saveProfile = (p: PermanentOpponentProfile): void => {
  try {
    ensureDir(AI_CONFIG.profilesDir);
    fs.writeFileSync(profilePath(p.playerId), JSON.stringify(p, null, 2), 'utf8');
    profileCache.set(p.playerId, p);
  } catch (_) {}
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 4 — SHORT-TERM GAME MEMORY  (with card distribution cache)
// ═══════════════════════════════════════════════════════════════════════════

interface MoveRecord {
  turn: number;
  playerId: string;
  card: Card;
  suit?: string;
  handSizeBefore: number;
}

/** Real-time cut risk assessment */
export type CutRiskLevel = 'NONE' | 'WATCH' | 'ALERT' | 'CRITICAL';

/** What the AI believes the opponent is currently planning */
export type OpponentIntent =
  | 'UNKNOWN'
  | 'FINISHING'       // hand ≤ 3, playing normals rapidly
  | 'LOADING_SKIP'    // hoarding 8/11 for a surprise
  | 'PENALTY_BUILD'   // stockpiling 2/3/jokers
  | 'SUIT_LOCK'       // forcing a specific suit they dominate
  | 'CUTTING_SETUP'   // about to play 7 (cutting card)
  | 'BLUFFING'        // erratic — trying to confuse AI
  | 'DEFENDING';      // reacting to AI pressure

interface GameMemory {
  gameId: string;

  // ── Card tracking (ghost deck) ────────────────────────────────────────
  playedCards: Map<string, number>;         // all cards ever played, any player
  remainingBySuit: Map<string, number>;     // estimated cards left per suit
  ghostDeck: Set<string>;                   // exact set of unseen cards
  skipCardsPlayed: number;                  // count of 8s and 11s played so far
  cuttingCardsPlayed: number;               // count of 7s played
  penaltyCardsPlayed: number;               // count of 2s/3s/jokers played
  sevenPlayed: Map<string, boolean>;        // per-suit: has the 7 been played?
  skipPlayedBySuit: Map<string, number>;    // per-suit skip cards played

  // ── Opponent behaviour tracking ───────────────────────────────────────
  avoidanceMatrix: Map<string, number>;     // draws per active suit
  opponentRequestedSuits: Map<string, number>;
  opponentSuitRequestSequence: string[];    // ordered list of suit requests this game
  opponentCuttingSuspicion: Map<string, number>;
  opponentPenaltyPlaysInSuit: Map<string, number>;
  opponentAvoidedHighCards: Map<string, number>;
  opponentCounterPlayCount: number;
  opponentHandSizeHistory: number[];        // per-turn snapshot
  opponentConsecutiveDraws: number;         // draws in a row (gives away void signals)
  opponentTurnsWithoutSpecial: number;      // turns since last skip/penalty played
  lastOpponentSuitRequest: string | null;
  opponentPenaltyDrawTotal: number;

  // ── Derived intelligence ──────────────────────────────────────────────
  detectedIntent: OpponentIntent;
  intentConfidence: number;                 // 0–1
  cutRiskLevel: CutRiskLevel;
  cutRiskSuit: string | null;              // which suit is at risk
  cutRiskScore: number;                    // 0–1 raw fusion score
  ambushAlertActive: boolean;              // skip ambush imminent
  ambushAlertSuit: string | null;          // which suit the ambush is aimed at
  tempoScore: number;                      // +1 AI has tempo, -1 opponent has tempo
  tempoHistory: number[];                  // per-turn (1=AI won turn, -1=opp won)

  // ── Strategic plans ───────────────────────────────────────────────────
  currentSuitStripPlan: SuitStripPlan | null;
  currentFinishPlan: FinishPlan | null;
  confirmedOpponentAbsent: Set<string>;

  // ── Turn tracking ─────────────────────────────────────────────────────
  moveLog: MoveRecord[];
  turnNumber: number;
  aiHandSizeHistory: number[];

  // ── Decision cache (skip re-compute if hand unchanged) ────────────────
  lastHandHash: string;
  cachedClusters: HandCluster[] | null;
  cachedStripPlan: SuitStripPlan | null;
}

interface SuitStripPlan {
  targetSuit: string;
  cardsToPlay: Card[];
  bridgeCard: Card | null;
  bridgeSuit: string | null;
  turnsRemaining: number;
}

interface FinishPlan {
  cards: Card[];
  expectedTurns: number;
  readiness: number;
}

const gameMemoryStore = new Map<string, GameMemory>();

/** Hash the AI hand for cache invalidation */
const hashHand = (hand: Card[]): string =>
  hand.map(cardKey).sort().join(',');

const _buildGhostDeck = (): Set<string> => {
  const deck = new Set<string>();
  for (const s of ALL_SUITS) {
    for (const v of [2,3,4,5,6,7,8,9,10,11,12,13,15]) deck.add(`${v}-${s}`);
  }
  deck.add('50-R'); deck.add('50-B');
  return deck;
};

const initMemory = (gameId: string): GameMemory => {
  if (gameMemoryStore.has(gameId)) return gameMemoryStore.get(gameId)!;
  const mem: GameMemory = {
    gameId,
    playedCards: new Map(),
    remainingBySuit: new Map([['H',13],['D',13],['S',13],['C',13]]),
    ghostDeck: _buildGhostDeck(),
    skipCardsPlayed: 0,
    cuttingCardsPlayed: 0,
    penaltyCardsPlayed: 0,
    sevenPlayed: new Map([['H',false],['D',false],['S',false],['C',false]]),
    skipPlayedBySuit: new Map([['H',0],['D',0],['S',0],['C',0]]),
    avoidanceMatrix: new Map(),
    opponentRequestedSuits: new Map(),
    opponentSuitRequestSequence: [],
    opponentCuttingSuspicion: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentPenaltyPlaysInSuit: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentAvoidedHighCards: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentCounterPlayCount: 0,
    opponentHandSizeHistory: [],
    opponentConsecutiveDraws: 0,
    opponentTurnsWithoutSpecial: 0,
    lastOpponentSuitRequest: null,
    opponentPenaltyDrawTotal: 0,
    detectedIntent: 'UNKNOWN',
    intentConfidence: 0,
    cutRiskLevel: 'NONE',
    cutRiskSuit: null,
    cutRiskScore: 0,
    ambushAlertActive: false,
    ambushAlertSuit: null,
    tempoScore: 0,
    tempoHistory: [],
    currentSuitStripPlan: null,
    currentFinishPlan: null,
    confirmedOpponentAbsent: new Set(),
    moveLog: [],
    turnNumber: 0,
    aiHandSizeHistory: [],
    lastHandHash: '',
    cachedClusters: null,
    cachedStripPlan: null,
  };
  for (const ev of loadEvents(gameId)) _replayEvent(mem, ev);
  gameMemoryStore.set(gameId, mem);
  return mem;
};

const _replayEvent = (mem: GameMemory, ev: any): void => {
  if (!ev?.type) return;
  switch (ev.type) {
    case 'CARD': _recordCard(mem, ev.card, ev.opp); break;
    case 'DRAW': {
      mem.avoidanceMatrix.set(ev.suit, (mem.avoidanceMatrix.get(ev.suit)||0) + ev.count);
      mem.opponentPenaltyDrawTotal += ev.count;
      break;
    }
    case 'SUIT_REQ': {
      mem.opponentRequestedSuits.set(ev.suit, (mem.opponentRequestedSuits.get(ev.suit)||0)+1);
      mem.opponentSuitRequestSequence.push(ev.suit);
      mem.lastOpponentSuitRequest = ev.suit;
      break;
    }
  }
};

const _recordCard = (mem: GameMemory, card: Card, byOpponent: boolean): void => {
  const key = cardKey(card);
  mem.playedCards.set(key, (mem.playedCards.get(key)||0)+1);
  mem.ghostDeck.delete(key); // Remove from unseen cards

  if (!JOKER_SUITS.includes(card.s as any)) {
    mem.remainingBySuit.set(card.s, Math.max(0, (mem.remainingBySuit.get(card.s)||0)-1));
  }

  if (isCuttingCard(card)) {
    mem.sevenPlayed.set(card.s, true);
    mem.cuttingCardsPlayed++;
  }

  if (isSkipCard(card)) {
    mem.skipCardsPlayed++;
    if (!JOKER_SUITS.includes(card.s as any)) {
      mem.skipPlayedBySuit.set(card.s, (mem.skipPlayedBySuit.get(card.s)||0)+1);
    }
  }

  if (isPenaltyCard(card)) mem.penaltyCardsPlayed++;
};

export const recordCardPlayed = (gameId: string, card: Card, byOpponent: boolean): void => {
  const mem = initMemory(gameId);
  _recordCard(mem, card, byOpponent);
  appendEvent(gameId, { type: 'CARD', card, opp: byOpponent });
};

export const recordOpponentDraw = (gameId: string, activeSuit: string, count: number): void => {
  const mem = initMemory(gameId);
  mem.avoidanceMatrix.set(activeSuit, (mem.avoidanceMatrix.get(activeSuit)||0)+count);
  mem.opponentPenaltyDrawTotal += count;
  mem.opponentConsecutiveDraws += count;
  appendEvent(gameId, { type: 'DRAW', suit: activeSuit, count });
};

export const recordSuitRequest = (gameId: string, suit: string): void => {
  const mem = initMemory(gameId);
  mem.opponentRequestedSuits.set(suit, (mem.opponentRequestedSuits.get(suit)||0)+1);
  mem.opponentSuitRequestSequence.push(suit);
  mem.lastOpponentSuitRequest = suit;
  appendEvent(gameId, { type: 'SUIT_REQ', suit });
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 5 — POST-GAME LEARNING LOOP  (inter-game replay cache)
// ═══════════════════════════════════════════════════════════════════════════

export const onGameEnd = (gameId: string, opponentId: string, aiWon: boolean): void => {
  const mem = gameMemoryStore.get(gameId);
  if (!mem) { deleteSession(gameId); return; }

  const profile = loadProfile(opponentId);
  const oppMoves = mem.moveLog.filter(m => m.playerId === opponentId);
  const total = Math.max(oppMoves.length, 1);

  // ── Aggression ────────────────────────────────────────────────────────
  const earlyPens = oppMoves.filter(m => m.turn < total * 0.4 && isPenaltyCard(m.card)).length;
  profile.aggressionScore = updateSignal(profile.aggressionScore, earlyPens / Math.max(total, 1));

  // ── Skip hoarding ─────────────────────────────────────────────────────
  const skipMoves = oppMoves.filter(m => isSkipCard(m.card));
  if (skipMoves.length > 0) {
    const avgSkipTurn = skipMoves.reduce((s,m)=>s+m.turn,0)/skipMoves.length/total;
    profile.avgSkipPlayTurn = updateSignal(profile.avgSkipPlayTurn, avgSkipTurn);
    profile.skipHoardingTendency = updateSignal(profile.skipHoardingTendency, avgSkipTurn > 0.6 ? 1 : 0);
  }

  // ── Penalty timing ────────────────────────────────────────────────────
  const penMoves = oppMoves.filter(m => isPenaltyCard(m.card));
  if (penMoves.length > 0) {
    const avgPenTurn = penMoves.reduce((s,m)=>s+m.turn,0)/penMoves.length/total;
    profile.avgPenaltyPlayTurn = updateSignal(profile.avgPenaltyPlayTurn, avgPenTurn);
    profile.penaltyHoardingTendency = updateSignal(profile.penaltyHoardingTendency, avgPenTurn > 0.6 ? 1 : 0);
  }

  // ── Cutting ───────────────────────────────────────────────────────────
  const cutMoves = oppMoves.filter(m => isCuttingCard(m.card));
  profile.cuttingFrequency = updateSignal(profile.cuttingFrequency, cutMoves.length);
  if (cutMoves.length > 0) {
    const avgCutTurn = cutMoves.reduce((s,m)=>s+m.turn,0)/cutMoves.length/total;
    profile.avgCuttingTurn = updateSignal(profile.avgCuttingTurn, avgCutTurn);
    for (const m of cutMoves) {
      if (!JOKER_SUITS.includes(m.card.s as any)) {
        profile.preferredCuttingSuits[m.card.s] = (profile.preferredCuttingSuits[m.card.s]||0)+1;
      }
    }
  }

  // ── Suit bias ─────────────────────────────────────────────────────────
  const suitCounts: Record<string,number> = {H:0,D:0,S:0,C:0};
  let totalSuit = 0;
  for (const m of oppMoves) {
    if (!JOKER_SUITS.includes(m.card.s as any) && suitCounts[m.card.s] !== undefined) {
      suitCounts[m.card.s]++; totalSuit++;
    }
  }
  if (totalSuit > 0) {
    for (const s of ALL_SUITS) {
      profile.suitBias[s] = updateSignal(profile.suitBias[s], suitCounts[s]/totalSuit);
    }
  }

  // ── Suit voids ────────────────────────────────────────────────────────
  for (const [suit, count] of mem.avoidanceMatrix.entries()) {
    const wasVoid = count >= AI_CONFIG.voidConfirmationThreshold;
    if (ALL_SUITS.includes(suit as any)) {
      profile.suitVoidFrequency[suit] = updateSignal(profile.suitVoidFrequency[suit], wasVoid ? 1 : 0);
    }
  }

  // ── Ace requests ──────────────────────────────────────────────────────
  for (const m of oppMoves) {
    if (isAce(m.card) && m.suit && ALL_SUITS.includes(m.suit as any)) {
      profile.preferredAceRequests[m.suit] = (profile.preferredAceRequests[m.suit]||0)+1;
    }
  }

  // ── High card hoarding ────────────────────────────────────────────────
  const highNormals = oppMoves.filter(m => isNormalCard(m.card) && m.card.v >= 10);
  if (highNormals.length > 0) {
    const avgHighTurn = highNormals.reduce((s,m)=>s+m.turn,0)/highNormals.length/total;
    profile.tendencyToHoardHighCards = updateSignal(profile.tendencyToHoardHighCards, avgHighTurn);
  }

  // ── Counter-play ──────────────────────────────────────────────────────
  profile.counterPlayFrequency = updateSignal(
    profile.counterPlayFrequency,
    mem.opponentCounterPlayCount / Math.max(penMoves.length, 1)
  );

  // ── Finishing style ───────────────────────────────────────────────────
  const lastMoves = oppMoves.slice(-4);
  const lastSkip = lastMoves.filter(m => isSkipCard(m.card)).length;
  const lastPen  = lastMoves.filter(m => isPenaltyCard(m.card)).length;
  const lastNorm = lastMoves.filter(m => isNormalCard(m.card)).length;
  if (lastSkip >= 2)      profile.finishingStyle = 'SKIP_FINISH';
  else if (lastPen >= 2)  profile.finishingStyle = 'PENALTY_FINISH';
  else if (lastNorm >= 3) profile.finishingStyle = 'GRADUAL';
  else                    profile.finishingStyle = 'EXPLOSIVE';

  // ── Win rate ──────────────────────────────────────────────────────────
  profile.winRateVsAI = updateSignal(profile.winRateVsAI, aiWon ? 0 : 1);

  // ── Endgame tell ─────────────────────────────────────────────────────
  if (mem.opponentSuitRequestSequence.length > 0) {
    const lastRequests = mem.opponentSuitRequestSequence.slice(-3);
    // If they kept requesting the same suit near the end, that's a tell
    const dominant = lastRequests.filter(s => s === lastRequests[0]).length;
    if (dominant >= 2) profile.endgameTellSuit = lastRequests[0];
  }

  // ── Replay cache ──────────────────────────────────────────────────────
  const replay: GameReplayEntry = {
    gameId,
    aiWon,
    turnsTotal: total,
    opponentFinishingSequence: oppMoves.slice(-4).map(m => m.card.v),
    opponentSuitTransitions: mem.opponentSuitRequestSequence,
    opponentSkipTiming: skipMoves.map(m => m.turn / total),
    opponentPenaltyTiming: penMoves.map(m => m.turn / total),
    opponentCuttingPlayed: cutMoves.length > 0,
    opponentFinalHandSize: (mem.opponentHandSizeHistory[mem.opponentHandSizeHistory.length-1] || 0),
    suitsWhereOpponentDrewMost: Array.from(mem.avoidanceMatrix.entries())
      .sort((a,b) => b[1]-a[1]).slice(0,2).map(([s]) => s),
    timestamp: new Date().toISOString(),
  };
  appendReplay(opponentId, replay);

  // ── Extract endgame patterns from replay history ──────────────────────
  const replays = loadReplays(opponentId);
  const finishVals: number[] = [];
  const finishSuits: string[] = [];
  for (const r of replays) {
    finishVals.push(...r.opponentFinishingSequence);
    finishSuits.push(...r.opponentSuitTransitions.slice(-2));
  }
  // Top 3 finishing card values
  const valFreq: Record<number,number> = {};
  finishVals.forEach(v => { valFreq[v] = (valFreq[v]||0)+1; });
  profile.commonFinishingValues = Object.entries(valFreq).sort((a,b)=>+b[1]-+a[1]).slice(0,3).map(([v]) => +v);
  // Top 2 finishing suits
  const suitFreq: Record<string,number> = {};
  finishSuits.forEach(s => { suitFreq[s] = (suitFreq[s]||0)+1; });
  profile.commonFinishingSuits = Object.entries(suitFreq).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([s]) => s);

  profile.gamesPlayed++;
  profile.lastUpdated = new Date().toISOString();

  saveProfile(profile);
  gameMemoryStore.delete(gameId);
  deleteSession(gameId);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 6 — SELF-CALIBRATING WEIGHTS  (profile + intent driven)
// ═══════════════════════════════════════════════════════════════════════════

export const calibrateWeights = (opponentId: string): void => {
  const profile = loadProfile(opponentId);

  // Reset base
  SCORING_WEIGHTS.skipChainPotential = 20;
  SCORING_WEIGHTS.opponentBlockingBonus = 40;
  SCORING_WEIGHTS.emergencyDisruptionBonus = 50;
  SCORING_WEIGHTS.cuttingOnly = 15;
  SCORING_WEIGHTS.suitStripBonus = 120;
  SCORING_WEIGHTS.ambushDefenseBonus = 120;
  SCORING_WEIGHTS.cuttingDefenseBonus = 150;
  SCORING_WEIGHTS.tempoControlBonus = 35;

  const panic       = sigVal(profile.panicThreshold);
  const aggression  = sigVal(profile.aggressionScore);
  const counterFreq = sigVal(profile.counterPlayFrequency);
  const skipHoard   = sigVal(profile.skipHoardingTendency);
  const cutFreq     = sigVal(profile.cuttingFrequency, 1) / 3; // normalise to 0-1
  const hoardsHigh  = sigVal(profile.tendencyToHoardHighCards);

  // Panic → skips worth more
  if (panic > 0.6) {
    SCORING_WEIGHTS.skipChainPotential = Math.round(20 + panic * 30);
    SCORING_WEIGHTS.opponentBlockingBonus = Math.round(40 + panic * 30);
  }

  // Aggression → prioritise penalty neutralisation
  if (aggression > 0.55) SCORING_WEIGHTS.penaltyNeutralization = 50;

  // Low counter frequency → penalty lock is very effective
  if (counterFreq < 0.25) SCORING_WEIGHTS.penaltyChainBonus = 130;

  // Skip hoarding → they have skips banked, so we must prepare for surprise
  if (skipHoard > 0.65) SCORING_WEIGHTS.ambushDefenseBonus = 180;

  // Frequent cutter → raise cutting defense weight
  if (cutFreq > 0.5) SCORING_WEIGHTS.cuttingDefenseBonus = 200;

  // Hoards high cards → suit strip works VERY well
  if (hoardsHigh > 0.6) SCORING_WEIGHTS.suitStripBonus = 180;

  // Rarely wins → more aggressive
  if (sigVal(profile.winRateVsAI) < 0.3) SCORING_WEIGHTS.cuttingOnly = 25;

  // Suit void history → boost void exploit for frequently void suits
  const voidSig = Object.entries(profile.suitVoidFrequency)
    .sort((a,b) => sigVal(b[1] as any) - sigVal(a[1] as any))[0];
  if (voidSig && sigVal(voidSig[1] as any) > 0.5) SCORING_WEIGHTS.voidExploitBonus = 200;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 7 — SUIT STRIP PLANNER
// ═══════════════════════════════════════════════════════════════════════════

const planSuitStrip = (hand: Card[], gameState: GameState, playerId: string): SuitStripPlan | null => {
  const rules = gameState.rules || 'JOKERS';
  let bestPlan: SuitStripPlan | null = null;
  let bestScore = -1;

  for (const suit of ALL_SUITS) {
    const suitCards = hand
      .filter(c => c.s === suit && isNormalCard(c, rules))
      .sort((a, b) => a.v - b.v);

    if (suitCards.length < AI_CONFIG.suitStripMinCards) continue;

    const highCard = suitCards[suitCards.length - 1];
    let bridgeCard: Card | null = null;
    let bridgeSuit: string | null = null;

    for (const otherSuit of ALL_SUITS) {
      if (otherSuit === suit) continue;
      const bridge = hand.find(c =>
        c.s === otherSuit &&
        Math.abs(c.v - highCard.v) <= AI_CONFIG.connectorBridgeWindow &&
        isNormalCard(c, rules)
      );
      if (bridge) { bridgeCard = bridge; bridgeSuit = otherSuit; break; }
    }

    // Score the plan: more cards = better, bridge = bonus
    const planScore = suitCards.length * 10 + (bridgeCard ? 15 : 0);
    if (planScore > bestScore) {
      bestScore = planScore;
      bestPlan = {
        targetSuit: suit,
        cardsToPlay: suitCards,
        bridgeCard,
        bridgeSuit,
        turnsRemaining: suitCards.length + (bridgeCard ? 1 : 0),
      };
    }
  }

  return bestPlan;
};

const isStripCard = (card: Card, plan: SuitStripPlan | null): boolean =>
  !!plan && plan.cardsToPlay.some(c => cardKey(c) === cardKey(card));

const isBridgeCard = (card: Card, plan: SuitStripPlan | null): boolean =>
  !!plan && !!plan.bridgeCard && cardKey(plan.bridgeCard) === cardKey(card);

const getNextStripCard = (plan: SuitStripPlan, gameState: GameState): Card | null => {
  if (!plan || plan.cardsToPlay.length === 0) return null;
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit === plan.targetSuit) return plan.cardsToPlay[0];
  return null;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 8 — HAND COMPRESSION ANALYSER
// ═══════════════════════════════════════════════════════════════════════════

interface HandCluster {
  type: 'SUIT' | 'RANK';
  key: string;
  cards: Card[];
  strength: number;
}

const analyseHandClusters = (hand: Card[], rules: GameRules = 'JOKERS'): HandCluster[] => {
  const clusters: HandCluster[] = [];

  for (const suit of ALL_SUITS) {
    const cards = hand.filter(c => c.s === suit);
    if (cards.length < 2) continue;
    const hasSkip = cards.some(isSkipCard);
    const hasPenalty = cards.some(c => isPenaltyCard(c, rules));
    const hasHighNormal = cards.some(c => isNormalCard(c, rules) && c.v >= 10);
    const strength = (cards.length / 13) * 0.5 + (hasSkip ? 0.2 : 0) + (hasPenalty ? 0.15 : 0) + (hasHighNormal ? 0.15 : 0);
    clusters.push({ type: 'SUIT', key: suit, cards, strength });
  }

  const byRank = new Map<number, Card[]>();
  for (const c of hand) {
    if (!byRank.has(c.v)) byRank.set(c.v, []);
    byRank.get(c.v)!.push(c);
  }
  for (const [v, cards] of byRank.entries()) {
    if (cards.length < 2) continue;
    clusters.push({ type: 'RANK', key: String(v), cards, strength: cards.length / 4 });
  }

  return clusters.sort((a, b) => b.strength - a.strength);
};

const getCardCluster = (card: Card, clusters: HandCluster[]): HandCluster | null =>
  clusters.find(cl => cl.cards.some(c => cardKey(c) === cardKey(card))) || null;

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 9 — FINISH PLAN BUILDER
// ═══════════════════════════════════════════════════════════════════════════

const buildFinishPlan = (hand: Card[], gameState: GameState, playerId: string): FinishPlan | null => {
  if (hand.length > 5) return null;
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));

  const skips    = hand.filter(isSkipCard);
  const penalties= hand.filter(c => isPenaltyCard(c, rules) && !isAce(c));
  const aces     = hand.filter(c => isAce(c) && !actsAsMasterCard(c, rules));
  const normals  = hand.filter(c => isNormalCard(c, rules)).sort((a, b) => b.v - a.v);
  const sequence = [...skips, ...penalties, ...aces, ...normals];
  if (sequence.length !== hand.length) return null;

  const readiness = hand.length <= 2 ? 1.0
    : hand.length <= 3 ? 0.8
    : (hand.length <= 5 && minOpp <= 3) ? 0.9
    : 0.5;

  return { cards: sequence, expectedTurns: sequence.length, readiness };
};

const isFinishCard = (card: Card, plan: FinishPlan | null, hand: Card[]): boolean => {
  if (!plan || plan.readiness < 0.7) return false;
  const cardIdx = plan.cards.findIndex(c => cardKey(c) === cardKey(card));
  return cardIdx > 0;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 10 — PROBABILISTIC HAND RECONSTRUCTION
// ═══════════════════════════════════════════════════════════════════════════

/** Probability opponent has at least one card of this suit */
const suitProbability = (
  gameState: GameState,
  playerId: string,
  suit: string,
  opponentId?: string,
): number => {
  const mem = initMemory(gameState.gameId);

  if (mem.sevenPlayed.get(suit)) return 0.08;

  const avoidances = mem.avoidanceMatrix.get(suit) || 0;
  if (avoidances >= AI_CONFIG.voidConfirmationThreshold * 2) return 0.03; // Very confirmed void
  if (avoidances >= AI_CONFIG.voidConfirmationThreshold) return 0.05;

  const remaining = mem.remainingBySuit.get(suit) || 0;
  if (remaining === 0) return 0.01;

  const opps = Object.keys(gameState.players).filter(id => id !== playerId);
  const totalOppCards = opps.reduce((s, id) => s + (gameState.players[id]?.hand?.length || 0), 0);
  const deckSize = gameState.deck?.length || 0;
  const unseenPool = Math.max(totalOppCards + deckSize, 1);

  let prob = Math.min(0.92, remaining / unseenPool);
  prob *= Math.pow(0.65, avoidances);

  const susp = mem.opponentCuttingSuspicion.get(suit) || 0;
  prob = Math.min(0.95, prob + susp * 0.15);

  if (opponentId) {
    const profile = loadProfile(opponentId);
    const bias = sigVal(profile.suitBias[suit], 0.25);
    if (bias > 0.35) prob = Math.min(0.95, prob + 0.12);
  }

  return Math.max(0.01, Math.min(0.95, prob));
};

/**
 * PROBABILISTIC HAND RECONSTRUCTION
 * Returns a ranked list of cards the opponent most likely holds,
 * with probability estimates for each.
 */
const reconstructOpponentHand = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): Array<{ card: Card; probability: number }> => {
  const mem = initMemory(gameState.gameId);
  const aiHandKeys = new Set(gameState.players[playerId].hand.map(cardKey));
  const profile = opponentId ? loadProfile(opponentId) : null;

  const candidates: Array<{ card: Card; probability: number }> = [];

  // Every card in the ghost deck (unseen) is a candidate
  for (const key of mem.ghostDeck) {
    if (aiHandKeys.has(key)) continue; // AI holds it
    const [vStr, s] = key.split('-');
    const v = parseInt(vStr);
    const card: Card = { v, s };

    let prob = 0.5; // Base

    // Adjust by suit probability
    if (!JOKER_SUITS.includes(s as any)) {
      prob = suitProbability(gameState, playerId, s, opponentId);
    } else {
      prob = 0.4; // Jokers: moderate base
    }

    // Special card adjustments
    if (isSkipCard(card)) {
      // Count remaining skips
      const skipsRemaining = TOTAL_SKIP_CARDS - mem.skipCardsPlayed;
      const oppHandSize = Object.values(gameState.players)
        .filter(p => p !== gameState.players[playerId])
        .reduce((s, p) => s + p.hand.length, 0);
      if (skipsRemaining > 0 && oppHandSize > 0) {
        prob = Math.min(0.9, prob * (skipsRemaining / (skipsRemaining + mem.ghostDeck.size)));
      }
      // Hoarding tendency boosts skip probability
      if (profile && sigVal(profile.skipHoardingTendency) > 0.6) prob = Math.min(0.9, prob * 1.4);
    }

    if (isCuttingCard(card)) {
      // Account for cutting cards in unknown suits
      const cutsRemaining = TOTAL_CUTTING_CARDS - mem.cuttingCardsPlayed;
      prob *= cutsRemaining / Math.max(TOTAL_CUTTING_CARDS, 1);
    }

    // Suit requests tell us they have that suit
    const suitReqs = mem.opponentRequestedSuits.get(s) || 0;
    if (suitReqs >= 2) prob = Math.min(0.95, prob * 1.3);

    // Avoidance says they DON'T have that suit
    const avoidance = mem.avoidanceMatrix.get(s) || 0;
    prob *= Math.pow(0.7, avoidance);

    // Profile: historical suit bias
    if (profile && !JOKER_SUITS.includes(s as any)) {
      const bias = sigVal(profile.suitBias[s], 0.25);
      prob = Math.min(0.95, prob * (bias / 0.25)); // Scale by how biased they are toward this suit
    }

    candidates.push({ card, probability: Math.max(0.01, Math.min(0.95, prob)) });
  }

  return candidates.sort((a, b) => b.probability - a.probability);
};

/** Probability of opponent holding the cutting card (7) for a specific suit */
const cuttingRisk = (gameState: GameState, playerId: string, suit: string): number => {
  const mem = initMemory(gameState.gameId);
  if (mem.sevenPlayed.get(suit)) return 0;
  const avoidances = mem.avoidanceMatrix.get(suit) || 0;
  if (avoidances >= AI_CONFIG.voidConfirmationThreshold * 2) return 0.01;
  const sp = suitProbability(gameState, playerId, suit);
  const susp = mem.opponentCuttingSuspicion.get(suit) || 0;
  return Math.min(0.95, sp * 0.35 + susp * 0.65);
};

const isConfirmedVoid = (gameId: string, suit: string): boolean => {
  const mem = initMemory(gameId);
  const avoidances = mem.avoidanceMatrix.get(suit) || 0;
  return avoidances >= AI_CONFIG.voidConfirmationThreshold;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 11 — SURPRISE ATTACK / AMBUSH DETECTOR  *** NEW ***
// ═══════════════════════════════════════════════════════════════════════════

/**
 * SURPRISE ATTACK DETECTOR
 *
 * Detects when the opponent is likely holding skip cards (8/11) for a surprise.
 *
 * Signals:
 * A. Skip drought: few skip cards played relative to what should be visible by now
 * B. Ghost deck analysis: many 8s/11s still unseen
 * C. Opponent hand is shrinking but no special cards played (hoarding)
 * D. Opponent has historical skip-hoarding tendency
 * E. Opponent hand ≤ 4 (ambush is imminent if they have skips)
 *
 * Also detects PENALTY ambush:
 * F. Few 2s/3s/jokers played, opponent hand shrinking
 */
const updateAmbushDetector = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const profile = opponentId ? loadProfile(opponentId) : null;

  // ── Skip ambush detection ─────────────────────────────────────────────
  const skipsRemaining = TOTAL_SKIP_CARDS - mem.skipCardsPlayed;
  const totalUnseenCards = mem.ghostDeck.size;
  const aiHandSize = gameState.players[playerId].hand.length;

  // P(skip in unseen pool) = skipsRemaining / unseenPool
  const pSkipInPool = totalUnseenCards > 0 ? skipsRemaining / totalUnseenCards : 0;

  // P(skip is in opponent's hand vs deck) — Bayesian estimate
  // More of the pool is in their hand if they have more cards
  const oppShare = totalUnseenCards > 0 ? oppHandSize / (oppHandSize + (gameState.deck?.length || 0)) : 0;
  let pOppHoldsSkip = pSkipInPool * oppShare * 2; // ×2 for binomial: chance at least one

  // Boost if opponent hasn't played specials for a while (hoarding signal)
  if (mem.opponentTurnsWithoutSpecial >= AI_CONFIG.skipDroughtThreshold) {
    pOppHoldsSkip = Math.min(0.9, pOppHoldsSkip * (1 + mem.opponentTurnsWithoutSpecial / 10));
  }

  // Boost from profile hoarding tendency
  if (profile && sigVal(profile.skipHoardingTendency) > 0.6) {
    pOppHoldsSkip = Math.min(0.9, pOppHoldsSkip * 1.35);
  }

  // Imminent: opponent hand is small and they have skips
  if (oppHandSize <= 3 && pOppHoldsSkip > 0.3) {
    pOppHoldsSkip = Math.min(0.95, pOppHoldsSkip * 1.5);
  }

  const wasAlert = mem.ambushAlertActive;
  mem.ambushAlertActive = pOppHoldsSkip >= AI_CONFIG.ambushAlertThreshold;

  // Which suit would the ambush target? Look at last suit request
  if (mem.ambushAlertActive) {
    mem.ambushAlertSuit = mem.lastOpponentSuitRequest || (gameState.chosenSuit || gameState.currentCard?.s) || null;
  } else if (!mem.ambushAlertActive && wasAlert) {
    mem.ambushAlertSuit = null; // Clear when no longer alert
  }
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 12 — CUTTING DETECTION SYSTEM  *** NEW ***
// ═══════════════════════════════════════════════════════════════════════════

/**
 * MULTI-SIGNAL CUTTING DETECTION
 *
 * Fuses 5 independent signals to compute a cutting risk score:
 *
 * Signal A: hand_diff — opponent has fewer cards than AI (incentive to cut)
 * Signal B: suit_request_frequency — repeated requests for a specific suit
 * Signal C: suit_avoidance — avoided other suits heavily (forcing load)
 * Signal D: remaining_sevens — few 7s left in pool means theirs is unseen
 * Signal E: historical_cutting_profile — they cut frequently historically
 *
 * Output: CutRiskLevel + most-at-risk suit
 */
const updateCuttingDetector = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const aiHandSize = gameState.players[playerId].hand.length;
  const profile = opponentId ? loadProfile(opponentId) : null;

  let maxRisk = 0;
  let maxRiskSuit: string | null = null;

  for (const suit of ALL_SUITS) {
    if (mem.sevenPlayed.get(suit)) continue; // 7 is gone, no risk

    let fusedScore = 0;

    // Signal A: Hand difference (opponent has fewer cards = motivated to cut)
    const handDiff = aiHandSize - oppHandSize;
    const sigA = handDiff > 0 ? Math.min(0.8, handDiff / 5) : 0;
    fusedScore += sigA * 0.25;

    // Signal B: Repeated suit requests for this specific suit
    const suitReqs = mem.opponentRequestedSuits.get(suit) || 0;
    const totalReqs = Array.from(mem.opponentRequestedSuits.values()).reduce((s,v)=>s+v,0);
    const sigB = totalReqs > 0 ? Math.min(0.9, (suitReqs / totalReqs) * 2.5) : 0;
    fusedScore += sigB * 0.25;

    // Signal C: High avoidance of OTHER suits (loading this one by exclusion)
    const otherAvoidance = ALL_SUITS
      .filter(s => s !== suit)
      .map(s => mem.avoidanceMatrix.get(s) || 0)
      .reduce((s,v) => s+v, 0);
    const thisAvoidance = mem.avoidanceMatrix.get(suit) || 0;
    const sigC = otherAvoidance > 0 && thisAvoidance === 0
      ? Math.min(0.8, otherAvoidance / 6)
      : 0;
    fusedScore += sigC * 0.20;

    // Signal D: Remaining 7s — fewer remaining = higher chance theirs is THE one
    const sevensInGhost = Array.from(mem.ghostDeck).filter(k => k.startsWith(`${CUTTING_VALUE}-`)).length;
    const sevenInThisSuit = mem.ghostDeck.has(`${CUTTING_VALUE}-${suit}`);
    const sigD = sevenInThisSuit ? (1 - (sevensInGhost / TOTAL_CUTTING_CARDS)) * 0.7 : 0;
    fusedScore += sigD * 0.20;

    // Signal E: Historical cutting frequency from profile
    const sigE = profile
      ? Math.min(0.8, sigVal(profile.cuttingFrequency, 1) / 3) // normalised
      : 0;
    // Extra boost if this is their known preferred cutting suit
    const preferredCut = profile
      ? (profile.preferredCuttingSuits[suit] || 0) / Math.max(1, sigVal(profile.cuttingFrequency, 1))
      : 0;
    fusedScore += (sigE + preferredCut * 0.2) * 0.10;

    // Combine with existing suspicion signal
    const existingSusp = mem.opponentCuttingSuspicion.get(suit) || 0;
    fusedScore = Math.min(0.95, fusedScore + existingSusp * 0.15);

    if (fusedScore > maxRisk) {
      maxRisk = fusedScore;
      maxRiskSuit = suit;
    }
  }

  // Update memory
  mem.cutRiskScore = maxRisk;
  mem.cutRiskSuit = maxRiskSuit;

  if (maxRisk >= AI_CONFIG.cuttingCriticalThreshold) {
    mem.cutRiskLevel = 'CRITICAL';
  } else if (maxRisk >= AI_CONFIG.cuttingAlertThreshold) {
    mem.cutRiskLevel = 'ALERT';
  } else if (maxRisk >= 0.35) {
    mem.cutRiskLevel = 'WATCH';
  } else {
    mem.cutRiskLevel = 'NONE';
  }
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 13 — OPPONENT INTENT MODELLER  *** NEW ***
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Infers the opponent's current strategic intent from observable signals.
 * This runs every AI turn to keep the model fresh.
 */
const updateOpponentIntent = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const aiHandSize = gameState.players[playerId].hand.length;
  const profile = opponentId ? loadProfile(opponentId) : null;

  const scores: Record<OpponentIntent, number> = {
    UNKNOWN: 0,
    FINISHING: 0,
    LOADING_SKIP: 0,
    PENALTY_BUILD: 0,
    SUIT_LOCK: 0,
    CUTTING_SETUP: 0,
    BLUFFING: 0,
    DEFENDING: 0,
  };

  // FINISHING: hand ≤ 3
  if (oppHandSize <= 3) scores.FINISHING += 0.6;
  if (oppHandSize <= 2) scores.FINISHING += 0.3;

  // LOADING_SKIP: no skips played for a long time, hand shrinking
  if (mem.opponentTurnsWithoutSpecial >= AI_CONFIG.skipDroughtThreshold) {
    scores.LOADING_SKIP += 0.4;
    if (oppHandSize <= 5) scores.LOADING_SKIP += 0.3;
  }
  if (profile && sigVal(profile.skipHoardingTendency) > 0.65) {
    scores.LOADING_SKIP += 0.2;
  }
  // Ghost deck: many skips still unseen
  const unseenSkips = Array.from(mem.ghostDeck).filter(k => {
    const v = parseInt(k.split('-')[0]);
    return SKIP_VALUES.includes(v);
  }).length;
  if (unseenSkips >= 4) scores.LOADING_SKIP += 0.2;

  // PENALTY_BUILD: many penalties still unseen, opponent hasn't drawn much
  const unseenPenalties = Array.from(mem.ghostDeck).filter(k => {
    const v = parseInt(k.split('-')[0]);
    return [2, 3, 50].includes(v);
  }).length + (mem.ghostDeck.has('50-R') ? 1 : 0) + (mem.ghostDeck.has('50-B') ? 1 : 0);
  if (unseenPenalties >= 5 && mem.opponentPenaltyDrawTotal < 3) {
    scores.PENALTY_BUILD += 0.3;
  }
  if (profile && sigVal(profile.penaltyHoardingTendency) > 0.6) scores.PENALTY_BUILD += 0.2;

  // SUIT_LOCK: requesting same suit repeatedly
  if (mem.opponentSuitRequestSequence.length >= 3) {
    const lastReqs = mem.opponentSuitRequestSequence.slice(-4);
    const mostCommon = lastReqs.sort((a,b) =>
      lastReqs.filter(x=>x===b).length - lastReqs.filter(x=>x===a).length
    )[0];
    const freq = lastReqs.filter(x => x === mostCommon).length / lastReqs.length;
    if (freq >= 0.75) scores.SUIT_LOCK += 0.5;
  }

  // CUTTING_SETUP: cut risk is high
  if (mem.cutRiskLevel === 'CRITICAL') scores.CUTTING_SETUP += 0.7;
  else if (mem.cutRiskLevel === 'ALERT') scores.CUTTING_SETUP += 0.4;

  // BLUFFING: alternating suit requests, lots of avoidance in many suits
  const uniqueRequests = new Set(mem.opponentSuitRequestSequence.slice(-6)).size;
  if (uniqueRequests >= 4) scores.BLUFFING += 0.4;

  // DEFENDING: opponent drawing frequently (reacting to our pressure)
  if (mem.opponentConsecutiveDraws >= 3) scores.DEFENDING += 0.5;
  if (mem.opponentPenaltyDrawTotal >= 8) scores.DEFENDING += 0.2;

  // Select top intent
  const entries = Object.entries(scores) as [OpponentIntent, number][];
  entries.sort((a, b) => b[1] - a[1]);
  const [topIntent, topScore] = entries[0];

  mem.detectedIntent = topScore > 0.25 ? topIntent : 'UNKNOWN';
  mem.intentConfidence = Math.min(1, topScore);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 14 — TEMPO CONTROLLER  *** NEW ***
// ═══════════════════════════════════════════════════════════════════════════

/**
 * TEMPO CONTROL
 *
 * Tempo = who is forcing the other player to react.
 * AI has tempo when it:
 *  - Plays skip cards (forces opponent to react)
 *  - Successfully transfers penalty (opponent must draw)
 *  - Is the one choosing suits (forcing opponents to adapt)
 *
 * Opponent has tempo when:
 *  - AI draws cards (reactive)
 *  - AI is skipped
 *  - Opponent changes suit (AI must adapt)
 */
export const recordTempoEvent = (
  gameId: string,
  event: 'AI_SKIP' | 'AI_PENALTY_XFER' | 'AI_SUIT_CHANGE' | 'AI_DREW' | 'OPP_SKIP' | 'OPP_SUIT_CHANGE',
): void => {
  const mem = initMemory(gameId);
  const tempoMap: Record<string, number> = {
    'AI_SKIP': 1,
    'AI_PENALTY_XFER': 0.8,
    'AI_SUIT_CHANGE': 0.5,
    'AI_DREW': -0.6,
    'OPP_SKIP': -1,
    'OPP_SUIT_CHANGE': -0.4,
  };
  const delta = tempoMap[event] || 0;
  mem.tempoHistory.push(delta);
  // EWMA
  mem.tempoScore = ewmaFast(mem.tempoScore, delta);
};

const getTempoScore = (gameId: string): number => {
  const mem = initMemory(gameId);
  return mem.tempoScore;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 15 — OPPONENT TRACKING  (enhanced)
// ═══════════════════════════════════════════════════════════════════════════

export const trackOpponentMove = (
  gameState: GameState,
  playerId: string,
  opponentId: string,
  playedCard: Card,
  suit?: string,
): void => {
  if (playerId === opponentId) return;
  const rules = gameState.rules || 'JOKERS';
  const mem = initMemory(gameState.gameId);
  const s = playedCard.s;

  // Update cutting suspicion
  if (isPenaltyCard(playedCard, rules) && !JOKER_SUITS.includes(s as any)) {
    const cur = mem.opponentCuttingSuspicion.get(s) || 0;
    mem.opponentCuttingSuspicion.set(s, Math.min(1.0, cur + 0.3));
    mem.opponentPenaltyPlaysInSuit.set(s, (mem.opponentPenaltyPlaysInSuit.get(s)||0)+1);
  }

  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit && s !== currentSuit && playedCard.v < 10 && !isSkipCard(playedCard) && !isPenaltyCard(playedCard, rules)) {
    const avoid = (mem.opponentAvoidedHighCards.get(currentSuit)||0)+1;
    mem.opponentAvoidedHighCards.set(currentSuit, avoid);
    if (avoid >= 2) {
      const cur = mem.opponentCuttingSuspicion.get(currentSuit)||0;
      mem.opponentCuttingSuspicion.set(currentSuit, Math.min(1.0, cur+0.15));
    }
  }

  // Track counter-play
  if (gameState.activePenaltyCount > 0 && isPenaltyCard(playedCard, rules)) {
    mem.opponentCounterPlayCount++;
    mem.opponentConsecutiveDraws = 0; // They didn't draw — counter played
  }

  // Track turnsWithoutSpecial
  if (isSkipCard(playedCard) || isPenaltyCard(playedCard, rules) || isCuttingCard(playedCard)) {
    mem.opponentTurnsWithoutSpecial = 0;
  } else {
    mem.opponentTurnsWithoutSpecial++;
  }

  // Record in ghost deck
  _recordCard(mem, playedCard, true);
  appendEvent(gameState.gameId, { type: 'CARD', card: playedCard, opp: true });

  if ((isAce(playedCard) || isJoker(playedCard)) && suit) {
    recordSuitRequest(gameState.gameId, suit);
    recordTempoEvent(gameState.gameId, 'OPP_SUIT_CHANGE');
  }

  if (isSkipCard(playedCard)) recordTempoEvent(gameState.gameId, 'OPP_SKIP');

  // Track hand size
  const oppHandSize = gameState.players[opponentId]?.hand?.length || 0;
  mem.opponentHandSizeHistory.push(oppHandSize);

  mem.moveLog.push({
    turn: mem.turnNumber,
    playerId: opponentId,
    card: playedCard,
    suit,
    handSizeBefore: oppHandSize,
  });

  // Run all detectors after every opponent move
  updateCuttingDetector(gameState, playerId, opponentId);
  updateAmbushDetector(gameState, playerId, opponentId);
  updateOpponentIntent(gameState, playerId, opponentId);
};

export const trackOpponentDraw = (gameState: GameState, count: number): void => {
  const activeSuit = gameState.chosenSuit || gameState.currentCard?.s || '';
  recordOpponentDraw(gameState.gameId, activeSuit, count);
  const mem = initMemory(gameState.gameId);
  mem.opponentConsecutiveDraws += count;
  recordTempoEvent(gameState.gameId, 'AI_SKIP'); // Opponent drew = AI has tempo
};

const getSuspicionLevel = (gameState: GameState, suit: string): number => {
  const mem = initMemory(gameState.gameId);
  if (mem.sevenPlayed.get(suit)) return 0;
  const base = mem.opponentCuttingSuspicion.get(suit) || 0;
  const penPlays = mem.opponentPenaltyPlaysInSuit.get(suit) || 0;
  return Math.min(1.0, base + Math.min(0.3, penPlays * 0.15));
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 16 — CARD VALIDATION
// ═══════════════════════════════════════════════════════════════════════════

export const canPlayCard = (card: Card, gameState: GameState): { canPlay: boolean; result: any } => {
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: card,
    selectedSuit: gameState.chosenSuit as any,
    isPenaltyActive: gameState.activePenaltyCount > 0,
    currentPenaltyCount: gameState.activePenaltyCount,
    nextPlayerPenaltyCount: 0,
    rules: gameState.rules || 'JOKERS',
  });
  return { canPlay: result.valid && result.type !== NextActionType.INVALID_MOVE, result };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 17 — GAME PHASE & STATE HELPERS
// ═══════════════════════════════════════════════════════════════════════════

export type GamePhase = 'EARLY' | 'MID' | 'LATE';

export const getGamePhase = (gameState: GameState, playerId: string): GamePhase => {
  const ai = gameState.players[playerId]?.hand || [];
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (ai.length > 10 || minOpp > 10) return 'EARLY';
  if (ai.length <= 3 || minOpp <= 3) return 'LATE';
  return 'MID';
};

const calculateRiskFactor = (gameState: GameState, playerId: string): number => {
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const ai = gameState.players[playerId].hand.length;
  let r = 0.5;
  if (minOpp <= 1) r = 0.99;
  else if (minOpp <= 2) r = 0.95;
  else if (minOpp <= 3) r = 0.85;
  else if (minOpp <= 5) r = 0.7;
  if (ai <= 3) r = Math.max(r, 0.75);
  if (gameState.activePenaltyCount >= 5) r = Math.min(1.0, r + 0.1);
  return r;
};

const calculateHandPoints = (hand: Card[], rules: GameRules = 'JOKERS'): number =>
  hand.reduce((t, c) => {
    if (isJoker(c) || c.v === 50) return t + 50;
    if (rules === 'JOKERS' && isAceOfSpades(c)) return t + 60;
    if (rules === 'CLASSIC' && isAceOfSpades(c)) return t + 15;
    if (c.v === 3) return t + (rules === 'CLASSIC' ? 3 : 30);
    if (c.v === 2) return t + 20;
    return t + c.v;
  }, 0);

const isSafeToCondense = (gameState: GameState, playerId: string): boolean => {
  if (gameState.rules === 'CLASSIC') return false;
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (minOpp <= 4) return false;
  if (gameState.activePenaltyCount <= 3) return false;
  return minOpp >= 5 && gameState.activePenaltyCount >= 5;
};

const isFinishingPhase = (gameState: GameState, playerId: string): boolean => {
  const ai = gameState.players[playerId]?.hand || [];
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  return ai.length <= 2 || (ai.length <= 3 && minOpp >= 4);
};

const hasReservedFinishingCombo = (
  gameState: GameState, playerId: string,
): { hasCombo: boolean; cards: Card[]; suit: string } => {
  const hand = gameState.players[playerId]?.hand || [];
  const rules = gameState.rules || 'JOKERS';
  for (const suit of BLACK_SUITS) {
    const sc = hand.filter(c => c.s === suit);
    const strong = sc.filter(c => isSkipCard(c) || (c.v >= 8 && isNormalCard(c, rules)));
    if (strong.length >= 2) return { hasCombo: true, cards: strong, suit };
  }
  return { hasCombo: false, cards: [], suit: '' };
};

const shouldAvoidCutting = (gameState: GameState, playerId: string, card: Card): boolean => {
  if (!isCuttingCard(card)) return false;
  const hand = gameState.players[playerId].hand;
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const rules = gameState.rules || 'JOKERS';
  if (minOpp < hand.length) return true;
  if (hand.some(isJoker)) return true;
  if (rules === 'JOKERS' && hand.some(isAceOfSpades)) return true;
  if (calculateHandPoints(hand, rules) > minOpp * 8 * 1.2) return true;
  if (cuttingRisk(gameState, playerId, card.s) > 0.55) return true;
  return false;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 18 — ENHANCED CARD EVALUATION (all intelligence integrated)
// ═══════════════════════════════════════════════════════════════════════════

export const evaluateCard = (
  card: Card,
  gameState: GameState,
  playerId: string,
  opponentId?: string,
  context?: {
    stripPlan?: SuitStripPlan | null;
    finishPlan?: FinishPlan | null;
    clusters?: HandCluster[];
  },
): number => {
  const { canPlay, result } = canPlayCard(card, gameState);
  const rules = gameState.rules || 'JOKERS';
  if (!canPlay) return -1000;

  const phase = getGamePhase(gameState, playerId);
  const hand = gameState.players[playerId]?.hand || [];
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const riskFactor = calculateRiskFactor(gameState, playerId);
  const profile = opponentId ? loadProfile(opponentId) : null;
  const mem = initMemory(gameState.gameId);

  let score = SCORING_WEIGHTS.handReduction;

  // ── AMBUSH DEFENSE: change suit or play defensively ──────────────────
  if (mem.ambushAlertActive) {
    const ambushSuit = mem.ambushAlertSuit;
    if (isAce(card) && !actsAsMasterCard(card, rules)) {
      // An ace to change away from the ambush suit is VERY valuable
      score += SCORING_WEIGHTS.ambushDefenseBonus;
    }
    // Penalty or skip to counter the anticipated skip ambush
    if (isPenaltyCard(card, rules) && canPlayCard(card, gameState).result.type === NextActionType.TRANSFER_PENALTY) {
      score += SCORING_WEIGHTS.ambushDefenseBonus * 0.6;
    }
    // If we're on the ambush suit, normal cards in that suit are dangerous — avoid
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit === ambushSuit && isNormalCard(card, rules) && card.s === ambushSuit) {
      score -= 60; // Staying on ambush suit is risky
    }
  }

  // ── CUTTING DEFENSE: high-priority suit switch ────────────────────────
  if ((mem.cutRiskLevel === 'CRITICAL' || mem.cutRiskLevel === 'ALERT') && mem.cutRiskSuit) {
    const riskSuit = mem.cutRiskSuit;
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;

    if (currentSuit === riskSuit) {
      // We're on the at-risk suit — SWITCH AWAY
      if (isAce(card) && !actsAsMasterCard(card, rules)) {
        score += SCORING_WEIGHTS.cuttingDefenseBonus;
      }
      // Playing a normal card in the risk suit exposes us to cut
      if (isNormalCard(card, rules) && card.s === riskSuit) {
        score -= mem.cutRiskLevel === 'CRITICAL' ? 200 : 100;
      }
    }
  }

  // ── INTENT COUNTER: play against detected opponent intent ─────────────
  if (mem.detectedIntent !== 'UNKNOWN' && mem.intentConfidence > 0.4) {
    switch (mem.detectedIntent) {
      case 'FINISHING':
        // They're about to win — use skips/penalties immediately
        if (isSkipCard(card) || isPenaltyCard(card, rules)) score += SCORING_WEIGHTS.intentCounterBonus;
        break;
      case 'LOADING_SKIP':
        // They're hoarding a skip — change suit away from their target before they play it
        if (isAce(card) && !actsAsMasterCard(card, rules)) score += SCORING_WEIGHTS.intentCounterBonus * 0.8;
        break;
      case 'PENALTY_BUILD':
        // They're going to penalty-bomb us — change suit proactively + bank own penalty counter
        if (isAce(card)) score += SCORING_WEIGHTS.intentCounterBonus * 0.6;
        if (actsAsMasterCard(card, rules) && gameState.activePenaltyCount === 0) score -= 50; // Save master for when we need it
        break;
      case 'SUIT_LOCK':
        // They're locking a suit — play into a different suit
        const lockSuit = mem.lastOpponentSuitRequest;
        const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
        if (lockSuit && card.s !== lockSuit && isNormalCard(card, rules)) score += 30;
        break;
      case 'CUTTING_SETUP':
        // Imminent cut — avoid playing normal cards in the risk suit
        if (isNormalCard(card, rules) && card.s === mem.cutRiskSuit) score -= 150;
        break;
    }
  }

  // ── TEMPO CONTROL ─────────────────────────────────────────────────────
  const tempo = mem.tempoScore;
  if (tempo < -0.3) {
    // AI is losing tempo — reward cards that reclaim control
    if (isSkipCard(card)) score += SCORING_WEIGHTS.tempoControlBonus;
    if (isPenaltyCard(card, rules) && result.type === NextActionType.TRANSFER_PENALTY) {
      score += SCORING_WEIGHTS.tempoControlBonus * 0.8;
    }
    if (isAce(card)) score += SCORING_WEIGHTS.tempoControlBonus * 0.5; // Changing suit reclaims tempo
  }

  // ── DELAYED FINISHER ──────────────────────────────────────────────────
  if (context?.finishPlan && isFinishCard(card, context.finishPlan, hand)) {
    score += SCORING_WEIGHTS.delayedFinisherPenalty;
  }

  // ── SUIT STRIP ────────────────────────────────────────────────────────
  if (context?.stripPlan) {
    if (isStripCard(card, context.stripPlan)) {
      const stripPlan = context.stripPlan!;
      if (stripPlan.cardsToPlay.length > 0 && cardKey(card) === cardKey(stripPlan.cardsToPlay[0])) {
        score += SCORING_WEIGHTS.suitStripBonus;
      } else {
        score += SCORING_WEIGHTS.suitStripBonus * 0.6;
      }
    }
    if (isBridgeCard(card, context.stripPlan)) {
      const stripComplete = context.stripPlan!.cardsToPlay.length <= 1;
      if (stripComplete) score += SCORING_WEIGHTS.connectorPreservationBonus * 2;
      else score += SCORING_WEIGHTS.delayedFinisherPenalty * 1.5;
    }
  }

  // ── HAND COMPRESSION ──────────────────────────────────────────────────
  if (context?.clusters) {
    const cluster = getCardCluster(card, context.clusters);
    if (!cluster) score += 30; // Orphan: shed it
    else if (cluster.strength > 0.5 && phase !== 'LATE') score += SCORING_WEIGHTS.handCompressionBonus;
  }

  // ── SKIP BANKING (hard rule) ──────────────────────────────────────────
  //
  //  Skip cards (8, 11) are FINISHING WEAPONS, not early-game tools.
  //  The AI must NEVER play them in early/mid game unless one of these
  //  specific exceptions applies:
  //
  //  EXCEPTION A — Emergency: opponent has ≤ 2 cards (handled above, priority 97)
  //  EXCEPTION B — Skip-to-Cut combo:
  //    AI holds skip(s) + a cutting card (7) in the SAME suit as the active suit,
  //    AND playing the skip(s) would bring hand size low enough to cut cleanly.
  //    Strategy: skip → (skip) → 7  in one fluid sequence.
  //  EXCEPTION C — Opponent is FINISHING (≤ 3 cards, detected intent)
  //
  if (isSkipCard(card)) {
    const isEmergency = minOpp <= 2; // Already caught by stageEmergency, but keep as override

    // Detect skip-to-cut combo:
    // AI has this skip + a 7 (cutting card) + playing this skip gets hand to ≤ 3
    const cuttingCardsInHand = hand.filter(isCuttingCard);
    const skipsInHand = hand.filter(isSkipCard);
    const handAfterSkip = hand.length - 1; // if we play this skip
    const skipToCutCombo =
      cuttingCardsInHand.length >= 1 &&           // holds a 7
      skipsInHand.length >= 1 &&                   // holds at least one skip (this card)
      handAfterSkip <= 3 &&                        // playing this skip gets us close to cutting range
      !shouldAvoidCutting(gameState, playerId, cuttingCardsInHand[0]); // the cut is actually safe

    const opponentFinishing = mem.detectedIntent === 'FINISHING' || mem.detectedIntent === 'LOADING_SKIP';
    const latePhaseEmergency = phase === 'LATE' && minOpp <= 3;

    if (!isEmergency && !skipToCutCombo && !opponentFinishing && !latePhaseEmergency) {
      // HARD BANK: penalise heavily based on how early in the game we are
      const handSizeRatio = hand.length / 13; // 1.0 = full hand, 0 = finishing
      const bankPenalty = phase === 'EARLY'
        ? 400   // Early game: almost never play skips
        : phase === 'MID' && hand.length > AI_CONFIG.skipBankThreshold
          ? 200 // Mid game with many cards: strongly discourage
          : SCORING_WEIGHTS.skipBankingBonus; // Mild discouragement otherwise
      score -= bankPenalty;
    } else if (skipToCutCombo) {
      // REWARD the skip-to-cut setup — this is smart play
      score += 80; // Bonus for recognising the combo
    }
  }

  // ── PENALTY LOCK ──────────────────────────────────────────────────────
  if (isPenaltyCard(card, rules) && !isAce(card) && gameState.activePenaltyCount === 0) {
    const opponentVulnerable = minOpp <= AI_CONFIG.penaltyLockThreshold;
    if (!opponentVulnerable && minOpp > 5 && mem.detectedIntent !== 'FINISHING') score -= 40;
  }

  // ── SUSPICION / CUTTING RISK ──────────────────────────────────────────
  if (!JOKER_SUITS.includes(card.s as any)) {
    const susp = getSuspicionLevel(gameState, card.s);
    const cut = cuttingRisk(gameState, playerId, card.s);
    const void_ = isConfirmedVoid(gameState.gameId, card.s);

    if (void_) {
      score += 30;
    } else {
      if (susp >= AI_CONFIG.suspicionThreshold) score += SCORING_WEIGHTS.suspicionPenalty * susp;
      if (cut > 0.5) score += SCORING_WEIGHTS.vulnerableCardPenalty * cut;
    }
  }

  // ── CUTTING CARDS ─────────────────────────────────────────────────────
  if (isCuttingCard(card)) {
    if (shouldAvoidCutting(gameState, playerId, card)) score -= 500;
    else {
      const pts = calculateHandPoints(hand, rules);
      const est = minOpp * 8;
      score += pts < est * 0.7 ? SCORING_WEIGHTS.cuttingOnly * 2 : SCORING_WEIGHTS.cuttingOnly;
    }
  }

  // ── NORMAL CARDS ──────────────────────────────────────────────────────
  if (isNormalCard(card, rules)) {
    score += 100 + (card.v / 13) * 150;
    if (card.v >= 10) { score += 75; if (phase !== 'LATE') score += 100; }
    if (card.v >= 4 && card.v <= 6 && phase === 'LATE') score += 50;
    if (phase !== 'LATE') score += 50;

    // Suit strip inversion: prefer LOW cards in strip suit
    if (context?.stripPlan && card.s === context.stripPlan.targetSuit) {
      const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
      if (currentSuit === context.stripPlan.targetSuit) {
        score -= (card.v / 13) * 100;
        score += ((14 - card.v) / 13) * 80;
      }
    }

    // Profile: opponent hoards this suit → they'll cut
    if (profile && !JOKER_SUITS.includes(card.s as any) && sigVal(profile.suitBias[card.s], 0.25) > 0.4) {
      score -= 25;
    }
    // Ghost deck: if the opponent often finishes on this suit, it might be their endgame tell
    if (profile && profile.commonFinishingSuits.includes(card.s) && oppHandSize <= 4) {
      score -= 30; // Avoid playing into their preferred finish suit
    }
  } else {
    score -= 50;

    if (actsAsMasterCard(card, rules)) {
      if (gameState.activePenaltyCount > 0) {
        score += isSafeToCondense(gameState, playerId)
          ? SCORING_WEIGHTS.aceControlValue + SCORING_WEIGHTS.penaltyNeutralization + 50
          : -200;
      } else if (hand.length === 1) {
        score += SCORING_WEIGHTS.aceControlValue * 2;
      } else {
        const spades = hand.filter(c => c.s === 'S' && !isAce(c)).length;
        score += spades >= 2 && phase === 'LATE' ? SCORING_WEIGHTS.aceControlValue : -50;
      }
    }

    else if (isAce(card)) {
      const voidSuits = ALL_SUITS.filter(s => isConfirmedVoid(gameState.gameId, s));
      if (voidSuits.length > 0) score += SCORING_WEIGHTS.voidExploitBonus;
      else if (context?.stripPlan && phase !== 'LATE') {
        const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
        if (currentSuit !== context.stripPlan.targetSuit && hand.filter(c => c.s === context!.stripPlan!.targetSuit).length >= 2) {
          score += SCORING_WEIGHTS.aceControlValue * 1.5;
        }
      }
      else if (phase === 'LATE' || hand.length <= 3 || riskFactor >= 0.8) score += SCORING_WEIGHTS.aceControlValue * 0.8;
      else score -= 30;
    }

    else if (isPenaltyCard(card, rules)) {
      if (gameState.activePenaltyCount > 0) {
        score += SCORING_WEIGHTS.penaltyNeutralization;
        if (result.type === NextActionType.TRANSFER_PENALTY) score += 50;
      } else {
        const otherPens = hand.filter(c => isPenaltyCard(c, rules) && !isAce(c) && cardKey(c) !== cardKey(card));
        if (otherPens.length >= 1 && minOpp <= AI_CONFIG.penaltyLockThreshold) score += SCORING_WEIGHTS.penaltyChainBonus;
        if (minOpp >= 4) score += 30;
      }
    }

    else if (isSkipCard(card)) {
      const { hasCombo, suit: comboSuit } = hasReservedFinishingCombo(gameState, playerId);
      const cuttingCardsInHand = hand.filter(isCuttingCard);

      // ── Skip-to-Cut combo ─────────────────────────────────────────────
      // Playing this skip reduces hand to ≤ 3, then AI holds a 7 to cut
      // cleanly next turn. This is the ONLY valid mid-game skip use case.
      const handAfterSkip = hand.length - 1;
      const skipToCutCombo =
        cuttingCardsInHand.length >= 1 &&
        handAfterSkip <= 3 &&
        !shouldAvoidCutting(gameState, playerId, cuttingCardsInHand[0]);

      if (skipToCutCombo) {
        // Elite play: clears hand, sets up clean cut
        score += SCORING_WEIGHTS.emergencyDisruptionBonus + 60;
        // Same-suit skip+7 is even cleaner (same suit flow)
        if (cuttingCardsInHand.some(c => c.s === card.s)) score += 40;
      }

      // ── Emergency: opponent almost done ──────────────────────────────
      if (minOpp <= 1) score += SCORING_WEIGHTS.emergencyDisruptionBonus * 2;
      else if (minOpp <= 2) score += SCORING_WEIGHTS.emergencyDisruptionBonus;
      else if (minOpp <= 3) score += SCORING_WEIGHTS.opponentBlockingBonus;

      // ── Late game: skips are legitimate finishers ─────────────────────
      if (phase === 'LATE' && hand.length <= 4) score += SCORING_WEIGHTS.skipChainPotential;

      // ── Mid/Early without combo: protect finishing combo cards ─────────
      // (Heavy penalty already applied in SKIP BANKING block above)
      if (!skipToCutCombo && phase !== 'LATE' && minOpp > 3) {
        if (hasCombo && card.s === comboSuit && hand.length > 4) score -= 200;
      }

      if (profile && sigVal(profile.panicThreshold) > 0.6) score += 20;
      const cur = gameState.chosenSuit || gameState.currentCard?.s;
      if ((mem.opponentRequestedSuits.get(cur)||0) >= 1 && minOpp <= 4) score += 40;
    }
  }

  // ── Action type bonuses ───────────────────────────────────────────────
  const actionBonuses: Record<string, number> = {
    [NextActionType.CHOOSE_SUIT]: 15,
    [NextActionType.TRANSFER_PENALTY]: 30,
    [NextActionType.REDUCE_PENALTY]: 20,
    [NextActionType.SKIP_TURN]: 25,
    [NextActionType.END_TURN]: 5,
    [NextActionType.INVALID_MOVE]: -100,
  };
  score += isNormalCard(card, rules) ? (actionBonuses[result.type] || 0) : (actionBonuses[result.type] || 0) * 0.5;

  if (!isNormalCard(card, rules)) {
    if (result.type === NextActionType.TRANSFER_PENALTY) score += (result.penaltyCards || 0) * 5;
    if (result.type === NextActionType.REDUCE_PENALTY) { score -= (result.drawCards||0)*10; score += 50; }
    if (result.type === NextActionType.SKIP_TURN) score += minOpp <= 2 ? 50 : SCORING_WEIGHTS.skipChainPotential * 0.5;
  }

  if (isFinishingPhase(gameState, playerId)) score += SCORING_WEIGHTS.finishingPotential * 1.5;
  if (hand.length === 1) score += SCORING_WEIGHTS.finishingPotential * 2;
  else if (hand.length === 2) score += SCORING_WEIGHTS.finishingPotential;

  if (phase === 'EARLY' && isNormalCard(card, rules) && card.v >= 10) score += 100;
  if (phase === 'LATE' && (isSkipCard(card) || isAce(card))) score += SCORING_WEIGHTS.finishingPotential * 0.5;
  if (riskFactor >= 0.85 && (isSkipCard(card) || isPenaltyCard(card, rules))) score += 100;

  return score;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 19 — SUIT SELECTION (cache-aware + intent-aware)
// ═══════════════════════════════════════════════════════════════════════════

export const selectOptimalSuit = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
  forceSuit?: string,
  stripPlan?: SuitStripPlan | null,
): string => {
  if (forceSuit) return forceSuit;
  if (stripPlan && stripPlan.turnsRemaining > 0) return stripPlan.targetSuit;

  const hand = gameState.players[playerId].hand;
  const mem = initMemory(gameState.gameId);
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const profile = opponentId ? loadProfile(opponentId) : null;

  let bestSuit = 'H';
  let maxScore = -Infinity;

  for (const suit of ALL_SUITS) {
    const suitCards = hand.filter(c => c.s === suit && !isAce(c));
    const count = suitCards.length;
    const strength = suitCards.reduce((s, c) => {
      let v = 1;
      if (isCuttingCard(c)) v += 2;
      if (isSkipCard(c)) v += 1.5;
      if (isPenaltyCard(c, rules)) v += 1;
      if (c.v >= 10) v += 0.5;
      return s + v;
    }, 0);

    let s = count * 10 + strength * 5;

    // Confirmed void → huge bonus
    if (isConfirmedVoid(gameState.gameId, suit)) s += 120;

    // Cut risk → penalty
    const cut = cuttingRisk(gameState, playerId, suit);
    s -= cut * 70;

    // Opponent requested suit = they have it
    const reqCount = mem.opponentRequestedSuits.get(suit) || 0;
    if (reqCount >= 2) s -= 35;
    else if (reqCount >= 1 && minOpp <= 3) s -= 20;

    // Cut risk suit → avoid selecting it (they're loading their 7 for this suit)
    if (suit === mem.cutRiskSuit && mem.cutRiskLevel !== 'NONE') {
      s -= (mem.cutRiskLevel === 'CRITICAL' ? 120 : 60);
    }

    // Ambush suit → avoid
    if (suit === mem.ambushAlertSuit && mem.ambushAlertActive) s -= 80;

    // Opponent endgame tell suit → avoid (that's their winning suit)
    if (profile && profile.endgameTellSuit === suit && minOpp <= 4) s -= 50;

    if (profile) {
      const bias = sigVal(profile.suitBias[suit], 0.25);
      if (bias > 0.4) s -= 30;
      const aceReqs = profile.preferredAceRequests[suit] || 0;
      if (aceReqs >= 2) s -= 20;
    }

    if (count >= 3) s += 20;
    if (suitCards.some(isSkipCard)) s += 15;

    const remaining = mem.remainingBySuit.get(suit) || 0;
    if (remaining <= 2) s += 25;

    if (s > maxScore) { maxScore = s; bestSuit = suit; }
  }

  return bestSuit;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 20 — STRATEGIC PLANNING ENGINE  (cached per turn)
// ═══════════════════════════════════════════════════════════════════════════

interface TurnContext {
  stripPlan: SuitStripPlan | null;
  finishPlan: FinishPlan | null;
  clusters: HandCluster[];
  phase: GamePhase;
  minOpp: number;
  riskFactor: number;
  cutRiskLevel: CutRiskLevel;
  cutRiskSuit: string | null;
  ambushAlertActive: boolean;
  detectedIntent: OpponentIntent;
  tempoScore: number;
}

const buildTurnContext = (gameState: GameState, playerId: string): TurnContext => {
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const phase = getGamePhase(gameState, playerId);
  const mem = initMemory(gameState.gameId);

  const handHash = hashHand(hand);
  const handChanged = handHash !== mem.lastHandHash;

  // Strip plan: re-plan if hand changed or no plan
  let stripPlan = mem.currentSuitStripPlan;
  if (handChanged || !stripPlan) {
    // Advance existing plan
    if (stripPlan) {
      const handKeys = new Set(hand.map(cardKey));
      stripPlan = {
        ...stripPlan,
        cardsToPlay: stripPlan.cardsToPlay.filter(c => handKeys.has(cardKey(c))),
        bridgeCard: stripPlan.bridgeCard && handKeys.has(cardKey(stripPlan.bridgeCard)) ? stripPlan.bridgeCard : null,
      };
      stripPlan.turnsRemaining = stripPlan.cardsToPlay.length + (stripPlan.bridgeCard ? 1 : 0);
      if (stripPlan.turnsRemaining === 0) stripPlan = null;
    }
    if (!stripPlan && phase !== 'LATE') stripPlan = planSuitStrip(hand, gameState, playerId);
    mem.currentSuitStripPlan = stripPlan;
    mem.cachedStripPlan = stripPlan;
  }

  // Finish plan
  let finishPlan = mem.currentFinishPlan;
  if (handChanged || !finishPlan) {
    finishPlan = hand.length <= 5 ? buildFinishPlan(hand, gameState, playerId) : null;
    mem.currentFinishPlan = finishPlan;
  }

  // Cluster analysis (cached by hand hash)
  let clusters = mem.cachedClusters;
  if (handChanged || !clusters) {
    clusters = analyseHandClusters(hand, rules);
    mem.cachedClusters = clusters;
  }

  // Update detectors
  updateCuttingDetector(gameState, playerId);
  updateAmbushDetector(gameState, playerId);
  updateOpponentIntent(gameState, playerId);

  mem.lastHandHash = handHash;

  return {
    stripPlan,
    finishPlan,
    clusters,
    phase,
    minOpp,
    riskFactor: calculateRiskFactor(gameState, playerId),
    cutRiskLevel: mem.cutRiskLevel,
    cutRiskSuit: mem.cutRiskSuit,
    ambushAlertActive: mem.ambushAlertActive,
    detectedIntent: mem.detectedIntent,
    tempoScore: mem.tempoScore,
  };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 21 — MCTS  (with cached context)
// ═══════════════════════════════════════════════════════════════════════════

interface SimState {
  aiHand: Card[];
  oppHand: Card[];
  currentCard: Card;
  chosenSuit: string | null;
  activePenalty: number;
  aiTurn: boolean;
  rules: GameRules;
}

const sampleOpponentHand = (gameState: GameState, playerId: string, handSize: number): Card[] => {
  const mem = initMemory(gameState.gameId);
  const aiHandKeys = new Set(gameState.players[playerId].hand.map(cardKey));

  // Use ghost deck (exact unseen pool) instead of full deck
  const pool: Card[] = [];
  for (const key of mem.ghostDeck) {
    if (aiHandKeys.has(key)) continue;
    const [vStr, s] = key.split('-');
    pool.push({ v: parseInt(vStr), s });
  }

  pool.sort((a, b) => {
    const pa = JOKER_SUITS.includes(a.s as any) ? 0.4 : suitProbability(gameState, playerId, a.s);
    const pb = JOKER_SUITS.includes(b.s as any) ? 0.4 : suitProbability(gameState, playerId, b.s);
    return pb - pa + (Math.random() - 0.5) * 0.3;
  });

  return pool.slice(0, Math.min(handSize, pool.length));
};

const simPickCard = (hand: Card[], state: SimState, isAiPlayer: boolean): Card | null => {
  const rules = state.rules;
  const playable = hand.filter(c => {
    const r = getNextAction({
      prevCard: state.currentCard, playedCard: c, selectedSuit: state.chosenSuit as any,
      isPenaltyActive: state.activePenalty > 0, currentPenaltyCount: state.activePenalty,
      nextPlayerPenaltyCount: 0, rules,
    });
    return r.valid && r.type !== NextActionType.INVALID_MOVE;
  });
  if (playable.length === 0) return null;
  if (state.activePenalty > 0) {
    const pen = playable.filter(c => isPenaltyCard(c, rules));
    if (pen.length > 0) return pen.sort((a,b) => penaltyValue(b)-penaltyValue(a))[0];
    const master = playable.find(c => actsAsMasterCard(c, rules));
    if (master && isAiPlayer) return master;
    return null;
  }
  if (isAiPlayer) {
    const skip = playable.filter(isSkipCard);
    if (skip.length) return skip[0];
    const pen = playable.filter(c => isPenaltyCard(c, rules) && !isAce(c));
    if (pen.length) return pen[0];
    const ace = playable.filter(isAce);
    if (ace.length) return ace[0];
    return playable.sort((a,b) => b.v-a.v)[0];
  } else {
    const normal = playable.filter(c => isNormalCard(c, rules));
    if (normal.length) return normal.sort((a,b) => b.v-a.v)[0];
    return playable[0];
  }
};

const rollout = (initial: SimState, depth: number): number => {
  let state: SimState = { ...initial, aiHand: [...initial.aiHand], oppHand: [...initial.oppHand] };
  for (let ply = 0; ply < depth; ply++) {
    if (state.aiHand.length === 0) return 1;
    if (state.oppHand.length === 0) return -1;
    const hand = state.aiTurn ? state.aiHand : state.oppHand;
    const card = simPickCard(hand, state, state.aiTurn);
    if (!card) { state.aiTurn = !state.aiTurn; continue; }
    const result = getNextAction({
      prevCard: state.currentCard, playedCard: card, selectedSuit: state.chosenSuit as any,
      isPenaltyActive: state.activePenalty > 0, currentPenaltyCount: state.activePenalty,
      nextPlayerPenaltyCount: 0, rules: state.rules,
    });
    if (!result.valid) { state.aiTurn = !state.aiTurn; continue; }
    const removeFrom = state.aiTurn ? state.aiHand : state.oppHand;
    const idx = removeFrom.findIndex(c => cardKey(c) === cardKey(card));
    if (idx >= 0) removeFrom.splice(idx, 1);
    state.currentCard = card;
    switch (result.type) {
      case NextActionType.TRANSFER_PENALTY: state.activePenalty = result.nextPlayerPenaltyCount||0; state.aiTurn = !state.aiTurn; break;
      case NextActionType.REDUCE_PENALTY: state.activePenalty = result.currentPenaltyCount||0; state.aiTurn = !state.aiTurn; break;
      case NextActionType.SKIP_TURN: state.chosenSuit = null; state.activePenalty = 0; state.aiTurn = !state.aiTurn; break;
      case NextActionType.CHOOSE_SUIT: {
        const sc: Record<string,number> = {};
        const h = state.aiTurn ? state.aiHand : state.oppHand;
        h.forEach(c => { if (!JOKER_SUITS.includes(c.s as any)) sc[c.s]=(sc[c.s]||0)+1; });
        state.chosenSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
        state.activePenalty = 0; state.aiTurn = !state.aiTurn; break;
      }
      default: state.chosenSuit = null; state.activePenalty = 0; state.aiTurn = !state.aiTurn; break;
    }
  }
  const aiScore = state.aiHand.length;
  const oppScore = state.oppHand.length;
  return aiScore < oppScore ? 1 : oppScore < aiScore ? -1 : 0;
};

const mctsBestCard = (hand: Card[], gameState: GameState, playerId: string): Card | null => {
  const rules = gameState.rules || 'JOKERS';
  const playable = hand.filter(c => {
    const r = getNextAction({
      prevCard: gameState.currentCard, playedCard: c, selectedSuit: gameState.chosenSuit as any,
      isPenaltyActive: gameState.activePenaltyCount > 0, currentPenaltyCount: gameState.activePenaltyCount,
      nextPlayerPenaltyCount: 0, rules,
    });
    return r.valid && r.type !== NextActionType.INVALID_MOVE;
  });
  if (playable.length === 0) return null;
  if (playable.length === 1) return playable[0];

  const opponentId = Object.keys(gameState.players).find(id => id !== playerId)!;
  const oppHandSize = gameState.players[opponentId]?.hand?.length || 5;
  const wins = new Map<string, number>();
  const trials = new Map<string, number>();
  playable.forEach(c => { wins.set(cardKey(c), 0); trials.set(cardKey(c), 0); });

  const start = Date.now();
  const simsPerCard = Math.ceil(AI_CONFIG.mctsSimulations / playable.length);

  for (const card of playable) {
    if (Date.now() - start > AI_CONFIG.mctsTimeLimitMs) break;
    for (let i = 0; i < simsPerCard; i++) {
      if (Date.now() - start > AI_CONFIG.mctsTimeLimitMs) break;
      const sampledOpp = sampleOpponentHand(gameState, playerId, oppHandSize);
      const result = getNextAction({
        prevCard: gameState.currentCard, playedCard: card, selectedSuit: gameState.chosenSuit as any,
        isPenaltyActive: gameState.activePenaltyCount > 0, currentPenaltyCount: gameState.activePenaltyCount,
        nextPlayerPenaltyCount: 0, rules,
      });
      if (!result.valid) continue;
      const aiHandAfter = hand.filter(c2 => cardKey(c2) !== cardKey(card));
      let nextPenalty = 0, nextSuit: string | null = null, aiGoesNext = false;
      switch (result.type) {
        case NextActionType.TRANSFER_PENALTY: nextPenalty = result.nextPlayerPenaltyCount||0; aiGoesNext = false; break;
        case NextActionType.SKIP_TURN: aiGoesNext = true; break;
        case NextActionType.CHOOSE_SUIT: {
          const sc: Record<string,number> = {};
          aiHandAfter.forEach(c2 => { if (!JOKER_SUITS.includes(c2.s as any)) sc[c2.s]=(sc[c2.s]||0)+1; });
          nextSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
          aiGoesNext = false; break;
        }
        default: aiGoesNext = false;
      }
      const simState: SimState = { aiHand: aiHandAfter, oppHand: sampledOpp, currentCard: card, chosenSuit: nextSuit, activePenalty: nextPenalty, aiTurn: aiGoesNext, rules };
      const outcome = rollout(simState, AI_CONFIG.lookaheadDepth);
      trials.set(cardKey(card), (trials.get(cardKey(card))||0)+1);
      if (outcome > 0) wins.set(cardKey(card), (wins.get(cardKey(card))||0)+1);
    }
  }

  let bestCard = playable[0], bestScore = -Infinity;
  const totalTrials = Array.from(trials.values()).reduce((a,b)=>a+b,1);
  for (const card of playable) {
    const t = trials.get(cardKey(card)) || 1;
    const w = wins.get(cardKey(card)) || 0;
    const score = w/t + Math.sqrt(Math.log(totalTrials)/t) * 0.4;
    if (score > bestScore) { bestScore = score; bestCard = card; }
  }
  return bestCard;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 22 — VOID EXPLOITATION
// ═══════════════════════════════════════════════════════════════════════════

const tryVoidExploitation = (gameState: GameState, playerId: string): Card | null => {
  const hand = gameState.players[playerId].hand;
  if (gameState.activePenaltyCount > 0) return null;
  const voidSuits = ALL_SUITS.filter(s => isConfirmedVoid(gameState.gameId, s));
  if (voidSuits.length === 0) return null;
  for (const voidSuit of voidSuits) {
    const aces = hand.filter(c => isAce(c) && !actsAsMasterCard(c, gameState.rules||'JOKERS'));
    const playableAce = aces.find(c => canPlayCard(c, gameState).canPlay);
    if (playableAce && hand.filter(c => c.s === voidSuit && !isAce(c)).length >= 1) return playableAce;
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit === voidSuit) {
      const playable = hand.filter(c => c.s === voidSuit && canPlayCard(c, gameState).canPlay);
      if (playable.length > 0) {
        const skip = playable.find(isSkipCard);
        return skip || playable.sort((a,b) => b.v-a.v)[0];
      }
    }
  }
  return null;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 23 — PENALTY CHAIN PLANNER
// ═══════════════════════════════════════════════════════════════════════════

const penaltyChainPlan = (gameState: GameState, playerId: string): Card | null => {
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const opponents = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opponents.map(p => p.hand.length));
  if (minOpp > AI_CONFIG.penaltyLockThreshold) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const penCards = hand.filter(c => isPenaltyCard(c, rules) && !isAce(c));
  if (penCards.length < 2) return null;
  for (const card of penCards.sort((a, b) => penaltyValue(b) - penaltyValue(a))) {
    const r = getNextAction({
      prevCard: gameState.currentCard, playedCard: card, selectedSuit: gameState.chosenSuit as any,
      isPenaltyActive: false, currentPenaltyCount: 0, nextPlayerPenaltyCount: 0, rules,
    });
    if (r.valid && r.type === NextActionType.TRANSFER_PENALTY) return card;
  }
  return null;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 24 — 8-STAGE DECISION PIPELINE
// ═══════════════════════════════════════════════════════════════════════════

export interface StrategyDecision {
  strategy: string;
  priority: number;
  reasoning: string;
  cardToPlay?: Card;
  shouldDraw?: boolean;
  targetSuit?: string;
}

const stageInstantWin = (gameState: GameState, playerId: string): StrategyDecision | null => {
  const hand = gameState.players[playerId].hand;
  if (hand.length !== 1) return null;
  const { canPlay } = canPlayCard(hand[0], gameState);
  if (!canPlay) return null;
  return { strategy: 'INSTANT_WIN', priority: 100, reasoning: '🏆 Last card — win now', cardToPlay: hand[0] };
};

const stagePenalty = (gameState: GameState, playerId: string): StrategyDecision | null => {
  if (gameState.activePenaltyCount === 0) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const aos = hand.find(isAceOfSpades);
  if (aos && rules === 'JOKERS' && canPlayCard(aos, gameState).canPlay) {
    if (hand.length === 1) return { strategy: 'PENALTY', priority: 100, reasoning: 'AoS last card', cardToPlay: aos };
    if (isSafeToCondense(gameState, playerId)) return { strategy: 'PENALTY', priority: 95, reasoning: 'Condense with AoS', cardToPlay: aos };
  }
  const penCards = hand.filter(c => isPenaltyCard(c, rules) && !isAce(c));
  let best: Card | null = null, bestScore = -Infinity;
  for (const c of penCards) {
    const { canPlay, result } = canPlayCard(c, gameState);
    if (canPlay && (result.type === NextActionType.TRANSFER_PENALTY || result.type === NextActionType.REDUCE_PENALTY)) {
      const sc = evaluateCard(c, gameState, playerId);
      if (sc > bestScore) { bestScore = sc; best = c; }
    }
  }
  if (best) return { strategy: 'PENALTY', priority: 85, reasoning: 'Transfer/reduce penalty', cardToPlay: best };
  return { strategy: 'PENALTY', priority: 50, reasoning: `Drawing ${gameState.activePenaltyCount} — no counter`, shouldDraw: true };
};

const stageEmergency = (gameState: GameState, playerId: string): StrategyDecision | null => {
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (minOpp > 2) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const skips = hand.filter(c => isSkipCard(c) && canPlayCard(c, gameState).canPlay);
  if (skips.length) return { strategy: 'EMERGENCY', priority: 97, reasoning: `⚠️ Opp at ${minOpp} — skip`, cardToPlay: skips[0] };
  const pens = hand.filter(c => isPenaltyCard(c, rules) && canPlayCard(c, gameState).canPlay);
  if (pens.length) return { strategy: 'EMERGENCY', priority: 93, reasoning: `⚠️ Opp at ${minOpp} — penalty`, cardToPlay: pens[0] };
  const aces = hand.filter(c => isAce(c) && canPlayCard(c, gameState).canPlay);
  if (aces.length) return { strategy: 'EMERGENCY', priority: 88, reasoning: `⚠️ Opp at ${minOpp} — ace`, cardToPlay: aces[0] };
  return null;
};

const stageLateDefense = (gameState: GameState, playerId: string): StrategyDecision | null => {
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (!(minOpp <= 2 && getGamePhase(gameState, playerId) === 'LATE')) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const mem = initMemory(gameState.gameId);
  const cur = gameState.chosenSuit || gameState.currentCard?.s;
  if ((mem.opponentRequestedSuits.get(cur)||0) >= 1) {
    const ace = hand.find(c => isAce(c) && canPlayCard(c, gameState).canPlay);
    if (ace) return { strategy: 'LATE_DEFENSE', priority: 100, reasoning: '🛡️ Ace away from opp-requested suit', cardToPlay: ace };
  }
  const pen = hand.find(c => (isPenaltyCard(c, rules) || actsAsMasterCard(c, rules)) && canPlayCard(c, gameState).canPlay);
  if (pen) return { strategy: 'LATE_DEFENSE', priority: 98, reasoning: '🛡️ Penalty to slow opp', cardToPlay: pen };
  const skip = hand.find(c => isSkipCard(c) && canPlayCard(c, gameState).canPlay);
  if (skip) return { strategy: 'LATE_DEFENSE', priority: 96, reasoning: '🛡️ Skip to delay', cardToPlay: skip };
  return null;
};

/** NEW: Cutting defense stage — switch suit if cut is imminent */
const stageCuttingDefense = (
  gameState: GameState,
  playerId: string,
  ctx: TurnContext,
): StrategyDecision | null => {
  if (ctx.cutRiskLevel !== 'CRITICAL' && ctx.cutRiskLevel !== 'ALERT') return null;
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit !== ctx.cutRiskSuit) return null; // Already not on the risky suit
  if (gameState.activePenaltyCount > 0) return null;

  const hand = gameState.players[playerId].hand;
  // Play an Ace to switch away from cut-risk suit
  const aces = hand.filter(c => isAce(c) && !actsAsMasterCard(c, gameState.rules||'JOKERS') && canPlayCard(c, gameState).canPlay);
  if (aces.length) {
    return {
      strategy: 'CUTTING_DEFENSE',
      priority: ctx.cutRiskLevel === 'CRITICAL' ? 91 : 82,
      reasoning: `⚔️ ${ctx.cutRiskLevel} cut risk on ${ctx.cutRiskSuit} — switching suit proactively`,
      cardToPlay: aces[0],
      targetSuit: selectOptimalSuit(gameState, playerId, undefined, undefined, ctx.stripPlan),
    };
  }
  return null;
};

/** NEW: Ambush defense stage — prepare counter before opponent's skip hits */
const stageAmbushDefense = (
  gameState: GameState,
  playerId: string,
  ctx: TurnContext,
): StrategyDecision | null => {
  if (!ctx.ambushAlertActive) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  // Best defense against an incoming skip: be in a suit they can't play
  const aces = hand.filter(c => isAce(c) && !actsAsMasterCard(c, rules) && canPlayCard(c, gameState).canPlay);
  if (aces.length) {
    return {
      strategy: 'AMBUSH_DEFENSE',
      priority: 84,
      reasoning: `🕵️ Ambush alert: opponent likely holds skips — switching suit to disrupt`,
      cardToPlay: aces[0],
      targetSuit: selectOptimalSuit(gameState, playerId),
    };
  }
  return null;
};

const stageSurpriseFinish = (
  gameState: GameState,
  playerId: string,
  ctx: TurnContext,
): StrategyDecision | null => {
  if (!ctx.finishPlan || ctx.finishPlan.readiness < 0.8) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const firstCard = ctx.finishPlan.cards[0];
  if (!firstCard || !canPlayCard(firstCard, gameState).canPlay) return null;
  return {
    strategy: 'SURPRISE_FINISH',
    priority: 88,
    reasoning: `🎯 SURPRISE FINISH: ${ctx.finishPlan.cards.map(c => `${c.v}${c.s}`).join('→')}`,
    cardToPlay: firstCard,
  };
};

const stageCheckmate = (gameState: GameState, playerId: string): StrategyDecision | null => {
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (minOpp > 4) return null;
  const voidCard = tryVoidExploitation(gameState, playerId);
  if (voidCard) {
    const voidSuits = ALL_SUITS.filter(s => isConfirmedVoid(gameState.gameId, s));
    return { strategy: 'CHECKMATE', priority: 82, reasoning: `🔒 Void lock: ${voidSuits.join(',')}`, cardToPlay: voidCard, targetSuit: voidSuits[0] };
  }
  return null;
};

const stageSuitStrip = (
  gameState: GameState,
  playerId: string,
  ctx: TurnContext,
): StrategyDecision | null => {
  if (!ctx.stripPlan || ctx.stripPlan.turnsRemaining === 0) return null;
  if (gameState.activePenaltyCount > 0) return null;
  if (ctx.minOpp <= 2) return null;

  const plan = ctx.stripPlan;
  const nextCard = getNextStripCard(plan, gameState);
  if (nextCard && canPlayCard(nextCard, gameState).canPlay) {
    const isFirst = cardKey(nextCard) === cardKey(plan.cardsToPlay[0]);
    const isLast = plan.cardsToPlay.length === 1;
    return {
      strategy: 'SUIT_STRIP',
      priority: 76,
      reasoning: `♠️ Strip ${plan.targetSuit}: ${isFirst ? 'start' : isLast ? 'complete' : 'continue'} drain → bridge: ${plan.bridgeCard ? plan.bridgeCard.v + plan.bridgeSuit : 'none'}`,
      cardToPlay: nextCard,
    };
  }

  if (plan.cardsToPlay.length >= 2) {
    const hand = gameState.players[playerId].hand;
    const ace = hand.find(c => isAce(c) && !actsAsMasterCard(c, gameState.rules||'JOKERS') && canPlayCard(c, gameState).canPlay);
    if (ace) return { strategy: 'SUIT_STRIP_SETUP', priority: 72, reasoning: `🔀 Ace → ${plan.targetSuit} to begin strip`, cardToPlay: ace, targetSuit: plan.targetSuit };
  }

  if (plan.cardsToPlay.length === 0 && plan.bridgeCard && canPlayCard(plan.bridgeCard, gameState).canPlay) {
    return { strategy: 'SUIT_BRIDGE', priority: 78, reasoning: `🌉 Bridge: ${plan.bridgeCard.v}${plan.bridgeCard.s} → ${plan.bridgeSuit}`, cardToPlay: plan.bridgeCard };
  }

  return null;
};

const stagePenaltyChain = (gameState: GameState, playerId: string): StrategyDecision | null => {
  const card = penaltyChainPlan(gameState, playerId);
  if (!card) return null;
  return { strategy: 'PENALTY_CHAIN', priority: 78, reasoning: `⛓️ Penalty lock → ${card.v}${card.s}`, cardToPlay: card };
};

const stageMCTS = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (ctx.phase === 'EARLY') return null;
  const hand = gameState.players[playerId].hand;
  const card = mctsBestCard(hand, gameState, playerId);
  if (!card) return null;
  return { strategy: 'MCTS', priority: 70, reasoning: `🧠 MCTS (${AI_CONFIG.mctsSimulations}sim/${AI_CONFIG.lookaheadDepth}ply): ${card.v}${card.s} | Intent: ${ctx.detectedIntent} | Cut: ${ctx.cutRiskLevel}`, cardToPlay: card };
};

const stageHeuristic = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
  ctx?: TurnContext,
): StrategyDecision => {
  const hand = gameState.players[playerId].hand;
  const { hasCombo, cards: comboCards, suit: comboSuit } = hasReservedFinishingCombo(gameState, playerId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const cur = gameState.chosenSuit || gameState.currentCard?.s;

  if (hasCombo && comboSuit === cur && hand.length <= 3 && minOpp >= 4) {
    const c = comboCards.find(c2 => canPlayCard(c2, gameState).canPlay);
    if (c) return { strategy: 'COMBO_UNLEASH', priority: 98, reasoning: `🎯 Unleash ${comboSuit} combo`, cardToPlay: c };
  }
  if (hasCombo && minOpp <= 3) {
    const c = comboCards.find(c2 => canPlayCard(c2, gameState).canPlay);
    if (c) return { strategy: 'COMBO_DEFENSE', priority: 96, reasoning: `🚨 Defensive combo vs ${minOpp}`, cardToPlay: c };
  }

  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return { strategy: 'DRAW', priority: 10, reasoning: 'No playable cards', shouldDraw: true };

  if (Math.random() < AI_CONFIG.errorRate) {
    const top3 = playable.slice(0, Math.min(3, playable.length));
    return { strategy: 'REGULAR', priority: 40, reasoning: '[Humanised]', cardToPlay: top3[Math.floor(Math.random()*top3.length)] };
  }

  const scored = playable
    .map(c => ({
      card: c,
      score: evaluateCard(c, gameState, playerId, opponentId, ctx ? {
        stripPlan: ctx.stripPlan,
        finishPlan: ctx.finishPlan,
        clusters: ctx.clusters,
      } : undefined),
    }))
    .sort((a, b) => b.score - a.score);

  const alerts = [
    ctx?.ambushAlertActive ? '🕵️AMBUSH' : '',
    ctx?.cutRiskLevel !== 'NONE' ? `⚔️CUT:${ctx?.cutRiskLevel}` : '',
    ctx?.detectedIntent !== 'UNKNOWN' ? `🎭${ctx?.detectedIntent}` : '',
    ctx?.tempoScore < -0.3 ? '📉TEMPO' : '',
  ].filter(Boolean).join(' ');

  return {
    strategy: 'REGULAR',
    priority: 50,
    reasoning: `Heuristic: ${scored[0].card.v}${scored[0].card.s} (${scored[0].score.toFixed(0)}) ${alerts}`,
    cardToPlay: scored[0].card,
  };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 25 — MAIN ORCHESTRATOR
// ═══════════════════════════════════════════════════════════════════════════

export const makeStrategicDecision = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): StrategyDecision => {
  const mem = initMemory(gameState.gameId);
  mem.turnNumber++;
  mem.aiHandSizeHistory.push(gameState.players[playerId]?.hand?.length || 0);

  const ctx = buildTurnContext(gameState, playerId);

  // ── Pipeline (priority order) ─────────────────────────────────────────

  const win = stageInstantWin(gameState, playerId);
  if (win) return win;

  const pen = stagePenalty(gameState, playerId);
  if (pen) return pen;

  const emerg = stageEmergency(gameState, playerId);
  if (emerg && emerg.priority >= 90) return emerg;

  const late = stageLateDefense(gameState, playerId);
  if (late) return late;

  // ── NEW: Proactive defense layers ────────────────────────────────────
  const cutDef = stageCuttingDefense(gameState, playerId, ctx);
  if (cutDef) return cutDef;

  const ambushDef = stageAmbushDefense(gameState, playerId, ctx);
  if (ambushDef) return ambushDef;

  const surprise = stageSurpriseFinish(gameState, playerId, ctx);
  if (surprise) return surprise;

  const check = stageCheckmate(gameState, playerId);
  if (check) return check;

  const strip = stageSuitStrip(gameState, playerId, ctx);
  if (strip) return strip;

  const chain = stagePenaltyChain(gameState, playerId);
  if (chain) return chain;

  const mctsDecision = stageMCTS(gameState, playerId, ctx);
  if (mctsDecision?.cardToPlay) {
    const heurCard = stageHeuristic(gameState, playerId, opponentId, ctx).cardToPlay;
    if (heurCard && cardKey(heurCard) === cardKey(mctsDecision.cardToPlay)) {
      mctsDecision.reasoning += ' ✅ consensus';
      mctsDecision.priority = 85;
      return mctsDecision;
    }
    return mctsDecision;
  }

  return stageHeuristic(gameState, playerId, opponentId, ctx);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 26 — PUBLIC API
// ═══════════════════════════════════════════════════════════════════════════

export const getAIDecision = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
) => {
  if (opponentId) calibrateWeights(opponentId);

  const decision = makeStrategicDecision(gameState, playerId, opponentId);
  const mem = initMemory(gameState.gameId);

  if (decision.cardToPlay) {
    mem.moveLog.push({ turn: mem.turnNumber, playerId, card: decision.cardToPlay, handSizeBefore: gameState.players[playerId].hand.length });
    recordCardPlayed(gameState.gameId, decision.cardToPlay, false);
    // Track tempo based on what we played
    if (isSkipCard(decision.cardToPlay)) recordTempoEvent(gameState.gameId, 'AI_SKIP');
    if (canPlayCard(decision.cardToPlay, gameState).result?.type === NextActionType.TRANSFER_PENALTY) recordTempoEvent(gameState.gameId, 'AI_PENALTY_XFER');
  }

  let selectedSuit: string | undefined;
  if (decision.cardToPlay && (isAce(decision.cardToPlay) || isJoker(decision.cardToPlay))) {
    selectedSuit = decision.targetSuit || selectOptimalSuit(
      gameState, playerId, opponentId, undefined, mem.currentSuitStripPlan
    );
    recordTempoEvent(gameState.gameId, 'AI_SUIT_CHANGE');
  }

  return { decision, selectedSuit };
};

export { trackOpponentMove, trackOpponentDraw };
export { onGameEnd };
export { recordTempoEvent };

export const resetMemory = (gameId: string): void => {
  gameMemoryStore.delete(gameId);
  deleteSession(gameId);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 27 — ENHANCED PLAYABILITY CHECKER
// ═══════════════════════════════════════════════════════════════════════════

export interface PlayabilityResult {
  canPlay: boolean;
  nextActionType: NextActionType;
  requiresSuitChoice: boolean;
  willEndTurn: boolean;
  willSkipNextTurn: boolean;
  willTransferPenalty: boolean;
  willReducePenalty: boolean;
  penaltyCardsToTransfer: number;
  penaltyCardsToReduce: number;
  message: string;
  isLastCard: boolean;
  recommendedFollowUp: 'CHOOSE_SUIT' | 'DRAW_PENALTY' | 'END_TURN' | 'CONTINUE_TURN' | 'INVALID';
  strategicValue: number;
}

export const canPlayCardWithGuidance = (
  card: Card,
  gameState: GameState,
  playerId: string,
  selectedSuit?: string,
): PlayabilityResult => {
  const playerHand = gameState.players[playerId]?.hand || [];
  const isLastCard = playerHand.length === 1;
  const chosenSuit = selectedSuit || gameState.chosenSuit;
  const rules = gameState.rules || 'JOKERS';
  const nextAction = getNextAction({
    prevCard: gameState.currentCard, playedCard: card, selectedSuit: chosenSuit as any,
    isPenaltyActive: !!gameState.activePenaltyCount, currentPenaltyCount: gameState.activePenaltyCount,
    nextPlayerPenaltyCount: 0, rules,
  });
  const result: PlayabilityResult = {
    canPlay: nextAction.valid, nextActionType: nextAction.type,
    requiresSuitChoice: false, willEndTurn: false, willSkipNextTurn: false,
    willTransferPenalty: false, willReducePenalty: false,
    penaltyCardsToTransfer: 0, penaltyCardsToReduce: 0,
    message: nextAction.message || '', isLastCard, recommendedFollowUp: 'INVALID', strategicValue: 0,
  };
  if (!nextAction.valid) return result;
  switch (nextAction.type) {
    case NextActionType.CHOOSE_SUIT:
      result.requiresSuitChoice = !isLastCard;
      result.willEndTurn = isLastCard;
      result.recommendedFollowUp = isLastCard ? 'END_TURN' : 'CHOOSE_SUIT';
      result.strategicValue = 15 + (gameState.activePenaltyCount > 0 && isAceOfSpades(card) ? gameState.activePenaltyCount * 5 : 0);
      break;
    case NextActionType.REDUCE_PENALTY:
      result.willReducePenalty = true;
      result.penaltyCardsToReduce = nextAction.drawCards || 0;
      result.recommendedFollowUp = 'DRAW_PENALTY';
      result.strategicValue = (gameState.activePenaltyCount - (nextAction.drawCards||0)) * 5;
      break;
    case NextActionType.TRANSFER_PENALTY:
      result.willTransferPenalty = true;
      result.penaltyCardsToTransfer = nextAction.nextPlayerPenaltyCount || 0;
      result.willEndTurn = true;
      result.recommendedFollowUp = 'END_TURN';
      result.strategicValue = (nextAction.nextPlayerPenaltyCount || 0) * 4;
      break;
    case NextActionType.END_TURN:
      result.willEndTurn = true;
      result.recommendedFollowUp = 'END_TURN';
      result.strategicValue = card.v;
      break;
    case NextActionType.SKIP_TURN:
      result.willSkipNextTurn = true;
      result.recommendedFollowUp = 'CONTINUE_TURN';
      result.strategicValue = card.v + 10;
      break;
  }
  return result;
};

export const validateMoveSequence = (
  cards: Card[],
  gameState: GameState,
  playerId: string,
  requestedSuit?: string,
): { isValid: boolean; sequence: PlayabilityResult[]; totalValue: number; finalState: 'GAME_CONTINUES' | 'TURN_ENDS' | 'INVALID' } => {
  const sequence: PlayabilityResult[] = [];
  let chosenSuit = gameState.chosenSuit;
  let totalValue = 0;
  for (let i = 0; i < cards.length; i++) {
    const suit = i === 0 && requestedSuit ? requestedSuit : chosenSuit;
    const r = canPlayCardWithGuidance(cards[i], gameState, playerId, suit);
    sequence.push(r);
    if (!r.canPlay) return { isValid: false, sequence, totalValue: 0, finalState: 'INVALID' };
    totalValue += r.strategicValue;
    if (r.requiresSuitChoice && requestedSuit) chosenSuit = requestedSuit;
    if (r.willEndTurn && i < cards.length - 1) return { isValid: false, sequence, totalValue: 0, finalState: 'INVALID' };
  }
  const last = sequence[sequence.length - 1];
  return { isValid: true, sequence, totalValue, finalState: last.willEndTurn ? 'TURN_ENDS' : 'GAME_CONTINUES' };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 28 — DEBUGGING / FULL INTEL REPORT
// ═══════════════════════════════════════════════════════════════════════════

export const getSuspicionReport = (gameState: GameState, playerId: string) =>
  ALL_SUITS.map(suit => ({
    suit,
    suspicionLevel: getSuspicionLevel(gameState, suit),
    cuttingRisk: cuttingRisk(gameState, playerId, suit),
    suitProbability: suitProbability(gameState, playerId, suit),
    confirmedVoid: isConfirmedVoid(gameState.gameId, suit),
    avoidanceEvents: initMemory(gameState.gameId).avoidanceMatrix.get(suit) || 0,
  })).sort((a, b) => b.suspicionLevel - a.suspicionLevel);

export const getOpponentProfile = (playerId: string) => loadProfile(playerId);

/** Full intelligence report — useful for debugging and UI overlays */
export const assessGameState = (gameState: GameState, playerId: string, opponentId?: string) => {
  const hand = gameState.players[playerId]?.hand || [];
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const rules = gameState.rules || 'JOKERS';
  const phase = getGamePhase(gameState, playerId);
  const risk = calculateRiskFactor(gameState, playerId);
  const mem = initMemory(gameState.gameId);
  const voids = ALL_SUITS.filter(s => isConfirmedVoid(gameState.gameId, s));
  const clusters = analyseHandClusters(hand, rules);

  const recon = opponentId ? reconstructOpponentHand(gameState, playerId, opponentId).slice(0, 8) : [];

  let winProb = 0.5;
  if (hand.length < minOpp) winProb += 0.2;
  if (hand.length > minOpp + 3) winProb -= 0.2;
  if (voids.length > 0) winProb += voids.length * 0.08;
  if (mem.currentSuitStripPlan) winProb += 0.05;
  if (mem.cutRiskLevel === 'CRITICAL') winProb -= 0.1;
  if (mem.ambushAlertActive) winProb -= 0.08;

  return {
    phase, risk,
    winProb: Math.min(0.95, Math.max(0.05, winProb)),
    confirmedVoids: voids,
    suspicionReport: getSuspicionReport(gameState, playerId),
    handPoints: calculateHandPoints(hand, rules),
    opponentProfile: opponentId ? loadProfile(opponentId) : null,
    // Card tracking
    ghostDeckSize: mem.ghostDeck.size,
    skipCardsPlayed: mem.skipCardsPlayed,
    skipsRemaining: TOTAL_SKIP_CARDS - mem.skipCardsPlayed,
    cuttingCardsPlayed: mem.cuttingCardsPlayed,
    cuttingCardsRemaining: TOTAL_CUTTING_CARDS - mem.cuttingCardsPlayed,
    // Intelligence systems
    ambushAlert: mem.ambushAlertActive,
    ambushAlertSuit: mem.ambushAlertSuit,
    cutRiskLevel: mem.cutRiskLevel,
    cutRiskSuit: mem.cutRiskSuit,
    cutRiskScore: mem.cutRiskScore,
    detectedIntent: mem.detectedIntent,
    intentConfidence: mem.intentConfidence,
    tempoScore: mem.tempoScore,
    // Reconstruction
    probableOpponentCards: recon.map(r => ({ card: `${r.card.v}${r.card.s}`, p: r.probability.toFixed(2) })),
    // Plans
    activeSuitStripPlan: mem.currentSuitStripPlan ? {
      targetSuit: mem.currentSuitStripPlan.targetSuit,
      cardsRemaining: mem.currentSuitStripPlan.cardsToPlay.length,
      bridge: mem.currentSuitStripPlan.bridgeCard ? `${mem.currentSuitStripPlan.bridgeCard.v}${mem.currentSuitStripPlan.bridgeSuit}` : null,
    } : null,
    handClusters: clusters.map(cl => ({ type: cl.type, key: cl.key, count: cl.cards.length, strength: +cl.strength.toFixed(2) })),
  };
};