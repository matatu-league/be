// @ts-nocheck
// grandmaster-ai.ts
/**
 * ═══════════════════════════════════════════════════════════════════════════
 * GRANDMASTER ENGINE v6.1 — MATATU AI  (Superhuman IQ Edition)
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * ENHANCEMENTS IN v6.1
 * ──────────────────────
 * 1. ACE OF SPADES (15 S) FINISHER LOGIC:
 * When played without an active penalty, 15 S is correctly evaluated as a
 * high-value standard Ace for finishing, and correctly triggers suit requests.
 *
 * 2. CUTTING CARD (7) PARANOIA:
 * Strict "Suicide Avoidance". If the AI lacks the 7 of a suit, the 7 is
 * unplayed, and the opponent is low on cards, the AI places massive negative
 * weights on playing into or requesting that dangerous suit.
 *
 * 3. STYLE LEARNING (CUTTING HOARDERS):
 * PermanentOpponentProfile now tracks `cuttingHoardingTendency`. The AI
 * learns if a specific player prefers saving 7s for their final cards and
 * dynamically shifts its defense weights against them in future games.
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
  mctsSimulations: 300,
  lookaheadDepth: 25,
  mctsTimeLimitMs: 80,
  uctExplorationConstant: 1.41,
  mctsRolloutUseHeuristic: true,
  endgameSolverHandThreshold: 5,
  endgameSolverDeckThreshold: 15,
  bayesUpdateAlpha: 0.35,
  suspicionThreshold: 0.50,
  voidConfirmationThreshold: 2,
  ewmaAlpha: 0.25,
  ewmaAlphaFast: 0.40,
  deckDepletionCritical: 10,
  deckDepletionWarning: 20,
  suitStripMinCards: 2,
  connectorBridgeWindow: 2,
  penaltyLockThreshold: 4,
  skipBankThreshold: 5,
  profileCacheMaxSize: 100,
  maxGameReplayHistory: 5,
  skipDroughtThreshold: 6,
  ambushAlertThreshold: 0.65,
  cuttingAlertThreshold: 0.60,
  cuttingCriticalThreshold: 0.80,
  tempoWindowTurns: 4,
  deceptionProbability: 0.05,
  tomEnabled: true,
  metaLearningRate: 0.08,
  metaLearningEnabled: true,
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
  ambushDefenseBonus: 120,
  cuttingDefenseBonus: 150,
  tempoControlBonus: 35,
  intentCounterBonus: 100,
  deckDepletionPenaltyMultiplier: 1.0,
  squeezeOrchestrationBonus: 200,
  deceptionPlayBonus: 30,
  tomCounterBonus: 80,
  proactiveCutAvoidanceBonus: 120,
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

const TOTAL_SKIP_CARDS    = 8;
const TOTAL_CUTTING_CARDS = 4;
const TOTAL_PENALTY_CARDS = 10;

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
const penaltyValue = (c: Card): number => {
  if (isJoker(c) || c.v === 50) return 5;
  return c.v;
};

const getDeckDepletionMultiplier = (gameState: GameState): number => {
  const deckSize = gameState.deck?.length || 0;
  if (deckSize <= AI_CONFIG.deckDepletionCritical) return 3.0;
  if (deckSize <= AI_CONFIG.deckDepletionWarning) return 1.5;
  return 1.0;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 2 — FILE-SYSTEM PERSISTENCE
// ═══════════════════════════════════════════════════════════════════════════

const ensureDir = (d: string) => {
  if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true });
};
const sessionPath = (id: string) => path.join(AI_CONFIG.sessionsDir, `${id}.jsonl`);
const profilePath = (id: string) => path.join(AI_CONFIG.profilesDir, `${id}.json`);
const replayPath  = (id: string) => path.join(AI_CONFIG.replayDir, `${id}.jsonl`);

const appendEvent = (gameId: string, ev: object): void => {
  try {
    ensureDir(AI_CONFIG.sessionsDir);
    fs.appendFileSync(sessionPath(gameId), JSON.stringify(ev) + '\n', 'utf8');
  } catch (_) {}
};

const loadEvents = (gameId: string): any[] => {
  try {
    const f = sessionPath(gameId);
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  } catch (_) { return []; }
};

const deleteSession = (gameId: string): void => {
  try {
    const f = sessionPath(gameId);
    if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch (_) {}
};

const appendReplay = (opponentId: string, replay: GameReplayEntry): void => {
  try {
    ensureDir(AI_CONFIG.replayDir);
    fs.appendFileSync(replayPath(opponentId), JSON.stringify(replay) + '\n', 'utf8');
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
//  SECTION 3 — OPPONENT PROFILE CACHE
// ═══════════════════════════════════════════════════════════════════════════

interface GameReplayEntry {
  gameId: string;
  aiWon: boolean;
  turnsTotal: number;
  opponentFinishingSequence: number[];
  opponentSuitTransitions: string[];
  opponentSkipTiming: number[];
  opponentPenaltyTiming: number[];
  opponentCuttingPlayed: boolean;
  opponentFinalHandSize: number;
  suitsWhereOpponentDrewMost: string[];
  timestamp: string;
  aiScoringWeightsSnapshot: Partial<typeof SCORING_WEIGHTS>;
  aiWinMargin: number;
}

interface ConfidenceSignal {
  value: number;
  confidence: number;
  gamesObserved: number;
}

interface PermanentOpponentProfile {
  playerId: string;
  gamesPlayed: number;
  lastUpdated: string;
  aggressionScore: ConfidenceSignal;
  panicThreshold: ConfidenceSignal;
  bluffFrequency: ConfidenceSignal;
  avgSkipPlayTurn: ConfidenceSignal;
  skipHoardingTendency: ConfidenceSignal;
  avgPenaltyPlayTurn: ConfidenceSignal;
  penaltyHoardingTendency: ConfidenceSignal;
  cuttingFrequency: ConfidenceSignal;
  avgCuttingTurn: ConfidenceSignal;
  cuttingHoardingTendency: ConfidenceSignal; // NEW: Track 7-hoarders
  suitBias: Record<string, ConfidenceSignal>;
  suitVoidFrequency: Record<string, ConfidenceSignal>;
  preferredAceRequests: Record<string, number>;
  preferredCuttingSuits: Record<string, number>;
  counterPlayFrequency: ConfidenceSignal;
  tendencyToHoardHighCards: ConfidenceSignal;
  tendencyToStripSuits: ConfidenceSignal;
  finishingStyle: 'EXPLOSIVE' | 'GRADUAL' | 'PENALTY_FINISH' | 'SKIP_FINISH' | 'UNKNOWN';
  avgHandSizeAtGameEnd: ConfidenceSignal;
  winRateVsAI: ConfidenceSignal;
  commonFinishingValues: number[];
  commonFinishingSuits: string[];
  endgameTellSuit: string | null;
  calibratedWeights: Partial<typeof SCORING_WEIGHTS>;
  metaLearningVersion: number;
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
  cuttingHoardingTendency: makeSignal(0.5), // NEW: Track 7-hoarders
  suitBias: { H: makeSignal(0.25), D: makeSignal(0.25), S: makeSignal(0.25), C: makeSignal(0.25) },
  suitVoidFrequency: { H: makeSignal(0), D: makeSignal(0), S: makeSignal(0), C: makeSignal(0) },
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
  calibratedWeights: {},
  metaLearningVersion: 0,
});

const ewma  = (old: number, next: number, a = AI_CONFIG.ewmaAlpha) => (1 - a) * old + a * next;
const ewmaFast = (old: number, next: number) => ewma(old, next, AI_CONFIG.ewmaAlphaFast);

const updateSignal = (signal: ConfidenceSignal, newValue: number, fast = false): ConfidenceSignal => {
  const n = signal.gamesObserved + 1;
  const alpha = fast ? AI_CONFIG.ewmaAlphaFast : AI_CONFIG.ewmaAlpha;
  return { value: ewma(signal.value, newValue, alpha), confidence: n / (n + 5), gamesObserved: n };
};

const sigVal = (signal: ConfidenceSignal, defaultVal = 0.5): number =>
  signal.confidence * signal.value + (1 - signal.confidence) * defaultVal;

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
    const idx = profileCacheOrder.indexOf(playerId);
    if (idx >= 0) profileCacheOrder.splice(idx, 1);
    profileCacheOrder.push(playerId);
    return profileCache.get(playerId)!;
  }
  try {
    const f = profilePath(playerId);
    if (fs.existsSync(f)) {
      const p = JSON.parse(fs.readFileSync(f, 'utf8'));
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

const _upgradeProfile = (p: any): PermanentOpponentProfile => {
  if (p.aggressionScore && typeof p.aggressionScore === 'object' && p.calibratedWeights !== undefined && p.cuttingHoardingTendency !== undefined) return p;
  const fresh = freshProfile(p.playerId || 'unknown');
  if (typeof p.aggressionScore === 'number') fresh.aggressionScore = makeSignal(p.aggressionScore, p.gamesPlayed || 0);
  if (typeof p.winRateVsAI === 'number') fresh.winRateVsAI = makeSignal(p.winRateVsAI, p.gamesPlayed || 0);
  if (typeof p.cuttingFrequency === 'number') fresh.cuttingFrequency = makeSignal(p.cuttingFrequency, p.gamesPlayed || 0);
  if (p.aggressionScore && typeof p.aggressionScore === 'object') {
    // v5 profile — just add missing v6 fields
    return { ...fresh, ...p, 
      calibratedWeights: p.calibratedWeights || {}, 
      metaLearningVersion: p.metaLearningVersion || 0,
      cuttingHoardingTendency: p.cuttingHoardingTendency || makeSignal(0.5)
    };
  }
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
//  SECTION 4 — BAYESIAN PROBABILITY MATRIX
// ═══════════════════════════════════════════════════════════════════════════

interface BayesianCardBelief {
  pHand: number;
  pDeck: number;
}

type BeliefMatrix = Map<string, BayesianCardBelief>;

const buildInitialBeliefMatrix = (
  gameState: GameState,
  playerId: string,
): BeliefMatrix => {
  const matrix: BeliefMatrix = new Map();
  const aiHandKeys = new Set((gameState.players[playerId]?.hand || []).map(cardKey));
  const opps = Object.keys(gameState.players).filter(id => id !== playerId);
  const totalOppCards = opps.reduce((s, id) => s + (gameState.players[id]?.hand?.length || 0), 0);
  const deckSize = gameState.deck?.length || 0;
  const totalUnseen = totalOppCards + deckSize;

  for (const s of ALL_SUITS) {
    for (const v of [2,3,4,5,6,7,8,9,10,11,12,13,15]) {
      const key = `${v}-${s}`;
      if (!aiHandKeys.has(key)) {
        const pHand = totalUnseen > 0 ? totalOppCards / totalUnseen : 0.5;
        matrix.set(key, { pHand, pDeck: 1 - pHand });
      }
    }
  }
  matrix.set('50-R', { pHand: totalUnseen > 0 ? totalOppCards / totalUnseen : 0.5, pDeck: deckSize / Math.max(totalUnseen, 1) });
  matrix.set('50-B', { pHand: totalUnseen > 0 ? totalOppCards / totalUnseen : 0.5, pDeck: deckSize / Math.max(totalUnseen, 1) });

  return matrix;
};

const bayesUpdateDraw = (matrix: BeliefMatrix, count: number, activeSuit: string): void => {
  const alpha = Math.min(0.9, count * AI_CONFIG.bayesUpdateAlpha);
  for (const [key, belief] of matrix.entries()) {
    const [, s] = key.split('-');
    const isActiveSuit = s === activeSuit;
    const suitVoidPenalty = isActiveSuit ? 0.5 : 1.0;
    const newPHand = Math.min(0.97, belief.pHand + alpha * belief.pDeck * suitVoidPenalty);
    matrix.set(key, { pHand: newPHand, pDeck: Math.max(0.01, 1 - newPHand) });
  }
};

const bayesUpdateSuitRequest = (matrix: BeliefMatrix, suit: string): void => {
  for (const [key, belief] of matrix.entries()) {
    const [, s] = key.split('-');
    if (s === suit) {
      const newPHand = Math.min(0.97, belief.pHand * 1.4);
      matrix.set(key, { pHand: newPHand, pDeck: Math.max(0.01, 1 - newPHand) });
    } else if (!JOKER_SUITS.includes(s as any)) {
      const newPHand = Math.max(0.03, belief.pHand * 0.92);
      matrix.set(key, { pHand: newPHand, pDeck: Math.min(0.97, 1 - newPHand) });
    }
  }
};

const bayesUpdateCardPlayed = (matrix: BeliefMatrix, card: Card): void => {
  const key = cardKey(card);
  matrix.delete(key);

  if (!JOKER_SUITS.includes(card.s as any)) {
    for (const [k, belief] of matrix.entries()) {
      const [vStr, s] = k.split('-');
      if (s === card.s) {
        const v = parseInt(vStr);
        const proximity = Math.max(0, 1 - Math.abs(v - card.v) / 5);
        const newPHand = Math.min(0.95, belief.pHand + proximity * 0.08);
        matrix.set(k, { pHand: newPHand, pDeck: Math.max(0.01, 1 - newPHand) });
      }
    }
  }
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 5 — SHORT-TERM GAME MEMORY
// ═══════════════════════════════════════════════════════════════════════════

interface MoveRecord {
  turn: number;
  playerId: string;
  card: Card;
  suit?: string;
  handSizeBefore: number;
}

export type CutRiskLevel = 'NONE' | 'WATCH' | 'ALERT' | 'CRITICAL';
export type OpponentIntent =
  | 'UNKNOWN' | 'FINISHING' | 'LOADING_SKIP' | 'PENALTY_BUILD'
  | 'SUIT_LOCK' | 'CUTTING_SETUP' | 'BLUFFING' | 'DEFENDING';

interface SqueezeOpportunity {
  voidSuit: string;
  aceCard: Card | null;
  suitCards: Card[];
  readiness: number;
}

interface GameMemory {
  gameId: string;
  playedCards: Map<string, number>;
  remainingBySuit: Map<string, number>;
  ghostDeck: Set<string>;
  skipCardsPlayed: number;
  cuttingCardsPlayed: number;
  penaltyCardsPlayed: number;
  sevenPlayed: Map<string, boolean>;
  skipPlayedBySuit: Map<string, number>;
  beliefMatrix: BeliefMatrix;
  beliefMatrixInitialized: boolean;
  avoidanceMatrix: Map<string, number>;
  opponentRequestedSuits: Map<string, number>;
  opponentSuitRequestSequence: string[];
  opponentCuttingSuspicion: Map<string, number>;
  opponentPenaltyPlaysInSuit: Map<string, number>;
  opponentAvoidedHighCards: Map<string, number>;
  opponentCounterPlayCount: number;
  opponentHandSizeHistory: number[];
  opponentConsecutiveDraws: number;
  opponentTurnsWithoutSpecial: number;
  opponentTurnsWithoutSpecialTimestamp: number;
  lastOpponentSuitRequest: string | null;
  opponentPenaltyDrawTotal: number;
  detectedIntent: OpponentIntent;
  intentConfidence: number;
  cutRiskLevel: CutRiskLevel;
  cutRiskSuit: string | null;
  cutRiskScore: number;
  ambushAlertActive: boolean;
  ambushAlertSuit: string | null;
  tempoScore: number;
  tempoHistory: number[];
  tomOpponentBelievesAiHas: Map<string, number>;
  tomDeceptionPlayed: boolean;
  tomDeceptionSuit: string | null;
  activeSqueezeOpportunity: SqueezeOpportunity | null;
  currentSuitStripPlan: SuitStripPlan | null;
  currentFinishPlan: FinishPlan | null;
  confirmedOpponentAbsent: Set<string>;
  moveLog: MoveRecord[];
  turnNumber: number;
  aiHandSizeHistory: number[];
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

const hashHand = (hand: Card[]): string => hand.map(cardKey).sort().join(',');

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
    gameId, playedCards: new Map(),
    remainingBySuit: new Map([['H',13],['D',13],['S',13],['C',13]]),
    ghostDeck: _buildGhostDeck(),
    skipCardsPlayed: 0, cuttingCardsPlayed: 0, penaltyCardsPlayed: 0,
    sevenPlayed: new Map([['H',false],['D',false],['S',false],['C',false]]),
    skipPlayedBySuit: new Map([['H',0],['D',0],['S',0],['C',0]]),
    beliefMatrix: new Map(), beliefMatrixInitialized: false,
    avoidanceMatrix: new Map(), opponentRequestedSuits: new Map(),
    opponentSuitRequestSequence: [],
    opponentCuttingSuspicion: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentPenaltyPlaysInSuit: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentAvoidedHighCards: new Map([['H',0],['D',0],['S',0],['C',0]]),
    opponentCounterPlayCount: 0, opponentHandSizeHistory: [],
    opponentConsecutiveDraws: 0, opponentTurnsWithoutSpecial: 0,
    opponentTurnsWithoutSpecialTimestamp: 0, lastOpponentSuitRequest: null,
    opponentPenaltyDrawTotal: 0, detectedIntent: 'UNKNOWN', intentConfidence: 0,
    cutRiskLevel: 'NONE', cutRiskSuit: null, cutRiskScore: 0,
    ambushAlertActive: false, ambushAlertSuit: null,
    tempoScore: 0, tempoHistory: [],
    tomOpponentBelievesAiHas: new Map([['H',0.5],['D',0.5],['S',0.5],['C',0.5]]),
    tomDeceptionPlayed: false, tomDeceptionSuit: null,
    activeSqueezeOpportunity: null, currentSuitStripPlan: null, currentFinishPlan: null,
    confirmedOpponentAbsent: new Set(), moveLog: [], turnNumber: 0,
    aiHandSizeHistory: [], lastHandHash: '', cachedClusters: null, cachedStripPlan: null,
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
  mem.ghostDeck.delete(key);
  if (mem.beliefMatrixInitialized) bayesUpdateCardPlayed(mem.beliefMatrix, card);

  if (!JOKER_SUITS.includes(card.s as any)) {
    mem.remainingBySuit.set(card.s, Math.max(0, (mem.remainingBySuit.get(card.s)||0)-1));
  }
  if (isCuttingCard(card)) { mem.sevenPlayed.set(card.s, true); mem.cuttingCardsPlayed++; }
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
  if (mem.beliefMatrixInitialized) bayesUpdateDraw(mem.beliefMatrix, count, activeSuit);
  appendEvent(gameId, { type: 'DRAW', suit: activeSuit, count });
};

export const recordSuitRequest = (gameId: string, suit: string): void => {
  const mem = initMemory(gameId);
  mem.opponentRequestedSuits.set(suit, (mem.opponentRequestedSuits.get(suit)||0)+1);
  mem.opponentSuitRequestSequence.push(suit);
  mem.lastOpponentSuitRequest = suit;
  if (mem.beliefMatrixInitialized) bayesUpdateSuitRequest(mem.beliefMatrix, suit);
  appendEvent(gameId, { type: 'SUIT_REQ', suit });
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 6 — META-LEARNING WEIGHT TUNER
// ═══════════════════════════════════════════════════════════════════════════

const metaLearnWeights = (
  profile: PermanentOpponentProfile,
  aiWon: boolean,
  winMargin: number,
  weightSnapshot: Partial<typeof SCORING_WEIGHTS>,
): void => {
  if (!AI_CONFIG.metaLearningEnabled) return;
  const lr = AI_CONFIG.metaLearningRate;
  const direction = aiWon ? 1 : -1;
  const magnitude = Math.abs(winMargin) / 10;

  const updated: Partial<typeof SCORING_WEIGHTS> = { ...profile.calibratedWeights };

  for (const [key, val] of Object.entries(weightSnapshot)) {
    const current = (updated as any)[key] ?? (SCORING_WEIGHTS as any)[key] ?? val;
    const delta = direction * lr * magnitude * (val as number > 0 ? 1 : -1);
    const base = (SCORING_WEIGHTS as any)[key] ?? (val as number);
    (updated as any)[key] = Math.max(base * 0.5, Math.min(base * 1.5, current + delta));
  }

  profile.calibratedWeights = updated;
  profile.metaLearningVersion++;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 7 — POST-GAME LEARNING LOOP
// ═══════════════════════════════════════════════════════════════════════════

export const onGameEnd = (gameId: string, opponentId: string, aiWon: boolean): void => {
  const mem = gameMemoryStore.get(gameId);
  if (!mem) { deleteSession(gameId); return; }

  const profile = loadProfile(opponentId);
  const oppMoves = mem.moveLog.filter(m => m.playerId === opponentId);
  const aiMoves  = mem.moveLog.filter(m => m.playerId !== opponentId);
  const total = Math.max(oppMoves.length, 1);

  const earlyPens = oppMoves.filter(m => m.turn < total * 0.4 && isPenaltyCard(m.card)).length;
  profile.aggressionScore = updateSignal(profile.aggressionScore, earlyPens / Math.max(total, 1));

  const skipMoves = oppMoves.filter(m => isSkipCard(m.card));
  if (skipMoves.length > 0) {
    const avgSkipTurn = skipMoves.reduce((s,m)=>s+m.turn,0)/skipMoves.length/total;
    profile.avgSkipPlayTurn = updateSignal(profile.avgSkipPlayTurn, avgSkipTurn);
    profile.skipHoardingTendency = updateSignal(profile.skipHoardingTendency, avgSkipTurn > 0.6 ? 1 : 0);
  }

  const penMoves = oppMoves.filter(m => isPenaltyCard(m.card));
  if (penMoves.length > 0) {
    const avgPenTurn = penMoves.reduce((s,m)=>s+m.turn,0)/penMoves.length/total;
    profile.avgPenaltyPlayTurn = updateSignal(profile.avgPenaltyPlayTurn, avgPenTurn);
    profile.penaltyHoardingTendency = updateSignal(profile.penaltyHoardingTendency, avgPenTurn > 0.6 ? 1 : 0);
  } // <--- THIS BRACE WAS MISSING
  // ── Cutting ───────────────────────────────────────────────────────────
  const cutMoves = oppMoves.filter(m => isCuttingCard(m.card));
  profile.cuttingFrequency = updateSignal(profile.cuttingFrequency, cutMoves.length);
  if (cutMoves.length > 0) {
    const avgCutTurn = cutMoves.reduce((s,m)=>s+m.turn,0)/cutMoves.length/total;
    profile.avgCuttingTurn = updateSignal(profile.avgCuttingTurn, avgCutTurn);
    
    // NEW - Track if they hoard 7s
    profile.cuttingHoardingTendency = updateSignal(profile.cuttingHoardingTendency, avgCutTurn > 0.7 ? 1 : 0);

    for (const m of cutMoves) {
      if (!JOKER_SUITS.includes(m.card.s as any)) {
        profile.preferredCuttingSuits[m.card.s] = (profile.preferredCuttingSuits[m.card.s]||0)+1;
      }
    }
  }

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

  for (const [suit, count] of mem.avoidanceMatrix.entries()) {
    const wasVoid = count >= AI_CONFIG.voidConfirmationThreshold;
    if (ALL_SUITS.includes(suit as any)) {
      profile.suitVoidFrequency[suit] = updateSignal(profile.suitVoidFrequency[suit], wasVoid ? 1 : 0);
    }
  }

  for (const m of oppMoves) {
    if (isAce(m.card) && m.suit && ALL_SUITS.includes(m.suit as any)) {
      profile.preferredAceRequests[m.suit] = (profile.preferredAceRequests[m.suit]||0)+1;
    }
  }

  const highNormals = oppMoves.filter(m => isNormalCard(m.card) && m.card.v >= 10);
  if (highNormals.length > 0) {
    const avgHighTurn = highNormals.reduce((s,m)=>s+m.turn,0)/highNormals.length/total;
    profile.tendencyToHoardHighCards = updateSignal(profile.tendencyToHoardHighCards, avgHighTurn);
  }

  profile.counterPlayFrequency = updateSignal(
    profile.counterPlayFrequency,
    mem.opponentCounterPlayCount / Math.max(penMoves.length, 1)
  );

  const lastMoves = oppMoves.slice(-4);
  const lastSkip = lastMoves.filter(m => isSkipCard(m.card)).length;
  const lastPen  = lastMoves.filter(m => isPenaltyCard(m.card)).length;
  const lastNorm = lastMoves.filter(m => isNormalCard(m.card)).length;
  if (lastSkip >= 2)      profile.finishingStyle = 'SKIP_FINISH';
  else if (lastPen >= 2)  profile.finishingStyle = 'PENALTY_FINISH';
  else if (lastNorm >= 3) profile.finishingStyle = 'GRADUAL';
  else                    profile.finishingStyle = 'EXPLOSIVE';

  profile.winRateVsAI = updateSignal(profile.winRateVsAI, aiWon ? 0 : 1);

  if (mem.opponentSuitRequestSequence.length > 0) {
    const lastRequests = mem.opponentSuitRequestSequence.slice(-3);
    const dominant = lastRequests.filter(s => s === lastRequests[0]).length;
    if (dominant >= 2) profile.endgameTellSuit = lastRequests[0];
  }

  const aiLastHandSize = mem.aiHandSizeHistory[mem.aiHandSizeHistory.length - 1] || 0;
  const oppLastHandSize = mem.opponentHandSizeHistory[mem.opponentHandSizeHistory.length - 1] || 0;
  const winMargin = aiWon ? oppLastHandSize - aiLastHandSize : aiLastHandSize - oppLastHandSize;

  const weightSnapshot: Partial<typeof SCORING_WEIGHTS> = { ...SCORING_WEIGHTS };
  const replay: GameReplayEntry = {
    gameId, aiWon, turnsTotal: total,
    opponentFinishingSequence: oppMoves.slice(-4).map(m => m.card.v),
    opponentSuitTransitions: mem.opponentSuitRequestSequence,
    opponentSkipTiming: skipMoves.map(m => m.turn / total),
    opponentPenaltyTiming: penMoves.map(m => m.turn / total),
    opponentCuttingPlayed: cutMoves.length > 0,
    opponentFinalHandSize: (mem.opponentHandSizeHistory[mem.opponentHandSizeHistory.length-1] || 0),
    suitsWhereOpponentDrewMost: Array.from(mem.avoidanceMatrix.entries()).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([s])=>s),
    timestamp: new Date().toISOString(),
    aiScoringWeightsSnapshot: weightSnapshot,
    aiWinMargin: winMargin,
  };
  appendReplay(opponentId, replay);

  if (AI_CONFIG.metaLearningEnabled) {
    metaLearnWeights(profile, aiWon, winMargin, weightSnapshot);
  }

  const replays = loadReplays(opponentId);
  const finishVals: number[] = [];
  const finishSuits: string[] = [];
  for (const r of replays) {
    finishVals.push(...r.opponentFinishingSequence);
    finishSuits.push(...r.opponentSuitTransitions.slice(-2));
  }
  const valFreq: Record<number,number> = {};
  finishVals.forEach(v => { valFreq[v] = (valFreq[v]||0)+1; });
  profile.commonFinishingValues = Object.entries(valFreq).sort((a,b)=>+b[1]-+a[1]).slice(0,3).map(([v])=>+v);
  const suitFreq: Record<string,number> = {};
  finishSuits.forEach(s => { suitFreq[s] = (suitFreq[s]||0)+1; });
  profile.commonFinishingSuits = Object.entries(suitFreq).sort((a,b)=>b[1]-a[1]).slice(0,2).map(([s])=>s);

  profile.gamesPlayed++;
  profile.lastUpdated = new Date().toISOString();
  saveProfile(profile);
  gameMemoryStore.delete(gameId);
  deleteSession(gameId);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 8 — SELF-CALIBRATING WEIGHTS
// ═══════════════════════════════════════════════════════════════════════════

export const calibrateWeights = (opponentId: string): void => {
  const profile = loadProfile(opponentId);

  Object.assign(SCORING_WEIGHTS, {
    skipChainPotential: 20,
    opponentBlockingBonus: 40,
    emergencyDisruptionBonus: 50,
    cuttingOnly: 15,
    suitStripBonus: 120,
    ambushDefenseBonus: 120,
    cuttingDefenseBonus: 150,
    proactiveCutAvoidanceBonus: 120,
    tempoControlBonus: 35,
    deckDepletionPenaltyMultiplier: 1.0,
  });

  if (AI_CONFIG.metaLearningEnabled && profile.calibratedWeights) {
    for (const [key, val] of Object.entries(profile.calibratedWeights)) {
      if ((SCORING_WEIGHTS as any)[key] !== undefined) {
        (SCORING_WEIGHTS as any)[key] = val;
      }
    }
  }

  const panic       = sigVal(profile.panicThreshold);
  const aggression  = sigVal(profile.aggressionScore);
  const counterFreq = sigVal(profile.counterPlayFrequency);
  const skipHoard   = sigVal(profile.skipHoardingTendency);
  const cutFreq     = sigVal(profile.cuttingFrequency, 1) / 3;
  const cutHoard    = sigVal(profile.cuttingHoardingTendency); // NEW
  const hoardsHigh  = sigVal(profile.tendencyToHoardHighCards);

  if (panic > 0.6)      SCORING_WEIGHTS.skipChainPotential = Math.round(20 + panic * 30);
  if (panic > 0.6)      SCORING_WEIGHTS.opponentBlockingBonus = Math.round(40 + panic * 30);
  if (aggression > 0.55) SCORING_WEIGHTS.penaltyNeutralization = 50;
  if (counterFreq < 0.25) SCORING_WEIGHTS.penaltyChainBonus = 130;
  if (skipHoard > 0.65)  SCORING_WEIGHTS.ambushDefenseBonus = 180;
  if (cutFreq > 0.5)     SCORING_WEIGHTS.cuttingDefenseBonus = 200;
  if (hoardsHigh > 0.6)  SCORING_WEIGHTS.suitStripBonus = 180;
  if (sigVal(profile.winRateVsAI) < 0.3) SCORING_WEIGHTS.cuttingOnly = 25;
  
  // NEW - Adjust heavily against 7-hoarders
  if (cutHoard > 0.6) {
    SCORING_WEIGHTS.proactiveCutAvoidanceBonus = 200;
    SCORING_WEIGHTS.cuttingDefenseBonus = 250;
  }

  const voidSig = Object.entries(profile.suitVoidFrequency)
    .sort((a,b) => sigVal(b[1] as any) - sigVal(a[1] as any))[0];
  if (voidSig && sigVal(voidSig[1] as any) > 0.5) SCORING_WEIGHTS.voidExploitBonus = 200;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 9 — SUIT STRIP PLANNER
// ═══════════════════════════════════════════════════════════════════════════

const planSuitStrip = (hand: Card[], gameState: GameState, playerId: string): SuitStripPlan | null => {
  const rules = gameState.rules || 'JOKERS';
  let bestPlan: SuitStripPlan | null = null;
  let bestScore = -1;

  for (const suit of ALL_SUITS) {
    const suitCards = hand.filter(c => c.s === suit && isNormalCard(c, rules)).sort((a,b) => a.v - b.v);
    if (suitCards.length < AI_CONFIG.suitStripMinCards) continue;

    const highCard = suitCards[suitCards.length - 1];
    let bridgeCard: Card | null = null;
    let bridgeSuit: string | null = null;

    for (const otherSuit of ALL_SUITS) {
      if (otherSuit === suit) continue;
      const bridge = hand.find(c =>
        c.s === otherSuit && Math.abs(c.v - highCard.v) <= AI_CONFIG.connectorBridgeWindow && isNormalCard(c, rules)
      );
      if (bridge) { bridgeCard = bridge; bridgeSuit = otherSuit; break; }
    }

    const planScore = suitCards.length * 10 + (bridgeCard ? 15 : 0);
    if (planScore > bestScore) {
      bestScore = planScore;
      bestPlan = { targetSuit: suit, cardsToPlay: suitCards, bridgeCard, bridgeSuit, turnsRemaining: suitCards.length + (bridgeCard ? 1 : 0) };
    }
  }
  return bestPlan;
};

const isStripCard  = (card: Card, plan: SuitStripPlan | null): boolean =>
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
//  SECTION 10 — HAND COMPRESSION ANALYSER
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
    const hasSkip     = cards.some(isSkipCard);
    const hasPenalty  = cards.some(c => isPenaltyCard(c, rules));
    const hasHighNorm = cards.some(c => isNormalCard(c, rules) && c.v >= 10);
    const strength = (cards.length / 13) * 0.5 + (hasSkip ? 0.2 : 0) + (hasPenalty ? 0.15 : 0) + (hasHighNorm ? 0.15 : 0);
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
  return clusters.sort((a,b) => b.strength - a.strength);
};

const getCardCluster = (card: Card, clusters: HandCluster[]): HandCluster | null =>
  clusters.find(cl => cl.cards.some(c => cardKey(c) === cardKey(card))) || null;

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 11 — FINISH PLAN BUILDER
// ═══════════════════════════════════════════════════════════════════════════

const buildFinishPlan = (hand: Card[], gameState: GameState, playerId: string): FinishPlan | null => {
  if (hand.length > 5) return null;
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const skips     = hand.filter(isSkipCard);
  const penalties = hand.filter(c => isPenaltyCard(c, rules) && !isAce(c));
  const aces      = hand.filter(c => isAce(c) && !actsAsMasterCard(c, rules));
  const normals   = hand.filter(c => isNormalCard(c, rules)).sort((a,b) => b.v - a.v);
  const sequence  = [...skips, ...penalties, ...aces, ...normals];
  if (sequence.length !== hand.length) return null;
  const readiness = hand.length <= 2 ? 1.0 : hand.length <= 3 ? 0.8 : (hand.length <= 5 && minOpp <= 3) ? 0.9 : 0.5;
  return { cards: sequence, expectedTurns: sequence.length, readiness };
};

const isFinishCard = (card: Card, plan: FinishPlan | null, hand: Card[]): boolean => {
  if (!plan || plan.readiness < 0.7) return false;
  const cardIdx = plan.cards.findIndex(c => cardKey(c) === cardKey(card));
  return cardIdx > 0;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 12 — PROBABILISTIC HAND RECONSTRUCTION
// ═══════════════════════════════════════════════════════════════════════════

const suitProbability = (gameState: GameState, playerId: string, suit: string, opponentId?: string): number => {
  const mem = initMemory(gameState.gameId);
  if (mem.sevenPlayed.get(suit)) return 0.08;
  const avoidances = mem.avoidanceMatrix.get(suit) || 0;
  if (avoidances >= AI_CONFIG.voidConfirmationThreshold * 2) return 0.03;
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

const reconstructOpponentHand = (
  gameState: GameState, playerId: string, opponentId?: string,
): Array<{ card: Card; probability: number }> => {
  const mem = initMemory(gameState.gameId);

  if (!mem.beliefMatrixInitialized) {
    mem.beliefMatrix = buildInitialBeliefMatrix(gameState, playerId);
    mem.beliefMatrixInitialized = true;
  }

  const aiHandKeys = new Set(gameState.players[playerId].hand.map(cardKey));
  const profile = opponentId ? loadProfile(opponentId) : null;
  const candidates: Array<{ card: Card; probability: number }> = [];

  for (const key of mem.ghostDeck) {
    if (aiHandKeys.has(key)) continue;
    const [vStr, s] = key.split('-');
    const v = parseInt(vStr);
    const card: Card = { v, s };

    const belief = mem.beliefMatrix.get(key);
    let prob = belief ? belief.pHand : (
      JOKER_SUITS.includes(s as any) ? 0.4 : suitProbability(gameState, playerId, s, opponentId)
    );

    if (isSkipCard(card)) {
      const skipsRemaining = TOTAL_SKIP_CARDS - mem.skipCardsPlayed;
      if (profile && sigVal(profile.skipHoardingTendency) > 0.6) prob = Math.min(0.9, prob * 1.4);
      prob = Math.min(0.9, prob * (skipsRemaining / Math.max(TOTAL_SKIP_CARDS, 1)));
    }
    if (isCuttingCard(card)) {
      const cutsRemaining = TOTAL_CUTTING_CARDS - mem.cuttingCardsPlayed;
      if (profile && sigVal(profile.cuttingHoardingTendency) > 0.6) prob = Math.min(0.9, prob * 1.5); // Boost if they hoard
      prob *= cutsRemaining / Math.max(TOTAL_CUTTING_CARDS, 1);
    }

    if (profile && !JOKER_SUITS.includes(s as any)) {
      const bias = sigVal(profile.suitBias[s], 0.25);
      prob = Math.min(0.95, prob * (bias / 0.25));
    }

    candidates.push({ card, probability: Math.max(0.01, Math.min(0.95, prob)) });
  }

  return candidates.sort((a,b) => b.probability - a.probability);
};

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
  return (mem.avoidanceMatrix.get(suit) || 0) >= AI_CONFIG.voidConfirmationThreshold;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 13 — THEORY OF MIND LAYER
// ═══════════════════════════════════════════════════════════════════════════

const updateTheoryOfMind = (
  mem: GameMemory,
  playerId: string,
  gameState: GameState,
): void => {
  if (!AI_CONFIG.tomEnabled) return;

  const aiMoves = mem.moveLog.filter(m => m.playerId === playerId);
  const suitPlayCounts: Record<string, number> = { H: 0, D: 0, S: 0, C: 0 };
  let totalAiPlays = 0;

  for (const m of aiMoves) {
    if (!JOKER_SUITS.includes(m.card.s as any) && suitPlayCounts[m.card.s] !== undefined) {
      suitPlayCounts[m.card.s]++;
      totalAiPlays++;
    }
  }

  for (const suit of ALL_SUITS) {
    if (totalAiPlays > 0) {
      const observedFreq = suitPlayCounts[suit] / totalAiPlays;
      const current = mem.tomOpponentBelievesAiHas.get(suit) || 0.5;
      const updated = ewma(current, observedFreq > 0.3 ? 0.8 : observedFreq < 0.1 ? 0.1 : 0.5);
      mem.tomOpponentBelievesAiHas.set(suit, updated);
    }
    if (mem.tomDeceptionPlayed && mem.tomDeceptionSuit === suit) {
      const current = mem.tomOpponentBelievesAiHas.get(suit) || 0.5;
      mem.tomOpponentBelievesAiHas.set(suit, Math.min(0.95, current * 1.5));
    }
  }
};

const evaluateDeceptionPlay = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): Card | null => {
  if (!AI_CONFIG.tomEnabled) return null;
  if (Math.random() > AI_CONFIG.deceptionProbability) return null;
  const mem = initMemory(gameState.gameId);
  const rules = gameState.rules || 'JOKERS';

  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (minOpp <= 3 || hand.length <= 3) return null;

  let targetSuit: string | null = null;
  let lowestBelief = 0.4;
  for (const suit of ALL_SUITS) {
    const belief = mem.tomOpponentBelievesAiHas.get(suit) || 0.5;
    if (belief < lowestBelief) {
      lowestBelief = belief;
      targetSuit = suit;
    }
  }
  if (!targetSuit) return null;

  const deceptionCandidates = hand.filter(c =>
    c.s === targetSuit && isNormalCard(c, rules) && c.v <= 6 && canPlayCard(c, gameState).canPlay
  );
  if (deceptionCandidates.length === 0) return null;

  mem.tomDeceptionPlayed = true;
  mem.tomDeceptionSuit = targetSuit;
  return deceptionCandidates[0];
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 14 — SQUEEZE ORCHESTRATION
// ═══════════════════════════════════════════════════════════════════════════

const detectSqueezeOpportunity = (
  hand: Card[],
  gameState: GameState,
  playerId: string,
): SqueezeOpportunity | null => {
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  if (minOpp > 6) return null;

  for (const suit of ALL_SUITS) {
    if (!isConfirmedVoid(gameState.gameId, suit)) continue;
    const suitCards = hand.filter(c => c.s === suit && !isAce(c));
    if (suitCards.length === 0) continue;
    const aceCard = hand.find(c => isAce(c) && !actsAsMasterCard(c, rules) && canPlayCard(c, gameState).canPlay) || null;
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    const alreadyOnSuit = currentSuit === suit;
    const readiness = alreadyOnSuit ? 0.95 : aceCard ? 0.85 : 0.3;
    return { voidSuit: suit, aceCard, suitCards: suitCards.sort((a,b) => b.v - a.v), readiness };
  }
  return null;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 15 — AMBUSH DETECTOR
// ═══════════════════════════════════════════════════════════════════════════

const getDecayedDrought = (mem: GameMemory): number => {
  const turnsSince = mem.turnNumber - mem.opponentTurnsWithoutSpecialTimestamp;
  return mem.opponentTurnsWithoutSpecial * Math.exp(-0.08 * Math.max(0, turnsSince - mem.opponentTurnsWithoutSpecial));
};

const updateAmbushDetector = (gameState: GameState, playerId: string, opponentId?: string): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const profile = opponentId ? loadProfile(opponentId) : null;

  const skipsRemaining = TOTAL_SKIP_CARDS - mem.skipCardsPlayed;
  const totalUnseenCards = mem.ghostDeck.size;
  const oppShare = totalUnseenCards > 0 ? oppHandSize / (oppHandSize + (gameState.deck?.length || 0)) : 0;
  const pSkipInPool = totalUnseenCards > 0 ? skipsRemaining / totalUnseenCards : 0;
  let pOppHoldsSkip = pSkipInPool * oppShare * 2;

  const drought = getDecayedDrought(mem);
  if (drought >= AI_CONFIG.skipDroughtThreshold) {
    pOppHoldsSkip = Math.min(0.9, pOppHoldsSkip * (1 + drought / 10));
  }
  if (profile && sigVal(profile.skipHoardingTendency) > 0.6) {
    pOppHoldsSkip = Math.min(0.9, pOppHoldsSkip * 1.35);
  }
  if (oppHandSize <= 3 && pOppHoldsSkip > 0.3) pOppHoldsSkip = Math.min(0.95, pOppHoldsSkip * 1.5);

  const wasAlert = mem.ambushAlertActive;
  mem.ambushAlertActive = pOppHoldsSkip >= AI_CONFIG.ambushAlertThreshold;
  if (mem.ambushAlertActive) {
    mem.ambushAlertSuit = mem.lastOpponentSuitRequest || (gameState.chosenSuit || gameState.currentCard?.s) || null;
  } else if (!mem.ambushAlertActive && wasAlert) {
    mem.ambushAlertSuit = null;
  }
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 16 — CUTTING DETECTION
// ═══════════════════════════════════════════════════════════════════════════

const updateCuttingDetector = (gameState: GameState, playerId: string, opponentId?: string): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const aiHandSize = gameState.players[playerId].hand.length;
  const profile = opponentId ? loadProfile(opponentId) : null;

  let maxRisk = 0;
  let maxRiskSuit: string | null = null;

  for (const suit of ALL_SUITS) {
    if (mem.sevenPlayed.get(suit)) continue;
    let fusedScore = 0;

    const handDiff = aiHandSize - oppHandSize;
    const sigA = handDiff > 0 ? Math.min(0.8, handDiff / 5) : 0;
    fusedScore += sigA * 0.25;

    const suitReqs = mem.opponentRequestedSuits.get(suit) || 0;
    const totalReqs = Array.from(mem.opponentRequestedSuits.values()).reduce((s,v)=>s+v,0);
    const sigB = totalReqs > 0 ? Math.min(0.9, (suitReqs / totalReqs) * 2.5) : 0;
    fusedScore += sigB * 0.25;

    const otherAvoidance = ALL_SUITS.filter(s=>s!==suit).map(s=>mem.avoidanceMatrix.get(s)||0).reduce((s,v)=>s+v,0);
    const thisAvoidance = mem.avoidanceMatrix.get(suit) || 0;
    const sigC = otherAvoidance > 0 && thisAvoidance === 0 ? Math.min(0.8, otherAvoidance / 6) : 0;
    fusedScore += sigC * 0.20;

    const sevensInGhost = Array.from(mem.ghostDeck).filter(k => k.startsWith(`${CUTTING_VALUE}-`)).length;
    const sevenInThisSuit = mem.ghostDeck.has(`${CUTTING_VALUE}-${suit}`);
    const sigD = sevenInThisSuit ? (1 - (sevensInGhost / TOTAL_CUTTING_CARDS)) * 0.7 : 0;
    fusedScore += sigD * 0.20;

    const sigE = profile ? Math.min(0.8, sigVal(profile.cuttingFrequency, 1) / 3) : 0;
    const preferredCut = profile ? (profile.preferredCuttingSuits[suit] || 0) / Math.max(1, sigVal(profile.cuttingFrequency, 1)) : 0;
    fusedScore += (sigE + preferredCut * 0.2) * 0.10;

    if (mem.beliefMatrixInitialized) {
      const sevenKey = `${CUTTING_VALUE}-${suit}`;
      const belief = mem.beliefMatrix.get(sevenKey);
      if (belief) fusedScore = Math.min(0.95, fusedScore + belief.pHand * 0.15);
    }

    const existingSusp = mem.opponentCuttingSuspicion.get(suit) || 0;
    fusedScore = Math.min(0.95, fusedScore + existingSusp * 0.15);

    if (fusedScore > maxRisk) { maxRisk = fusedScore; maxRiskSuit = suit; }
  }

  mem.cutRiskScore = maxRisk;
  mem.cutRiskSuit = maxRiskSuit;
  if (maxRisk >= AI_CONFIG.cuttingCriticalThreshold)   mem.cutRiskLevel = 'CRITICAL';
  else if (maxRisk >= AI_CONFIG.cuttingAlertThreshold) mem.cutRiskLevel = 'ALERT';
  else if (maxRisk >= 0.35)                            mem.cutRiskLevel = 'WATCH';
  else                                                 mem.cutRiskLevel = 'NONE';
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 17 — OPPONENT INTENT MODELLER
// ═══════════════════════════════════════════════════════════════════════════

const updateOpponentIntent = (gameState: GameState, playerId: string, opponentId?: string): void => {
  const mem = initMemory(gameState.gameId);
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const oppHandSize = Math.min(...opps.map(p => p.hand.length));
  const profile = opponentId ? loadProfile(opponentId) : null;

  const scores: Record<OpponentIntent, number> = {
    UNKNOWN: 0, FINISHING: 0, LOADING_SKIP: 0, PENALTY_BUILD: 0,
    SUIT_LOCK: 0, CUTTING_SETUP: 0, BLUFFING: 0, DEFENDING: 0,
  };

  if (oppHandSize <= 3) { scores.FINISHING += 0.6; if (oppHandSize <= 2) scores.FINISHING += 0.3; }

  const drought = getDecayedDrought(mem);
  if (drought >= AI_CONFIG.skipDroughtThreshold) {
    scores.LOADING_SKIP += 0.4;
    if (oppHandSize <= 5) scores.LOADING_SKIP += 0.3;
  }
  if (profile && sigVal(profile.skipHoardingTendency) > 0.65) scores.LOADING_SKIP += 0.2;

  const unseenSkips = Array.from(mem.ghostDeck).filter(k => { const v = parseInt(k.split('-')[0]); return SKIP_VALUES.includes(v); }).length;
  if (unseenSkips >= 4) scores.LOADING_SKIP += 0.2;

  const unseenPenalties = Array.from(mem.ghostDeck).filter(k => { const v = parseInt(k.split('-')[0]); return [2,3,50].includes(v); }).length;
  if (unseenPenalties >= 5 && mem.opponentPenaltyDrawTotal < 3) scores.PENALTY_BUILD += 0.3;
  if (profile && sigVal(profile.penaltyHoardingTendency) > 0.6) scores.PENALTY_BUILD += 0.2;

  if (mem.opponentSuitRequestSequence.length >= 3) {
    const lastReqs = mem.opponentSuitRequestSequence.slice(-4);
    const mostCommon = lastReqs.sort((a,b) => lastReqs.filter(x=>x===b).length - lastReqs.filter(x=>x===a).length)[0];
    const freq = lastReqs.filter(x => x === mostCommon).length / lastReqs.length;
    if (freq >= 0.75) scores.SUIT_LOCK += 0.5;
  }

  if (mem.cutRiskLevel === 'CRITICAL') scores.CUTTING_SETUP += 0.7;
  else if (mem.cutRiskLevel === 'ALERT') scores.CUTTING_SETUP += 0.4;

  const uniqueRequests = new Set(mem.opponentSuitRequestSequence.slice(-6)).size;
  if (uniqueRequests >= 4) scores.BLUFFING += 0.4;

  if (mem.opponentConsecutiveDraws >= 3) scores.DEFENDING += 0.5;
  if (mem.opponentPenaltyDrawTotal >= 8) scores.DEFENDING += 0.2;

  const entries = Object.entries(scores) as [OpponentIntent, number][];
  entries.sort((a,b) => b[1] - a[1]);
  const [topIntent, topScore] = entries[0];
  mem.detectedIntent = topScore > 0.25 ? topIntent : 'UNKNOWN';
  mem.intentConfidence = Math.min(1, topScore);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 18 — TEMPO CONTROLLER
// ═══════════════════════════════════════════════════════════════════════════

export const recordTempoEvent = (gameId: string, event: 'AI_SKIP' | 'AI_PENALTY_XFER' | 'AI_SUIT_CHANGE' | 'AI_DREW' | 'OPP_SKIP' | 'OPP_SUIT_CHANGE'): void => {
  const mem = initMemory(gameId);
  const tempoMap: Record<string, number> = {
    'AI_SKIP': 1, 'AI_PENALTY_XFER': 0.8, 'AI_SUIT_CHANGE': 0.5,
    'AI_DREW': -0.6, 'OPP_SKIP': -1, 'OPP_SUIT_CHANGE': -0.4,
  };
  const delta = tempoMap[event] || 0;
  mem.tempoHistory.push(delta);
  mem.tempoScore = ewmaFast(mem.tempoScore, delta);
};

const getTempoScore = (gameId: string): number => initMemory(gameId).tempoScore;

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 19 — OPPONENT TRACKING
// ═══════════════════════════════════════════════════════════════════════════

export const trackOpponentMove = (
  gameState: GameState, playerId: string, opponentId: string, playedCard: Card, suit?: string,
): void => {
  if (playerId === opponentId) return;
  const rules = gameState.rules || 'JOKERS';
  const mem = initMemory(gameState.gameId);
  const s = playedCard.s;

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

  if (gameState.activePenaltyCount > 0 && isPenaltyCard(playedCard, rules)) {
    mem.opponentCounterPlayCount++;
    mem.opponentConsecutiveDraws = 0;
  }

  if (isSkipCard(playedCard) || isPenaltyCard(playedCard, rules) || isCuttingCard(playedCard)) {
    mem.opponentTurnsWithoutSpecial = 0;
    mem.opponentTurnsWithoutSpecialTimestamp = mem.turnNumber;
  } else {
    mem.opponentTurnsWithoutSpecial++;
  }

  _recordCard(mem, playedCard, true);
  appendEvent(gameState.gameId, { type: 'CARD', card: playedCard, opp: true });

  if ((isAce(playedCard) || isJoker(playedCard)) && suit) {
    recordSuitRequest(gameState.gameId, suit);
    recordTempoEvent(gameState.gameId, 'OPP_SUIT_CHANGE');
  }
  if (isSkipCard(playedCard)) recordTempoEvent(gameState.gameId, 'OPP_SKIP');

  const oppHandSize = gameState.players[opponentId]?.hand?.length || 0;
  mem.opponentHandSizeHistory.push(oppHandSize);
  mem.moveLog.push({ turn: mem.turnNumber, playerId: opponentId, card: playedCard, suit, handSizeBefore: oppHandSize });

  updateCuttingDetector(gameState, playerId, opponentId);
  updateAmbushDetector(gameState, playerId, opponentId);
  updateOpponentIntent(gameState, playerId, opponentId);
  updateTheoryOfMind(mem, playerId, gameState);
};

export const trackOpponentDraw = (gameState: GameState, count: number): void => {
  const activeSuit = gameState.chosenSuit || gameState.currentCard?.s || '';
  recordOpponentDraw(gameState.gameId, activeSuit, count);
  const mem = initMemory(gameState.gameId);
  mem.opponentConsecutiveDraws += count;
  recordTempoEvent(gameState.gameId, 'AI_SKIP');
};

const getSuspicionLevel = (gameState: GameState, suit: string): number => {
  const mem = initMemory(gameState.gameId);
  if (mem.sevenPlayed.get(suit)) return 0;
  const base = mem.opponentCuttingSuspicion.get(suit) || 0;
  const penPlays = mem.opponentPenaltyPlaysInSuit.get(suit) || 0;
  return Math.min(1.0, base + Math.min(0.3, penPlays * 0.15));
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 20 — CARD VALIDATION
// ═══════════════════════════════════════════════════════════════════════════

export const canPlayCard = (card: Card, gameState: GameState): { canPlay: boolean; result: any } => {
  const result = getNextAction({
    prevCard: gameState.currentCard, playedCard: card, selectedSuit: gameState.chosenSuit as any,
    isPenaltyActive: gameState.activePenaltyCount > 0, currentPenaltyCount: gameState.activePenaltyCount,
    nextPlayerPenaltyCount: 0, rules: gameState.rules || 'JOKERS',
  });
  return { canPlay: result.valid && result.type !== NextActionType.INVALID_MOVE, result };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 21 — GAME PHASE & STATE HELPERS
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

export const isSafeToCondense = (gameState: GameState, playerId: string): boolean => {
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

const hasReservedFinishingCombo = (gameState: GameState, playerId: string): { hasCombo: boolean; cards: Card[]; suit: string } => {
  const hand = gameState.players[playerId]?.hand || [];
  const rules = gameState.rules || 'JOKERS';
  for (const suit of BLACK_SUITS) {
    const sc = hand.filter(c => c.s === suit);
    const strong = sc.filter(c => isSkipCard(c) || (c.v >= 8 && isNormalCard(c, rules)));
    if (strong.length >= 2) return { hasCombo: true, cards: strong, suit };
  }
  return { hasCombo: false, cards: [], suit: '' };
};

export const shouldAvoidCutting = (gameState: GameState, playerId: string, card: Card): boolean => {
  if (!isCuttingCard(card)) return false;
  const hand = gameState.players[playerId].hand;
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const rules = gameState.rules || 'JOKERS';
  if (minOpp < hand.length) return true;
  
  // NEW: Ensure high-value cards are released BEFORE cutting
  // (Penalties, 2, 3, 50, Jokers, 15 of S, all 15s)
  const hasHighValueBaggage = hand.some(c => {
    if (cardKey(c) === cardKey(card)) return false; // Ignore the 7 itself
    if (isPenaltyCard(c, rules)) return true; // Covers 2, 3, 50, Jokers
    if (isAce(c)) return true; // Covers 15 of S (60) and regular 15s
    return false;
  });
  if (hasHighValueBaggage) return true;

  if (calculateHandPoints(hand, rules) > minOpp * 8 * 1.2) return true;
  if (cuttingRisk(gameState, playerId, card.s) > 0.55) return true;
  return false;
};

export const getMostThreateningOpponent = (gameState: GameState, playerId: string): string | null => {
  const opps = Object.keys(gameState.players).filter(id => id !== playerId);
  if (opps.length <= 1) return opps[0] || null;
  let maxThreat = -1;
  let mostDangerous: string | null = null;
  for (const id of opps) {
    const handSize = gameState.players[id]?.hand?.length || 99;
    const profile = loadProfile(id);
    const skipHoard = sigVal(profile.skipHoardingTendency);
    const penHoard  = sigVal(profile.penaltyHoardingTendency);
    const threat = (1 / Math.max(handSize, 1)) * 10 + skipHoard * 3 + penHoard * 2 + sigVal(profile.aggressionScore) * 2;
    if (threat > maxThreat) { maxThreat = threat; mostDangerous = id; }
  }
  return mostDangerous;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 22 — ENHANCED CARD EVALUATION
// ═══════════════════════════════════════════════════════════════════════════

export const evaluateCard = (
  card: Card, gameState: GameState, playerId: string, opponentId?: string,
  context?: { stripPlan?: SuitStripPlan | null; finishPlan?: FinishPlan | null; clusters?: HandCluster[] },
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
  const depletionMult = getDeckDepletionMultiplier(gameState);

  let score = SCORING_WEIGHTS.handReduction;

  // ── AMBUSH DEFENSE ────────────────────────────────────────────────────
  if (mem.ambushAlertActive) {
    const ambushSuit = mem.ambushAlertSuit;
    if (isAce(card) && !actsAsMasterCard(card, rules)) score += SCORING_WEIGHTS.ambushDefenseBonus;
    if (isPenaltyCard(card, rules) && canPlayCard(card, gameState).result.type === NextActionType.TRANSFER_PENALTY) {
      score += SCORING_WEIGHTS.ambushDefenseBonus * 0.6;
    }
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit === ambushSuit && isNormalCard(card, rules) && card.s === ambushSuit) score -= 60;
  }

  // ── CUTTING DEFENSE ───────────────────────────────────────────────────
  if ((mem.cutRiskLevel === 'CRITICAL' || mem.cutRiskLevel === 'ALERT') && mem.cutRiskSuit) {
    const riskSuit = mem.cutRiskSuit;
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit === riskSuit) {
      if (isAce(card) && !actsAsMasterCard(card, rules)) score += SCORING_WEIGHTS.cuttingDefenseBonus;
      if (isNormalCard(card, rules) && card.s === riskSuit) {
        score -= mem.cutRiskLevel === 'CRITICAL' ? 500 : 100;
      }
    }
  }

  // ── PROACTIVE CUT AVOIDANCE (Suicide Check) (NEW v6.1) ───────────────
  if (!JOKER_SUITS.includes(card.s as any)) {
    const holdsSeven = hand.some(c => c.v === CUTTING_VALUE && c.s === card.s);
    const sevenPlayed = mem.sevenPlayed.get(card.s);
    if (!holdsSeven && !sevenPlayed && minOpp <= 3) {
      // Extremely dangerous to play into this suit if opponent holds few cards
      score -= 150 + (3 - minOpp) * 100; 
      if (opponentId) {
        const prof = loadProfile(opponentId);
        if (sigVal(prof.cuttingHoardingTendency) > 0.6) score -= 150;
      }
    }
  }

  if (mem.cutRiskLevel === 'WATCH') {
    const riskSuit = mem.cutRiskSuit;
    if (riskSuit && card.s === riskSuit && isNormalCard(card, rules)) {
      score -= SCORING_WEIGHTS.proactiveCutAvoidanceBonus * 0.5;
    }
    if (riskSuit && card.s !== riskSuit && isNormalCard(card, rules)) {
      score += SCORING_WEIGHTS.proactiveCutAvoidanceBonus * 0.2;
    }
  }

  // ── SQUEEZE ORCHESTRATION ─────────────────────────────────────────────
  if (mem.activeSqueezeOpportunity) {
    const sq = mem.activeSqueezeOpportunity;
    if (sq.readiness >= 0.7) {
      if (cardKey(card) === (sq.aceCard ? cardKey(sq.aceCard) : '')) {
        score += SCORING_WEIGHTS.squeezeOrchestrationBonus;
      }
      if (card.s === sq.voidSuit && isNormalCard(card, rules)) {
        score += SCORING_WEIGHTS.squeezeOrchestrationBonus * 0.5;
      }
    }
  }

  // ── INTENT COUNTER ────────────────────────────────────────────────────
  if (mem.detectedIntent !== 'UNKNOWN' && mem.intentConfidence > 0.4) {
    switch (mem.detectedIntent) {
      case 'FINISHING':
        if (isSkipCard(card) || isPenaltyCard(card, rules)) score += SCORING_WEIGHTS.intentCounterBonus;
        break;
      case 'LOADING_SKIP':
        if (isAce(card) && !actsAsMasterCard(card, rules)) score += SCORING_WEIGHTS.intentCounterBonus * 0.8;
        break;
      case 'PENALTY_BUILD':
        if (isAce(card)) score += SCORING_WEIGHTS.intentCounterBonus * 0.6;
        if (actsAsMasterCard(card, rules) && gameState.activePenaltyCount === 0) score -= 50;
        break;
      case 'SUIT_LOCK': {
        const lockSuit = mem.lastOpponentSuitRequest;
        if (lockSuit && card.s !== lockSuit && isNormalCard(card, rules)) score += 30;
        break;
      }
      case 'CUTTING_SETUP':
        if (isNormalCard(card, rules) && card.s === mem.cutRiskSuit) score -= 150;
        break;
      case 'BLUFFING':
        score += SCORING_WEIGHTS.tomCounterBonus * 0.3;
        break;
    }
  }

  // ── THEORY OF MIND COUNTER ────────────────────────────────────────────
  if (AI_CONFIG.tomEnabled) {
    const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
    if (currentSuit) {
      const oppBelief = mem.tomOpponentBelievesAiHas.get(currentSuit) || 0.5;
      if (oppBelief < 0.3 && isAce(card) && !actsAsMasterCard(card, rules)) {
        score += SCORING_WEIGHTS.tomCounterBonus;
      }
      if (oppBelief > 0.7 && isNormalCard(card, rules) && card.s === currentSuit) {
        score += SCORING_WEIGHTS.tomCounterBonus * 0.4;
      }
    }
  }

  // ── TEMPO CONTROL ─────────────────────────────────────────────────────
  const tempo = mem.tempoScore;
  if (tempo < -0.3) {
    if (isSkipCard(card)) score += SCORING_WEIGHTS.tempoControlBonus;
    if (isPenaltyCard(card, rules) && result.type === NextActionType.TRANSFER_PENALTY) score += SCORING_WEIGHTS.tempoControlBonus * 0.8;
    if (isAce(card)) score += SCORING_WEIGHTS.tempoControlBonus * 0.5;
  }

  if (context?.finishPlan && isFinishCard(card, context.finishPlan, hand)) score += SCORING_WEIGHTS.delayedFinisherPenalty;

  // ── SUIT STRIP ────────────────────────────────────────────────────────
  if (context?.stripPlan) {
    if (isStripCard(card, context.stripPlan)) {
      const sp = context.stripPlan!;
      if (sp.cardsToPlay.length > 0 && cardKey(card) === cardKey(sp.cardsToPlay[0])) score += SCORING_WEIGHTS.suitStripBonus;
      else score += SCORING_WEIGHTS.suitStripBonus * 0.6;
    }
    if (isBridgeCard(card, context.stripPlan)) {
      const stripComplete = context.stripPlan!.cardsToPlay.length <= 1;
      score += stripComplete ? SCORING_WEIGHTS.connectorPreservationBonus * 2 : SCORING_WEIGHTS.delayedFinisherPenalty * 1.5;
    }
  }

  // ── HAND COMPRESSION ──────────────────────────────────────────────────
  if (context?.clusters) {
    const cluster = getCardCluster(card, context.clusters);
    if (!cluster) score += 30;
    else if (cluster.strength > 0.5 && phase !== 'LATE') score += SCORING_WEIGHTS.handCompressionBonus;
  }

  // ── SKIP BANKING ──────────────────────────────────────────────────────
  if (isSkipCard(card)) {
    const isEmergency = minOpp <= 2;
    const cuttingCardsInHand = hand.filter(isCuttingCard);
    const skipsInHand = hand.filter(isSkipCard);
    const handAfterSkip = hand.length - 1;
    const skipToCutCombo =
      cuttingCardsInHand.length >= 1 && skipsInHand.length >= 1 && handAfterSkip <= 3 &&
      !shouldAvoidCutting(gameState, playerId, cuttingCardsInHand[0]);
    const opponentFinishing = mem.detectedIntent === 'FINISHING' || mem.detectedIntent === 'LOADING_SKIP';
    const latePhaseEmergency = phase === 'LATE' && minOpp <= 3;

    if (!isEmergency && !skipToCutCombo && !opponentFinishing && !latePhaseEmergency) {
      const bankPenalty = phase === 'EARLY' ? 400 : phase === 'MID' && hand.length > AI_CONFIG.skipBankThreshold ? 200 : SCORING_WEIGHTS.skipBankingBonus;
      score -= bankPenalty;
    } else if (skipToCutCombo) {
      score += 80;
    }
  }

  // ── SUSPICION / CUTTING RISK ──────────────────────────────────────────
  if (!JOKER_SUITS.includes(card.s as any)) {
    const susp = getSuspicionLevel(gameState, card.s);
    const cut  = cuttingRisk(gameState, playerId, card.s);
    const void_ = isConfirmedVoid(gameState.gameId, card.s);
    if (void_) score += 30;
    else {
      if (susp >= AI_CONFIG.suspicionThreshold) score += SCORING_WEIGHTS.suspicionPenalty * susp;
      if (cut > 0.5) score += SCORING_WEIGHTS.vulnerableCardPenalty * cut;
    }

    // NEW: PROACTIVE CUT AVOIDANCE (Suicide Check)
    const holdsSeven = hand.some(c => c.v === CUTTING_VALUE && c.s === card.s);
    const sevenPlayed = mem.sevenPlayed.get(card.s);
    if (!holdsSeven && !sevenPlayed && minOpp <= 3) {
      // Extremely dangerous to play into this suit if opponent holds few cards
      score -= 150 + (3 - minOpp) * 100; 
      if (opponentId) {
        const prof = loadProfile(opponentId);
        if (sigVal(prof.cuttingHoardingTendency) > 0.6) score -= 150;
      }
    }
  }

  // ── CUTTING CARDS ─────────────────────────────────────────────────────
  if (isCuttingCard(card)) {
    if (shouldAvoidCutting(gameState, playerId, card)) score -= 5000;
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

    if (context?.stripPlan && card.s === context.stripPlan.targetSuit) {
      const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
      if (currentSuit === context.stripPlan.targetSuit) {
        score -= (card.v / 13) * 100;
        score += ((14 - card.v) / 13) * 80;
      }
    }
    if (profile && !JOKER_SUITS.includes(card.s as any) && sigVal(profile.suitBias[card.s], 0.25) > 0.4) score -= 25;
    if (profile && profile.commonFinishingSuits.includes(card.s) && minOpp <= 3) score -= 200;
  } else {
    score -= 50;

    if (actsAsMasterCard(card, rules)) {
      if (gameState.activePenaltyCount > 0) {
        score += isSafeToCondense(gameState, playerId)
          ? SCORING_WEIGHTS.aceControlValue + SCORING_WEIGHTS.penaltyNeutralization + 50
          : -200;
      } else if (hand.length === 1) {
        score += SCORING_WEIGHTS.aceControlValue * 2;
        score += SCORING_WEIGHTS.finishingPotential; // NEW: extra finishing push
      } else {
        const spades = hand.filter(c => c.s === 'S' && !isAce(c)).length;
        score += spades >= 2 && phase === 'LATE' ? SCORING_WEIGHTS.aceControlValue : -50;
        
        // NEW: 15 of S is a powerful regular Ace if no penalty is active
        if (phase === 'LATE' || minOpp <= 3) {
           score += SCORING_WEIGHTS.aceControlValue * 1.5 + 50;
        } else {
           score -= 400; // FIXED: Heavily penalize wasting 15 of S in the early game!
        }
      }
    } else if (isAce(card)) {
      const voidSuits = ALL_SUITS.filter(s => isConfirmedVoid(gameState.gameId, s));
      if (voidSuits.length > 0) score += SCORING_WEIGHTS.voidExploitBonus;
      else if (context?.stripPlan && phase !== 'LATE') {
        const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
        if (currentSuit !== context.stripPlan.targetSuit && hand.filter(c => c.s === context!.stripPlan!.targetSuit).length >= 2) {
          score += SCORING_WEIGHTS.aceControlValue * 1.5;
        }
      } else if (phase === 'LATE' || hand.length <= 3 || riskFactor >= 0.8) {
        score += SCORING_WEIGHTS.aceControlValue * 0.8;
      } else {
        score -= 300;
      }
    } else if (isPenaltyCard(card, rules)) {
      const penBonus = SCORING_WEIGHTS.penaltyNeutralization * depletionMult;
      
      // NEW: Penalty Suit Context
      const holdsSeven = hand.some(c => c.v === CUTTING_VALUE && c.s === card.s);
      const sevenPlayed = !JOKER_SUITS.includes(card.s as any) ? mem.sevenPlayed.get(card.s) : true;

      if (gameState.activePenaltyCount > 0) {
        score += penBonus;
        if (result.type === NextActionType.TRANSFER_PENALTY) {
          score += 50 * depletionMult;
          // NEW: Safe Penalty Interception - Avoid transferring onto a live cutting suit
          // e.g., Prefers 2 of D over 2 of H if H is the dangerous suit.
          if (!JOKER_SUITS.includes(card.s as any) && !holdsSeven && !sevenPlayed && minOpp <= 5) {
            score -= 600; 
          }
        }
      } else {
        const otherPens = hand.filter(c => isPenaltyCard(c, rules) && !isAce(c) && cardKey(c) !== cardKey(card));
        const opponentVulnerable = minOpp <= AI_CONFIG.penaltyLockThreshold;
        if (otherPens.length >= 1 && opponentVulnerable) score += SCORING_WEIGHTS.penaltyChainBonus * depletionMult;
        else if (!opponentVulnerable && phase !== 'LATE') score -= 300;
        else score += 30 * depletionMult;

        // NEW: Offensive Penalty-Cut Combo - Hit them on a suit where you hold the 7!
        if (!JOKER_SUITS.includes(card.s as any) && holdsSeven && hand.length <= minOpp + 2) {
          score += 400; // Massive bonus to spring the trap
        }
      }
    } else if (isSkipCard(card)) {
      const { hasCombo, suit: comboSuit } = hasReservedFinishingCombo(gameState, playerId);
      const cuttingCardsInHand = hand.filter(isCuttingCard);
      const handAfterSkip = hand.length - 1;
      const skipToCutCombo = cuttingCardsInHand.length >= 1 && handAfterSkip <= 3 && !shouldAvoidCutting(gameState, playerId, cuttingCardsInHand[0]);

      if (skipToCutCombo) {
        score += SCORING_WEIGHTS.emergencyDisruptionBonus + 60;
        if (cuttingCardsInHand.some(c => c.s === card.s)) score += 40;
      }
      if (minOpp <= 1) score += SCORING_WEIGHTS.emergencyDisruptionBonus * 2;
      else if (minOpp <= 2) score += SCORING_WEIGHTS.emergencyDisruptionBonus;
      else if (minOpp <= 3) score += SCORING_WEIGHTS.opponentBlockingBonus;

      if (phase === 'LATE' && hand.length <= 4) score += SCORING_WEIGHTS.skipChainPotential;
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
    [NextActionType.CHOOSE_SUIT]: 15, [NextActionType.TRANSFER_PENALTY]: 30,
    [NextActionType.REDUCE_PENALTY]: 20, [NextActionType.SKIP_TURN]: 25,
    [NextActionType.END_TURN]: 5, [NextActionType.INVALID_MOVE]: -100,
  };
  score += isNormalCard(card, rules) ? (actionBonuses[result.type] || 0) : (actionBonuses[result.type] || 0) * 0.5;

  if (!isNormalCard(card, rules)) {
    if (result.type === NextActionType.TRANSFER_PENALTY) score += (result.penaltyCards || 0) * 5;
    if (result.type === NextActionType.REDUCE_PENALTY)   { score -= (result.drawCards||0)*10; score += 50; }
    if (result.type === NextActionType.SKIP_TURN)        score += minOpp <= 2 ? 50 : SCORING_WEIGHTS.skipChainPotential * 0.5;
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
//  SECTION 23 — SUIT SELECTION
// ═══════════════════════════════════════════════════════════════════════════

export const selectOptimalSuit = (
  gameState: GameState, playerId: string, opponentId?: string,
  forceSuit?: string, stripPlan?: SuitStripPlan | null,
): string => {
  if (forceSuit) return forceSuit;
  if (stripPlan && stripPlan.turnsRemaining > 0) return stripPlan.targetSuit;

  const hand = gameState.players[playerId].hand;
  const mem = initMemory(gameState.gameId);
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = Math.min(...opps.map(p => p.hand.length));
  const profile = opponentId ? loadProfile(opponentId) : null;

  // NEW: Deceptive Finisher Bait (The "Fake Request" Trap)
  // When at the peak of finishing, if the opponent holds many cards and likely has an Ace,
  // occasionally request a suit we DO NOT have. The opponent will likely use their Ace to 
  // change the suit, potentially landing right on our actual hidden suit!
  const cardsExceptMaster = hand.filter(c => !isAce(c) && !isJoker(c));
  if (hand.length <= 3 && cardsExceptMaster.length === 1 && minOpp >= 5) {
    let pOppHasAce = 0;
    
    // Check Bayesian probability of opponent holding any 15 (Ace)
    if (mem.beliefMatrixInitialized) {
      for (const s of ALL_SUITS) {
        const belief = mem.beliefMatrix.get(`15-${s}`);
        if (belief) pOppHasAce += belief.pHand;
      }
    } else {
      // Fallback probability calculation
      let playedAces = 0;
      for (const [k, count] of mem.playedCards.entries()) {
        if (k.startsWith('15-')) playedAces += count;
      }
      const unseenAces = 4 - playedAces;
      pOppHasAce = mem.ghostDeck.size > 0 ? (unseenAces * minOpp) / mem.ghostDeck.size : 0;
    }

    // 30% chance to spring the deception if opponent likely holds an Ace (>60% combined probability)
    if (pOppHasAce >= 0.60 && Math.random() < 0.30) {
      const myRealSuit = cardsExceptMaster[0].s;
      const fakeSuits = ALL_SUITS.filter(s => s !== myRealSuit);
      
      // Try to request a suit they haven't explicitly voided to make the bait look real
      const safeFakeSuits = fakeSuits.filter(s => !isConfirmedVoid(gameState.gameId, s));
      if (safeFakeSuits.length > 0) {
        return safeFakeSuits[Math.floor(Math.random() * safeFakeSuits.length)];
      }
    }
  }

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

    // NEW: "Suicide Avoidance" logic. Do not request dangerous suits.
    const holdsSeven = hand.some(c => c.v === CUTTING_VALUE && c.s === suit);
    const sevenPlayed = mem.sevenPlayed.get(suit);
    if (!holdsSeven && !sevenPlayed && minOpp <= 4) {
      const riskMult = (5 - minOpp) * 80;
      s -= riskMult;
      if (profile && sigVal(profile.cuttingHoardingTendency) > 0.6) {
         s -= 100; // Penalize even heavier if they hoard 7s
      }
      // NEW: Strictly ban requesting this suit under tight conditions
      if (minOpp <= 3) {
         s -= 5000;
      }
    }

    // NEW: When opponent is finishing, ruthlessly target suits they lack based on history
    if (minOpp <= 2) {
      const avoidances = mem.avoidanceMatrix.get(suit) || 0;
      s += avoidances * 150; // Huge bonus if they drew cards when this suit was active
      
      if (mem.beliefMatrixInitialized) {
        // Calculate how likely they are to hold this suit (lower is better for us)
        const avgPHand = Array.from(mem.beliefMatrix.entries())
          .filter(([k]) => k.endsWith(`-${suit}`) && !k.startsWith(`${CUTTING_VALUE}-`))
          .reduce((acc, [, b]) => acc + b.pHand, 0) / 13;
        s += (1 - avgPHand) * 200; 
      }
      
      // Severely penalize giving them back the suit they just played or requested
      const oppRecentMoves = mem.moveLog.filter(m => m.playerId !== playerId).slice(-2);
      if (oppRecentMoves.some(m => m.suit === suit || m.card.s === suit)) {
         s -= 800;
      }
    }

    if (isConfirmedVoid(gameState.gameId, suit)) {
      s += 120;
      if (minOpp === 1) s += 200;
    }

    const cut = cuttingRisk(gameState, playerId, suit);
    s -= cut * 70;
    const reqCount = mem.opponentRequestedSuits.get(suit) || 0;
    if (reqCount >= 2) s -= 35;
    else if (reqCount >= 1 && minOpp <= 3) s -= 20;

    if (suit === mem.cutRiskSuit && mem.cutRiskLevel !== 'NONE') {
      s -= (mem.cutRiskLevel === 'CRITICAL' ? 120 : 60);
    }
    if (suit === mem.ambushAlertSuit && mem.ambushAlertActive) s -= 80;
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

    if (mem.beliefMatrixInitialized) {
      const avgPHand = Array.from(mem.beliefMatrix.entries())
        .filter(([k]) => k.endsWith(`-${suit}`) && !k.startsWith(`${CUTTING_VALUE}-`))
        .reduce((acc, [, b]) => acc + b.pHand, 0) / 13;
      if (avgPHand < 0.2) s += 40;
    }

    if (s > maxScore) { maxScore = s; bestSuit = suit; }
  }
  return bestSuit;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 24 — ENDGAME EXACT SOLVER
// ═══════════════════════════════════════════════════════════════════════════

interface MinimaxState {
  aiHand: Card[];
  oppHand: Card[];
  currentCard: Card;
  chosenSuit: string | null;
  activePenalty: number;
  aiTurn: boolean;
  rules: GameRules;
  depth: number;
}

const minimaxCardScore = (state: MinimaxState): number => {
  if (state.aiHand.length === 0) return 100 + state.oppHand.length * 10;
  if (state.oppHand.length === 0) return -(100 + state.aiHand.length * 10);
  if (state.depth <= 0) return (state.oppHand.length - state.aiHand.length) * 5;
  return 0;
};

const minimax = (
  state: MinimaxState, alpha: number, beta: number,
): number => {
  const terminal = minimaxCardScore(state);
  if (state.aiHand.length === 0 || state.oppHand.length === 0 || state.depth <= 0) return terminal;

  const hand = state.aiTurn ? state.aiHand : state.oppHand;
  const rules = state.rules;

  const playable = hand.filter(c => {
    const r = getNextAction({
      prevCard: state.currentCard, playedCard: c, selectedSuit: state.chosenSuit as any,
      isPenaltyActive: state.activePenalty > 0, currentPenaltyCount: state.activePenalty,
      nextPlayerPenaltyCount: 0, rules,
    });
    return r.valid && r.type !== NextActionType.INVALID_MOVE;
  });

  if (playable.length === 0) {
    return minimax({ ...state, aiTurn: !state.aiTurn, depth: state.depth - 1 }, alpha, beta);
  }

  const ordered = [...playable].sort((a, b) => {
    const aVal = (isSkipCard(a) ? 3 : 0) + (isPenaltyCard(a, rules) ? 2 : 0) + (isAce(a) ? 1 : 0);
    const bVal = (isSkipCard(b) ? 3 : 0) + (isPenaltyCard(b, rules) ? 2 : 0) + (isAce(b) ? 1 : 0);
    return bVal - aVal;
  });

  if (state.aiTurn) {
    let maxEval = -Infinity;
    for (const card of ordered) {
      const result = getNextAction({
        prevCard: state.currentCard, playedCard: card, selectedSuit: state.chosenSuit as any,
        isPenaltyActive: state.activePenalty > 0, currentPenaltyCount: state.activePenalty,
        nextPlayerPenaltyCount: 0, rules,
      });
      const newAiHand = state.aiHand.filter(c => cardKey(c) !== cardKey(card));
      let nextPenalty = 0, nextSuit: string | null = null, nextAiTurn = false;
      switch (result.type) {
        case NextActionType.TRANSFER_PENALTY: nextPenalty = result.nextPlayerPenaltyCount || 0; nextAiTurn = false; break;
        case NextActionType.SKIP_TURN: nextAiTurn = true; break;
        case NextActionType.CHOOSE_SUIT: {
          const sc: Record<string,number> = {};
          newAiHand.forEach(c => { if (!JOKER_SUITS.includes(c.s as any)) sc[c.s]=(sc[c.s]||0)+1; });
          nextSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
          nextAiTurn = false; break;
        }
        default: nextAiTurn = false;
      }
      const childState: MinimaxState = {
        ...state, aiHand: newAiHand, currentCard: card, chosenSuit: nextSuit,
        activePenalty: nextPenalty, aiTurn: nextAiTurn, depth: state.depth - 1,
      };
      const evalScore = minimax(childState, alpha, beta);
      maxEval = Math.max(maxEval, evalScore);
      alpha = Math.max(alpha, evalScore);
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const card of ordered) {
      const result = getNextAction({
        prevCard: state.currentCard, playedCard: card, selectedSuit: state.chosenSuit as any,
        isPenaltyActive: state.activePenalty > 0, currentPenaltyCount: state.activePenalty,
        nextPlayerPenaltyCount: 0, rules,
      });
      const newOppHand = state.oppHand.filter(c => cardKey(c) !== cardKey(card));
      let nextPenalty = 0, nextSuit: string | null = null, nextAiTurn = true;
      switch (result.type) {
        case NextActionType.TRANSFER_PENALTY: nextPenalty = result.nextPlayerPenaltyCount || 0; nextAiTurn = true; break;
        case NextActionType.SKIP_TURN: nextAiTurn = false; break;
        case NextActionType.CHOOSE_SUIT: {
          const sc: Record<string,number> = {};
          newOppHand.forEach(c => { if (!JOKER_SUITS.includes(c.s as any)) sc[c.s]=(sc[c.s]||0)+1; });
          nextSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
          nextAiTurn = true; break;
        }
        default: nextAiTurn = true;
      }
      const childState: MinimaxState = {
        ...state, oppHand: newOppHand, currentCard: card, chosenSuit: nextSuit,
        activePenalty: nextPenalty, aiTurn: nextAiTurn, depth: state.depth - 1,
      };
      const evalScore = minimax(childState, alpha, beta);
      minEval = Math.min(minEval, evalScore);
      beta = Math.min(beta, evalScore);
      if (beta <= alpha) break;
    }
    return minEval;
  }
};

const endgameSolve = (
  gameState: GameState, playerId: string, opponentId?: string,
): Card | null => {
  const hand = gameState.players[playerId].hand;
  const oppId = opponentId || Object.keys(gameState.players).find(id => id !== playerId)!;
  const oppHandSize = gameState.players[oppId]?.hand?.length || 5;
  const rules = gameState.rules || 'JOKERS';

  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return null;
  if (playable.length === 1) return playable[0];

  const reconstructed = reconstructOpponentHand(gameState, playerId, opponentId).slice(0, oppHandSize);
  const sampledOpp = reconstructed.map(r => r.card);
  if (sampledOpp.length === 0) return playable[0];

  let bestCard = playable[0];
  let bestScore = -Infinity;

  for (const card of playable) {
    const result = getNextAction({
      prevCard: gameState.currentCard, playedCard: card, selectedSuit: gameState.chosenSuit as any,
      isPenaltyActive: gameState.activePenaltyCount > 0, currentPenaltyCount: gameState.activePenaltyCount,
      nextPlayerPenaltyCount: 0, rules,
    });
    if (!result.valid) continue;

    const newAiHand = hand.filter(c => cardKey(c) !== cardKey(card));
    let nextPenalty = 0, nextSuit: string | null = null, nextAiTurn = false;
    switch (result.type) {
      case NextActionType.TRANSFER_PENALTY: nextPenalty = result.nextPlayerPenaltyCount || 0; break;
      case NextActionType.SKIP_TURN: nextAiTurn = true; break;
      case NextActionType.CHOOSE_SUIT: {
        const sc: Record<string,number> = {};
        newAiHand.forEach(c => { if (!JOKER_SUITS.includes(c.s as any)) sc[c.s]=(sc[c.s]||0)+1; });
        nextSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
        break;
      }
    }
    const state: MinimaxState = {
      aiHand: newAiHand, oppHand: sampledOpp, currentCard: card,
      chosenSuit: nextSuit, activePenalty: nextPenalty, aiTurn: nextAiTurn,
      rules, depth: Math.min(12, newAiHand.length + sampledOpp.length + 2),
    };
    const score = minimax(state, -Infinity, Infinity);
    if (score > bestScore) { bestScore = score; bestCard = card; }
  }
  return bestCard;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 25 — IS-MCTS
// ═══════════════════════════════════════════════════════════════════════════

interface MCTSNode {
  card: Card | null;
  wins: number;
  visits: number;
  children: MCTSNode[];
  parent: MCTSNode | null;
  untriedCards: Card[];
  gameStateAfter: {
    currentCard: Card;
    chosenSuit: string | null;
    activePenalty: number;
    aiTurn: boolean;
  } | null;
}

const makeNode = (card: Card | null, parent: MCTSNode | null, untriedCards: Card[]): MCTSNode => ({
  card, wins: 0, visits: 0, children: [], parent, untriedCards, gameStateAfter: null,
});

const uctScore = (node: MCTSNode, parentVisits: number): number => {
  if (node.visits === 0) return Infinity;
  return node.wins / node.visits + AI_CONFIG.uctExplorationConstant * Math.sqrt(Math.log(parentVisits) / node.visits);
};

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

  if (mem.beliefMatrixInitialized && mem.beliefMatrix.size > 0) {
    const candidates = Array.from(mem.beliefMatrix.entries())
      .filter(([key]) => !aiHandKeys.has(key) && mem.ghostDeck.has(key))
      .map(([key, belief]) => {
        const [vStr, s] = key.split('-');
        return { card: { v: parseInt(vStr), s } as Card, prob: belief.pHand };
      })
      .sort((a, b) => b.prob - a.prob);

    const result: Card[] = [];
    const topK = Math.ceil(handSize * 0.7);
    for (let i = 0; i < Math.min(topK, candidates.length); i++) {
      result.push(candidates[i].card);
    }
    const remainder = candidates.slice(topK);
    while (result.length < handSize && remainder.length > 0) {
      const idx = Math.floor(Math.random() * remainder.length);
      result.push(remainder[idx].card);
      remainder.splice(idx, 1);
    }
    return result;
  }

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

const simPickCardHeuristic = (hand: Card[], state: SimState, isAiPlayer: boolean, playerId: string): Card | null => {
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
    if (pen.length > 0) return pen.sort((a,b) => penaltyValue(b) - penaltyValue(a))[0];
    return null; 
  }
  if (isAiPlayer && AI_CONFIG.mctsRolloutUseHeuristic) {
    const fakeGameState: any = {
      currentCard: state.currentCard, chosenSuit: state.chosenSuit,
      activePenaltyCount: state.activePenalty, rules,
      players: { [playerId]: { hand } },
      deck: [], gameId: 'sim',
    };
    const scored = playable.map(c => ({ c, score: scoreCardForPlaySim(c, fakeGameState, playerId, hand.length) }))
      .sort((a,b) => b.score - a.score);
    return scored[0].c;
  }
  const normal = playable.filter(c => isNormalCard(c, rules));
  if (normal.length > 0 && Math.random() > 0.3) return normal[Math.floor(Math.random() * normal.length)];
  return playable[Math.floor(Math.random() * playable.length)];
};

const scoreCardForPlaySim = (card: Card, gameState: any, playerId: string, handSize: number): number => {
  const rules = gameState.rules || 'JOKERS';
  const phase = handSize <= 3 ? 'LATE' : handSize <= 7 ? 'MID' : 'EARLY';
  if (isSkipCard(card)) return phase === 'LATE' ? 700 : phase === 'MID' ? 100 : -200;
  if (isJoker(card)) return handSize === 1 ? 950 : 800;
  if (actsAsMasterCard(card, rules)) return gameState.activePenaltyCount > 0 ? 850 : handSize === 1 ? 900 : -100;
  if (isPenaltyCard(card, rules)) return phase === 'LATE' ? 500 : -50;
  if (isCuttingCard(card)) return -5000;
  if (isNormalCard(card, rules)) return 100 + card.v * 5 + (phase === 'EARLY' ? 50 : 0);
  return card.v;
};

const rolloutHeuristic = (initial: SimState, depth: number, playerId: string): number => {
  let state: SimState = { ...initial, aiHand: [...initial.aiHand], oppHand: [...initial.oppHand] };
  for (let ply = 0; ply < depth; ply++) {
    if (state.aiHand.length === 0) return 1;
    if (state.oppHand.length === 0) return -1;
    const hand = state.aiTurn ? state.aiHand : state.oppHand;
    const card = simPickCardHeuristic(hand, state, state.aiTurn, playerId);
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
  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return null;
  if (playable.length === 1) return playable[0];

  const opponentId = Object.keys(gameState.players).find(id => id !== playerId)!;
  const oppHandSize = gameState.players[opponentId]?.hand?.length || 5;
  const start = Date.now();

  const root = makeNode(null, null, [...playable]);
  const cardStats = new Map<string, { wins: number; visits: number }>();
  playable.forEach(c => cardStats.set(cardKey(c), { wins: 0, visits: 0 }));

  let simCount = 0;
  while (simCount < AI_CONFIG.mctsSimulations && Date.now() - start < AI_CONFIG.mctsTimeLimitMs) {
    const totalVisits = Array.from(cardStats.values()).reduce((s, v) => s + v.visits, 0) + 1;
    let selectedCard = playable[0];
    let bestUCT = -Infinity;
    for (const card of playable) {
      const stats = cardStats.get(cardKey(card))!;
      const uct = stats.visits === 0
        ? Infinity
        : stats.wins / stats.visits + AI_CONFIG.uctExplorationConstant * Math.sqrt(Math.log(totalVisits) / stats.visits);
      if (uct > bestUCT) { bestUCT = uct; selectedCard = card; }
    }

    const sampledOpp = sampleOpponentHand(gameState, playerId, oppHandSize);
    const result = getNextAction({
      prevCard: gameState.currentCard, playedCard: selectedCard, selectedSuit: gameState.chosenSuit as any,
      isPenaltyActive: gameState.activePenaltyCount > 0, currentPenaltyCount: gameState.activePenaltyCount,
      nextPlayerPenaltyCount: 0, rules,
    });
    if (!result.valid) { simCount++; continue; }

    const aiHandAfter = hand.filter(c => cardKey(c) !== cardKey(selectedCard));
    let nextPenalty = 0, nextSuit: string | null = null, aiGoesNext = false;
    switch (result.type) {
      case NextActionType.TRANSFER_PENALTY: nextPenalty = result.nextPlayerPenaltyCount || 0; aiGoesNext = false; break;
      case NextActionType.SKIP_TURN: aiGoesNext = true; break;
      case NextActionType.CHOOSE_SUIT: {
        const sc: Record<string,number> = {};
        aiHandAfter.forEach(c => { if (!JOKER_SUITS.includes(c.s as any)) sc[c.s]=(sc[c.s]||0)+1; });
        nextSuit = Object.entries(sc).sort((a,b)=>b[1]-a[1])[0]?.[0] || 'H';
        aiGoesNext = false; break;
      }
      default: aiGoesNext = false;
    }
    const simState: SimState = {
      aiHand: aiHandAfter, oppHand: sampledOpp, currentCard: selectedCard,
      chosenSuit: nextSuit, activePenalty: nextPenalty, aiTurn: aiGoesNext, rules,
    };
    const outcome = rolloutHeuristic(simState, AI_CONFIG.lookaheadDepth, playerId);
    const stats = cardStats.get(cardKey(selectedCard))!;
    stats.visits++;
    if (outcome > 0) stats.wins++;
    simCount++;
  }

  let bestCard = playable[0];
  let bestWinRate = -Infinity;
  for (const card of playable) {
    const stats = cardStats.get(cardKey(card))!;
    const winRate = stats.visits > 0 ? stats.wins / stats.visits : 0;
    if (winRate > bestWinRate) { bestWinRate = winRate; bestCard = card; }
  }
  return bestCard;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 26 — VOID EXPLOITATION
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
//  SECTION 27 — PENALTY CHAIN PLANNER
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
  for (const card of penCards.sort((a,b) => penaltyValue(b) - penaltyValue(a))) {
    const r = getNextAction({
      prevCard: gameState.currentCard, playedCard: card, selectedSuit: gameState.chosenSuit as any,
      isPenaltyActive: false, currentPenaltyCount: 0, nextPlayerPenaltyCount: 0, rules,
    });
    if (r.valid && r.type === NextActionType.TRANSFER_PENALTY) return card;
  }
  return null;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 28 — DECISION PIPELINE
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
    if (isSafeToCondense(gameState, playerId)) return { strategy: 'PENALTY', priority: 95, reasoning: 'Condense safely with AoS', cardToPlay: aos };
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

const stageStallDefense = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (ctx.minOpp <= 2 && ctx.phase !== 'EARLY' && gameState.activePenaltyCount === 0) {
    const hand = gameState.players[playerId].hand;
    const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
    const hasDisruption = playable.some(c => isSkipCard(c) || isPenaltyCard(c, gameState.rules) || isAce(c));
    if (!hasDisruption && hand.length >= 3) {
      return { strategy: 'STALL_DEFENSE', priority: 92, reasoning: `❄️ FREEZING GAME: Opponent at ${ctx.minOpp} cards. No weapons. Drawing to stall and dig.`, shouldDraw: true };
    }
  }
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

const stageCuttingDefense = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (ctx.cutRiskLevel !== 'CRITICAL' && ctx.cutRiskLevel !== 'ALERT') return null;
  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit !== ctx.cutRiskSuit) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const hand = gameState.players[playerId].hand;
  const aces = hand.filter(c => isAce(c) && !actsAsMasterCard(c, gameState.rules||'JOKERS') && canPlayCard(c, gameState).canPlay);
  if (aces.length) {
    return { strategy: 'CUTTING_DEFENSE', priority: ctx.cutRiskLevel === 'CRITICAL' ? 91 : 82, reasoning: `⚔️ ${ctx.cutRiskLevel} cut risk on ${ctx.cutRiskSuit} — switching suit proactively`, cardToPlay: aces[0], targetSuit: selectOptimalSuit(gameState, playerId, undefined, undefined, ctx.stripPlan) };
  }
  if (ctx.cutRiskLevel === 'CRITICAL') {
    const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
    const onlyNormalPlays = playable.every(c => isNormalCard(c, gameState.rules) || isCuttingCard(c));
    if (onlyNormalPlays && playable.length > 0) {
      return { strategy: 'CUTTING_DEFENSE_DRAW', priority: 90, reasoning: `⚔️ CRITICAL cut risk on ${ctx.cutRiskSuit} and no Aces. Drawing to avoid walking into trap.`, shouldDraw: true };
    }
  }
  return null;
};

const stageAmbushDefense = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (!ctx.ambushAlertActive) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const aces = hand.filter(c => isAce(c) && !actsAsMasterCard(c, rules) && canPlayCard(c, gameState).canPlay);
  if (aces.length) {
    return { strategy: 'AMBUSH_DEFENSE', priority: 84, reasoning: `🕵️ Ambush alert: opponent likely holds skips — switching suit to disrupt`, cardToPlay: aces[0], targetSuit: selectOptimalSuit(gameState, playerId) };
  }
  return null;
};

const stageSurpriseFinish = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (!ctx.finishPlan || ctx.finishPlan.readiness < 0.8) return null;
  if (gameState.activePenaltyCount > 0) return null;
  const firstCard = ctx.finishPlan.cards[0];
  if (!firstCard || !canPlayCard(firstCard, gameState).canPlay) return null;
  return { strategy: 'SURPRISE_FINISH', priority: 88, reasoning: `🎯 SURPRISE FINISH: ${ctx.finishPlan.cards.map(c => `${c.v}${c.s}`).join('→')}`, cardToPlay: firstCard };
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

const stageSqueeze = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  const mem = initMemory(gameState.gameId);
  const sq = mem.activeSqueezeOpportunity;
  if (!sq || sq.readiness < 0.7) return null;
  if (gameState.activePenaltyCount > 0) return null;

  const currentSuit = gameState.chosenSuit || gameState.currentCard?.s;
  if (currentSuit === sq.voidSuit) {
    const nextCard = sq.suitCards.find(c => canPlayCard(c, gameState).canPlay);
    if (nextCard) {
      return { strategy: 'SQUEEZE', priority: 90, reasoning: `🗜️ SQUEEZE continuation: ${sq.voidSuit} void — playing ${nextCard.v}${nextCard.s}`, cardToPlay: nextCard };
    }
  } else if (sq.aceCard && canPlayCard(sq.aceCard, gameState).canPlay) {
    return { strategy: 'SQUEEZE_SETUP', priority: 87, reasoning: `🗜️ SQUEEZE setup: switching to void suit ${sq.voidSuit}`, cardToPlay: sq.aceCard, targetSuit: sq.voidSuit };
  }
  return null;
};

const stageReserveBuildup = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (ctx.phase === 'LATE' || ctx.minOpp <= 3 || gameState.activePenaltyCount > 0) return null;
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return null;
  const allPlayableAreSpecial = playable.every(c => isSkipCard(c) || isPenaltyCard(c, rules) || isAce(c) || isCuttingCard(c) || actsAsMasterCard(c, rules));
  if (allPlayableAreSpecial) {
    return { strategy: 'RESERVE_BUILDUP', priority: 85, reasoning: '💎 Hoarding special cards for surprise finish. Drawing instead of wasting weapons.', shouldDraw: true };
  }
  return null;
};

const stageSuitStrip = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (!ctx.stripPlan || ctx.stripPlan.turnsRemaining === 0) return null;
  if (gameState.activePenaltyCount > 0) return null;
  if (ctx.minOpp <= 2) return null;
  const plan = ctx.stripPlan;
  const nextCard = getNextStripCard(plan, gameState);
  if (nextCard && canPlayCard(nextCard, gameState).canPlay) {
    const isFirst = cardKey(nextCard) === cardKey(plan.cardsToPlay[0]);
    const isLast  = plan.cardsToPlay.length === 1;
    return { strategy: 'SUIT_STRIP', priority: 76, reasoning: `♠️ Strip ${plan.targetSuit}: ${isFirst ? 'start' : isLast ? 'complete' : 'continue'} drain → bridge: ${plan.bridgeCard ? plan.bridgeCard.v + plan.bridgeSuit : 'none'}`, cardToPlay: nextCard };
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

const stageEndgameSolver = (gameState: GameState, playerId: string, ctx: TurnContext, opponentId?: string): StrategyDecision | null => {
  const hand = gameState.players[playerId].hand;
  const deckSize = gameState.deck?.length || 0;
  if (hand.length > AI_CONFIG.endgameSolverHandThreshold) return null;
  if (ctx.minOpp > AI_CONFIG.endgameSolverHandThreshold) return null;
  if (deckSize > AI_CONFIG.endgameSolverDeckThreshold) return null;
  const card = endgameSolve(gameState, playerId, opponentId);
  if (!card) return null;
  return { strategy: 'ENDGAME_SOLVER', priority: 95, reasoning: `♟️ ENDGAME SOLVER (Minimax α-β): ${card.v}${card.s} | deck=${deckSize} cards`, cardToPlay: card };
};

const stageMCTS = (gameState: GameState, playerId: string, ctx: TurnContext): StrategyDecision | null => {
  if (ctx.phase === 'EARLY') return null;
  const hand = gameState.players[playerId].hand;
  const card = mctsBestCard(hand, gameState, playerId);
  if (!card) return null;
  return { strategy: 'MCTS', priority: 70, reasoning: `🧠 IS-MCTS (${AI_CONFIG.mctsSimulations}sim/${AI_CONFIG.lookaheadDepth}ply UCB1): ${card.v}${card.s} | Intent: ${ctx.detectedIntent} | Cut: ${ctx.cutRiskLevel}`, cardToPlay: card };
};

const stageHeuristic = (
  gameState: GameState, playerId: string, opponentId?: string, ctx?: TurnContext,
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

  if (ctx?.phase !== 'LATE' && minOpp > 4) {
    const deceptionCard = evaluateDeceptionPlay(hand, gameState, playerId);
    if (deceptionCard && canPlayCard(deceptionCard, gameState).canPlay) {
      return { strategy: 'DECEPTION', priority: 55, reasoning: `🎭 ToM Deception: playing ${deceptionCard.v}${deceptionCard.s} to mislead opponent`, cardToPlay: deceptionCard };
    }
  }

  if (Math.random() < AI_CONFIG.errorRate) {
    const top3 = playable.slice(0, Math.min(3, playable.length));
    return { strategy: 'REGULAR', priority: 40, reasoning: '[Humanised]', cardToPlay: top3[Math.floor(Math.random()*top3.length)] };
  }

  const scored = playable.map(c => ({
    card: c,
    score: evaluateCard(c, gameState, playerId, opponentId, ctx ? { stripPlan: ctx.stripPlan, finishPlan: ctx.finishPlan, clusters: ctx.clusters } : undefined),
  })).sort((a,b) => b.score - a.score);

  if (scored[0].score < -20 && ctx?.phase !== 'LATE' && ctx?.minOpp > 3 && gameState.activePenaltyCount === 0) {
    return { strategy: 'TACTICAL_DRAW', priority: 60, reasoning: `Tactical draw: best card ${scored[0].card.v}${scored[0].card.s} scores poorly (${scored[0].score.toFixed(0)}). Saving cards.`, shouldDraw: true, cardToPlay: scored[0].card };
  }

  const alerts = [
    ctx?.ambushAlertActive ? '🕵️AMBUSH' : '',
    ctx?.cutRiskLevel !== 'NONE' ? `⚔️CUT:${ctx?.cutRiskLevel}` : '',
    ctx?.detectedIntent !== 'UNKNOWN' ? `🎭${ctx?.detectedIntent}` : '',
    ctx?.tempoScore < -0.3 ? '📉TEMPO' : '',
    (gameState.deck?.length || 99) <= AI_CONFIG.deckDepletionCritical ? '💥DECK_CRITICAL' : '',
  ].filter(Boolean).join(' ');

  return { strategy: 'REGULAR', priority: 50, reasoning: `Heuristic: ${scored[0].card.v}${scored[0].card.s} (${scored[0].score.toFixed(0)}) ${alerts}`, cardToPlay: scored[0].card };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 29 — STRATEGIC PLANNING ENGINE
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

  if (!mem.beliefMatrixInitialized) {
    mem.beliefMatrix = buildInitialBeliefMatrix(gameState, playerId);
    mem.beliefMatrixInitialized = true;
  }

  let stripPlan = mem.currentSuitStripPlan;
  if (handChanged || !stripPlan) {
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

  let finishPlan = mem.currentFinishPlan;
  if (handChanged || !finishPlan) {
    finishPlan = hand.length <= 5 ? buildFinishPlan(hand, gameState, playerId) : null;
    mem.currentFinishPlan = finishPlan;
  }

  let clusters = mem.cachedClusters;
  if (handChanged || !clusters) {
    clusters = analyseHandClusters(hand, rules);
    mem.cachedClusters = clusters;
  }

  mem.activeSqueezeOpportunity = detectSqueezeOpportunity(hand, gameState, playerId);

  updateCuttingDetector(gameState, playerId);
  updateAmbushDetector(gameState, playerId);
  updateOpponentIntent(gameState, playerId);
  updateTheoryOfMind(mem, playerId, gameState);

  mem.lastHandHash = handHash;

  return {
    stripPlan, finishPlan, clusters, phase, minOpp,
    riskFactor: calculateRiskFactor(gameState, playerId),
    cutRiskLevel: mem.cutRiskLevel,
    cutRiskSuit: mem.cutRiskSuit,
    ambushAlertActive: mem.ambushAlertActive,
    detectedIntent: mem.detectedIntent,
    tempoScore: mem.tempoScore,
  };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 30 — MAIN ORCHESTRATOR
// ═══════════════════════════════════════════════════════════════════════════

export const makeStrategicDecision = (
  gameState: GameState, playerId: string, opponentId?: string,
): StrategyDecision => {
  const mem = initMemory(gameState.gameId);
  mem.turnNumber++;
  mem.aiHandSizeHistory.push(gameState.players[playerId]?.hand?.length || 0);

  const primaryOpponent = opponentId || getMostThreateningOpponent(gameState, playerId) || undefined;
  const ctx = buildTurnContext(gameState, playerId);

  const win = stageInstantWin(gameState, playerId);
  if (win) return win;

  const pen = stagePenalty(gameState, playerId);
  if (pen) return pen;

  const emerg = stageEmergency(gameState, playerId);
  if (emerg && emerg.priority >= 90) return emerg;

  const stall = stageStallDefense(gameState, playerId, ctx);
  if (stall) return stall;

  const late = stageLateDefense(gameState, playerId);
  if (late) return late;

  const solver = stageEndgameSolver(gameState, playerId, ctx, primaryOpponent);
  if (solver) return solver;

  const cutDef = stageCuttingDefense(gameState, playerId, ctx);
  if (cutDef) return cutDef;

  const ambushDef = stageAmbushDefense(gameState, playerId, ctx);
  if (ambushDef) return ambushDef;

  const squeeze = stageSqueeze(gameState, playerId, ctx);
  if (squeeze) return squeeze;

  const surprise = stageSurpriseFinish(gameState, playerId, ctx);
  if (surprise) return surprise;

  const check = stageCheckmate(gameState, playerId);
  if (check) return check;

  const reserve = stageReserveBuildup(gameState, playerId, ctx);
  if (reserve) return reserve;

  const strip = stageSuitStrip(gameState, playerId, ctx);
  if (strip) return strip;

  const chain = stagePenaltyChain(gameState, playerId);
  if (chain) return chain;

  const mctsDecision = stageMCTS(gameState, playerId, ctx);
  if (mctsDecision?.cardToPlay) {
    const heurCard = stageHeuristic(gameState, playerId, primaryOpponent, ctx).cardToPlay;
    if (heurCard && cardKey(heurCard) === cardKey(mctsDecision.cardToPlay)) {
      mctsDecision.reasoning += ' ✅ consensus';
      mctsDecision.priority = 85;
      return mctsDecision;
    }
    return mctsDecision;
  }

  return stageHeuristic(gameState, playerId, primaryOpponent, ctx);
};

// ═══════════════════════════════════════════════════════════════════════════
//  SECTION 31 — PUBLIC API
// ═══════════════════════════════════════════════════════════════════════════

export const getAIDecision = (gameState: GameState, playerId: string, opponentId?: string) => {
  if (opponentId) calibrateWeights(opponentId);

  const decision = makeStrategicDecision(gameState, playerId, opponentId);
  const mem = initMemory(gameState.gameId);

  if (decision.cardToPlay && !decision.shouldDraw) {
    mem.moveLog.push({ turn: mem.turnNumber, playerId, card: decision.cardToPlay, handSizeBefore: gameState.players[playerId].hand.length });
    recordCardPlayed(gameState.gameId, decision.cardToPlay, false);
    if (isSkipCard(decision.cardToPlay))  recordTempoEvent(gameState.gameId, 'AI_SKIP');
    if (canPlayCard(decision.cardToPlay, gameState).result?.type === NextActionType.TRANSFER_PENALTY) {
      recordTempoEvent(gameState.gameId, 'AI_PENALTY_XFER');
    }
  }

  let selectedSuit: string | undefined;
  if (decision.cardToPlay && !decision.shouldDraw && (isAce(decision.cardToPlay) || isJoker(decision.cardToPlay))) {
    selectedSuit = decision.targetSuit || selectOptimalSuit(gameState, playerId, opponentId, undefined, mem.currentSuitStripPlan);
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
//  SECTION 32 — ENHANCED PLAYABILITY CHECKER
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

export const canPlayCardWithGuidance = (card: Card, gameState: GameState, playerId: string, selectedSuit?: string): PlayabilityResult => {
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
    willTransferPenalty: false, willReducePenalty: false, penaltyCardsToTransfer: 0, penaltyCardsToReduce: 0,
    message: nextAction.message || '', isLastCard, recommendedFollowUp: 'INVALID', strategicValue: 0,
  };
  if (!nextAction.valid) return result;
  const depletionMult = getDeckDepletionMultiplier(gameState);
  switch (nextAction.type) {
    case NextActionType.CHOOSE_SUIT:
      result.requiresSuitChoice = !isLastCard; result.willEndTurn = isLastCard;
      result.recommendedFollowUp = isLastCard ? 'END_TURN' : 'CHOOSE_SUIT';
      result.strategicValue = 15 + (gameState.activePenaltyCount > 0 && isAceOfSpades(card) ? gameState.activePenaltyCount * 5 : 0);
      break;
    case NextActionType.REDUCE_PENALTY:
      result.willReducePenalty = true; result.penaltyCardsToReduce = nextAction.drawCards || 0;
      result.recommendedFollowUp = 'DRAW_PENALTY';
      result.strategicValue = (gameState.activePenaltyCount - (nextAction.drawCards||0)) * 5;
      break;
    case NextActionType.TRANSFER_PENALTY:
      result.willTransferPenalty = true; result.penaltyCardsToTransfer = nextAction.nextPlayerPenaltyCount || 0;
      result.willEndTurn = true; result.recommendedFollowUp = 'END_TURN';
      result.strategicValue = (nextAction.nextPlayerPenaltyCount || 0) * 4 * depletionMult;
      break;
    case NextActionType.END_TURN:
      result.willEndTurn = true; result.recommendedFollowUp = 'END_TURN'; result.strategicValue = card.v; break;
    case NextActionType.SKIP_TURN:
      result.willSkipNextTurn = true; result.recommendedFollowUp = 'CONTINUE_TURN'; result.strategicValue = card.v + 10; break;
  }
  return result;
};

export const validateMoveSequence = (
  cards: Card[], gameState: GameState, playerId: string, requestedSuit?: string,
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
//  SECTION 33 — DEBUGGING / FULL INTEL REPORT
// ═══════════════════════════════════════════════════════════════════════════

export const getSuspicionReport = (gameState: GameState, playerId: string) =>
  ALL_SUITS.map(suit => ({
    suit, suspicionLevel: getSuspicionLevel(gameState, suit),
    cuttingRisk: cuttingRisk(gameState, playerId, suit),
    suitProbability: suitProbability(gameState, playerId, suit),
    confirmedVoid: isConfirmedVoid(gameState.gameId, suit),
    avoidanceEvents: initMemory(gameState.gameId).avoidanceMatrix.get(suit) || 0,
  })).sort((a,b) => b.suspicionLevel - a.suspicionLevel);

export const getOpponentProfile = (playerId: string) => loadProfile(playerId);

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
  const depletionMult = getDeckDepletionMultiplier(gameState);
  const sq = mem.activeSqueezeOpportunity;

  let winProb = 0.5;
  if (hand.length < minOpp) winProb += 0.2;
  if (hand.length > minOpp + 3) winProb -= 0.2;
  if (voids.length > 0) winProb += voids.length * 0.08;
  if (mem.currentSuitStripPlan) winProb += 0.05;
  if (mem.cutRiskLevel === 'CRITICAL') winProb -= 0.1;
  if (mem.ambushAlertActive) winProb -= 0.08;
  if (sq && sq.readiness > 0.7) winProb += 0.1;
  if (depletionMult > 1.5) winProb += (hand.filter(c => isPenaltyCard(c, rules)).length > 0 ? 0.08 : -0.05);

  const primaryThreat = getMostThreateningOpponent(gameState, playerId);

  return {
    phase, risk,
    winProb: Math.min(0.95, Math.max(0.05, winProb)),
    confirmedVoids: voids,
    suspicionReport: getSuspicionReport(gameState, playerId),
    handPoints: calculateHandPoints(hand, rules),
    opponentProfile: opponentId ? loadProfile(opponentId) : null,
    ghostDeckSize: mem.ghostDeck.size,
    skipCardsPlayed: mem.skipCardsPlayed,
    skipsRemaining: TOTAL_SKIP_CARDS - mem.skipCardsPlayed,
    cuttingCardsPlayed: mem.cuttingCardsPlayed,
    cuttingCardsRemaining: TOTAL_CUTTING_CARDS - mem.cuttingCardsPlayed,
    ambushAlert: mem.ambushAlertActive,
    ambushAlertSuit: mem.ambushAlertSuit,
    cutRiskLevel: mem.cutRiskLevel,
    cutRiskSuit: mem.cutRiskSuit,
    cutRiskScore: mem.cutRiskScore,
    detectedIntent: mem.detectedIntent,
    intentConfidence: mem.intentConfidence,
    tempoScore: mem.tempoScore,
    beliefMatrixActive: mem.beliefMatrixInitialized,
    deckDepletionMultiplier: depletionMult,
    deckSize: gameState.deck?.length || 0,
    squeezePlan: sq ? { voidSuit: sq.voidSuit, readiness: sq.readiness, cardsInSequence: sq.suitCards.length } : null,
    primaryThreat,
    tomDeceptionPlayed: mem.tomDeceptionPlayed,
    tomDeceptionSuit: mem.tomDeceptionSuit,
    tomOpponentBeliefs: Object.fromEntries(mem.tomOpponentBelievesAiHas),
    probableOpponentCards: recon.map(r => ({ card: `${r.card.v}${r.card.s}`, p: r.probability.toFixed(2) })),
    activeSuitStripPlan: mem.currentSuitStripPlan ? {
      targetSuit: mem.currentSuitStripPlan.targetSuit,
      cardsRemaining: mem.currentSuitStripPlan.cardsToPlay.length,
      bridge: mem.currentSuitStripPlan.bridgeCard ? `${mem.currentSuitStripPlan.bridgeCard.v}${mem.currentSuitStripPlan.bridgeSuit}` : null,
    } : null,
    handClusters: clusters.map(cl => ({ type: cl.type, key: cl.key, count: cl.cards.length, strength: +cl.strength.toFixed(2) })),
  };
};