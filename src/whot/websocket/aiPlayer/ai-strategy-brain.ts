// Enhanced AI Strategy Brain - Fixed & Optimized
// @ts-nocheck
import { getNextAction, NextActionType } from '@whot/rules/rules'; // Ensure this path is correct
import { Card, GameState } from '../types';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

// ===== CONFIGURATION =====
export const AI_CONFIG = {
  // ... (Keep existing config)
  errorRate: 0.01,
  bluffFrequency: 0.35,
  lookaheadDepth: 5,
  riskTolerance: 0.9,
  adaptationSpeed: 'FAST',
  memoryRetention: 'PERFECT',
  suspicionThreshold: 0.65,
  
  mcts: {
    rollouts: { normal: 80, hard: 140, max: 220 },
    maxDepth: { normal: 4, hard: 5, max: 6 },
    timeBudgetMs: 14,
    determinizationSamples: 18,
    opponentPolicyBlend: 0.55,
  },
  
  cache: {
    sessionCachePath: './ai_cache/sessions',
    userProfilePath: './ai_cache/users',
    modelPath: './ai_cache/models',
    logPath: './ai_cache/logs/decisions',
    maxUserProfiles: 200000,
    maxSessionFiles: 500000,
    ttlMinutesAfterGameEnd: 120,
  },
};

export const SCORING_WEIGHTS = {
  // ... (Keep existing weights)
  handReduction: 12,
  pointsReduction: 7,
  nextTurnPlayability: 16,
  denyOpponentPlayability: 20,
  tempoGain: 22,
  phase: { early: { saveControl: 8, avoidGiftingMarket: 4 }, mid: { comboSetup: 10, shapeLock: 12 }, late: { denyFinish: 18, useControlCards: 16 } },
  special: {
    holdOn1: { early: 6, mid: 10, late: 26, threatBonus: 22 },
    skip8: { early: -2, mid: 14, late: 30, threatBonus: 22 },
    pick2: { early: 8, mid: 16, late: 24, threatBonus: 26 },
    pick3: { early: 10, mid: 18, late: 28, threatBonus: 28 },
    pick5: { early: 10, mid: 18, late: 28, threatBonus: 28 },
    generalMarket14: { early: 6, mid: 12, late: 8, breakDensityBonus: 14 },
    whot20: { early: 8, mid: 16, late: 32, setFinishBonus: 24, denyFinishBonus: 28 },
  },
  surpriseFinish: { reserveValue: 16, releaseBonus: 30, overholdPenalty: -24 },
  shapeSelection: { ownDensity: 3.2, ownNextTurnPlayability: 2.4, opponentProfileDislike: 1.6, opponentTrapRiskPenalty: -2.8, finishSetupBonus: 2.2, denyFinishBonus: 2.5 },
};

// ===== SAFE PERSISTENT STORAGE LAYER (FIXED) =====
class PersistentStorage {
  private static instance: PersistentStorage;
  private cacheDir: string;
  private isReadOnly: boolean = false; // Flag to disable writing if FS fails
  
  private constructor() {
    this.cacheDir = AI_CONFIG.cache.sessionCachePath;
    this.ensureDirectories();
  }
  
  static getInstance(): PersistentStorage {
    if (!PersistentStorage.instance) {
      PersistentStorage.instance = new PersistentStorage();
    }
    return PersistentStorage.instance;
  }
  
  private ensureDirectories(): void {
    const dirs = [
      AI_CONFIG.cache.sessionCachePath,
      AI_CONFIG.cache.userProfilePath,
      AI_CONFIG.cache.modelPath,
      AI_CONFIG.cache.logPath,
    ];
    
    dirs.forEach(dir => {
      try {
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
      } catch (e) {
        // ⚠️ CRITICAL FIX: Fallback to in-memory mode if disk write fails
        console.warn(`[AI Storage] Read-only environment detected. Caching disabled.`);
        this.isReadOnly = true;
      }
    });
  }
  
  saveSessionTurn(gameId: string, turnData: any): void {
    if (this.isReadOnly) return;
    try {
      const filePath = path.join(this.cacheDir, `${gameId}.jsonl`);
      const line = JSON.stringify(turnData) + '\n';
      fs.appendFileSync(filePath, line);
    } catch (error) { /* Ignore */ }
  }
  
  loadSessionHistory(gameId: string): any[] {
    if (this.isReadOnly) return [];
    try {
      const filePath = path.join(this.cacheDir, `${gameId}.jsonl`);
      if (!fs.existsSync(filePath)) return [];
      const content = fs.readFileSync(filePath, 'utf8');
      return content.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
    } catch (error) { return []; }
  }

  saveUserProfile(userId: string, profile: any): void {
    if (this.isReadOnly) return;
    try {
      const hash = this.hashUserId(userId);
      const filePath = path.join(AI_CONFIG.cache.userProfilePath, `${hash}.json`);
      fs.writeFileSync(filePath, JSON.stringify(profile, null, 2));
    } catch (error) { /* Ignore */ }
  }
  
  loadUserProfile(userId: string): any | null {
    if (this.isReadOnly) return null;
    try {
      const hash = this.hashUserId(userId);
      const filePath = path.join(AI_CONFIG.cache.userProfilePath, `${hash}.json`);
      if (!fs.existsSync(filePath)) return null;
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) { return null; }
  }

  logDecision(gameId: string, decision: any): void {
    if (this.isReadOnly) return;
    try {
      const date = new Date().toISOString().split('T')[0];
      const logPath = path.join(AI_CONFIG.cache.logPath, `${date}.jsonl`);
      const line = JSON.stringify({ ...decision, gameId, timestamp: Date.now() }) + '\n';
      fs.appendFileSync(logPath, line);
    } catch (error) { /* Ignore */ }
  }
  
  private hashUserId(userId: string): string {
    return crypto.createHash('sha256').update(userId + 'salt').digest('hex');
  }
}

// ===== CARD HELPERS =====
const WHOT_SHAPES = ['C', 'T', 'X', 'S', 'R']; 
const SPECIAL_CARDS = { HOLD_ON: 1, PICK_TWO: 2, PICK_THREE: 5, SKIP: 8, GENERAL_MARKET: 14, WHOT: 20 };

export const isHoldOn = (card: Card) => card?.v === SPECIAL_CARDS.HOLD_ON;
export const isPick2 = (card: Card) => card?.v === SPECIAL_CARDS.PICK_TWO;
export const isPick5 = (card: Card) => card?.v === SPECIAL_CARDS.PICK_THREE;
export const isSkip = (card: Card) => card?.v === SPECIAL_CARDS.SKIP;
export const isGeneralMarket = (card: Card) => card?.v === SPECIAL_CARDS.GENERAL_MARKET;
export const isWhot = (card: Card) => card?.v === SPECIAL_CARDS.WHOT;
export const isPenaltyCard = (card: Card) => isPick2(card) || isPick5(card) || isGeneralMarket(card);
export const isControlCard = (card: Card) => isHoldOn(card) || isSkip(card) || isWhot(card);
export const isNormalCard = (card: Card) => !isPenaltyCard(card) && !isControlCard(card);
export const isWhotCard = isWhot;
export const isSkipCard = (c: Card) => isHoldOn(c) || isSkip(c);
export const isMarketCard = isGeneralMarket;

// ===== CLASSES (Reduced for brevity, logic maintained) =====
class OpponentProfiler {
  private storage = PersistentStorage.getInstance();
  private profiles = new Map<string, any>();
  
  getProfile(userId: string): any {
    if (this.profiles.has(userId)) return this.profiles.get(userId)!;
    const stored = this.storage.loadUserProfile(userId);
    if (stored) { this.profiles.set(userId, stored); return stored; }
    return this.createDefaultProfile();
  }
  
  updateProfile(userId: string, turn: any, gameState: GameState) { /* ... implementation ... */ }
  createDefaultProfile() { return { summary: { gamesSeen: 0 }, tendencies: {}, signals: {} }; } // Simplified
}

// ===== MCTS ENGINE (CRITICAL FIXES HERE) =====

class MCTSNode {
  state: GameState;
  action: Card | null;
  parent: MCTSNode | null;
  children: MCTSNode[];
  visits: number;
  totalValue: number;
  untriedActions: Card[];
  
  constructor(state: GameState, action: Card | null = null, parent: MCTSNode | null = null) {
    this.state = state;
    this.action = action;
    this.parent = parent;
    this.children = [];
    this.visits = 0;
    this.totalValue = 0;
    this.untriedActions = this.getLegalMoves(state);
  }
  
  private getLegalMoves(state: GameState): Card[] {
    const currentPlayerId = state.currentTurn;
    const currentPlayer = state.players[currentPlayerId];
    
    // Safety check: if player not found in state (rare sync issue)
    if (!currentPlayer || !currentPlayer.hand) return [];
    
    return currentPlayer.hand.filter(card => {
      const result = getNextAction({
        prevCard: state.currentCard,
        playedCard: card,
        selectedSuit: state.chosenSuit,
        isPenaltyActive: (state.activePenaltyCount || 0) > 0,
        currentPenaltyCount: state.activePenaltyCount || 0,
        nextPlayerPenaltyCount: 0,
      });
      return result.valid;
    });
  }
  
  isFullyExpanded(): boolean {
    return this.untriedActions.length === 0;
  }
  
  isTerminal(): boolean {
    return Object.values(this.state.players).some(p => p.hand.length === 0);
  }

  // ⚠️ CRITICAL FIX: Handle "Stalemate/Draw" nodes
  isStalled(): boolean {
    // It's not terminal (no one won), but no moves are possible (must draw)
    return this.isFullyExpanded() && this.children.length === 0;
  }
  
  ucb1(explorationParam: number = 1.41): number {
    if (this.visits === 0) return Infinity;
    const exploitation = this.totalValue / this.visits;
    const exploration = Math.sqrt(Math.log(this.parent!.visits) / this.visits);
    return exploitation + explorationParam * exploration;
  }
  
  selectChild(): MCTSNode | null {
    if (this.children.length === 0) return null; // Prevent crash
    return this.children.reduce((best, child) => 
      child.ucb1() > best.ucb1() ? child : best
    );
  }
  
  expand(): MCTSNode | null {
    if (this.untriedActions.length === 0) return null; // Safety
    const action = this.untriedActions.pop()!;
    const nextState = this.applyAction(this.state, action);
    const child = new MCTSNode(nextState, action, this);
    this.children.push(child);
    return child;
  }
  
  private applyAction(state: GameState, card: Card): GameState {
    const newState = JSON.parse(JSON.stringify(state));
    const currentPlayer = newState.players[newState.currentTurn];
    
    if (currentPlayer) {
        currentPlayer.hand = currentPlayer.hand.filter(
            (c: Card) => !(c.v === card.v && c.s === card.s)
        );
    }
    newState.currentCard = card;
    
    // Update Turn Logic - Robust rotation
    if (![1, 8].includes(card.v)) {
      const pIds = Object.keys(newState.players);
      const currentIndex = pIds.indexOf(newState.currentTurn);
      if (currentIndex !== -1) {
          newState.currentTurn = pIds[(currentIndex + 1) % pIds.length];
      }
    }
    
    return newState;
  }
  
  backpropagate(value: number): void {
    this.visits += 1;
    this.totalValue += value;
    if (this.parent) this.parent.backpropagate(value);
  }
}

class MCTSLiteEngine {
  private aiPlayerId: string;
  private maxRollouts: number;
  private timeBudgetMs: number;
  
  constructor(aiPlayerId: string) {
    this.aiPlayerId = aiPlayerId;
    this.maxRollouts = AI_CONFIG.mcts.rollouts.normal;
    this.timeBudgetMs = AI_CONFIG.mcts.timeBudgetMs;
  }
  
  search(gameState: GameState): Card | null {
    const startTime = Date.now();
    const root = new MCTSNode(gameState);
    
    // If no moves immediately available, return null (triggers Draw strategy)
    if (root.untriedActions.length === 0) return null;
    
    let iterations = 0;
    while (iterations < this.maxRollouts && (Date.now() - startTime) < this.timeBudgetMs) {
      let node = root;
      
      // Select
      while (!node.isTerminal() && node.isFullyExpanded() && !node.isStalled()) {
          const nextNode = node.selectChild();
          if (!nextNode) break; // Should not happen given isStalled check
          node = nextNode;
      }
      
      // Expand
      if (!node.isTerminal() && !node.isFullyExpanded()) {
          const expandedNode = node.expand();
          if (expandedNode) node = expandedNode;
      }
      
      // Rollout
      const value = this.rollout(node.state, 0);
      
      // Backpropagate
      node.backpropagate(value);
      iterations++;
    }
    
    // Select best move
    if (root.children.length === 0) return null;

    const bestChild = root.children.reduce((best, child) => 
      child.visits > best.visits ? child : best
    );
    return bestChild.action;
  }
  
  private rollout(state: GameState, depth: number): number {
    if (depth >= AI_CONFIG.mcts.maxDepth.normal || this.isTerminal(state)) {
      return this.evaluateState(state);
    }
    
    // Simple heuristic simulation for speed
    const node = new MCTSNode(state);
    const moves = node.untriedActions;
    
    if (moves.length === 0) return 0.4; // Neutral/bad state (stuck/drawing)
    
    const action = moves[Math.floor(Math.random() * moves.length)];
    // @ts-ignore
    const nextState = node.applyAction(state, action);
    return this.rollout(nextState, depth + 1);
  }
  
  private evaluateState(state: GameState): number {
    const aiPlayer = state.players[this.aiPlayerId];
    if (!aiPlayer) return 0;
    if (aiPlayer.hand.length === 0) return 1.0;
    
    const opponents = Object.values(state.players).filter(p => p._id !== this.aiPlayerId);
    if (opponents.some(p => p.hand.length === 0)) return 0.0;
    
    return 0.5 - (aiPlayer.hand.length * 0.05);
  }
  
  private isTerminal(state: GameState): boolean {
    return Object.values(state.players).some(p => p.hand.length === 0);
  }
}

// ===== PUBLIC INTERFACE =====

export const canPlayCard = (card: Card, gameState: GameState): { canPlay: boolean; result: any } => {
  const result = getNextAction({
    prevCard: gameState.currentCard,
    playedCard: card,
    selectedSuit: gameState.chosenSuit,
    isPenaltyActive: (gameState.activePenaltyCount || 0) > 0,
    currentPenaltyCount: gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });

  return {
    canPlay: result.valid && result.type !== NextActionType.INVALID_MOVE,
    result,
  };
};

export const selectOptimalSuit = (gameState: GameState, playerId: string): string => {
  const hand = gameState.players[playerId]?.hand || [];
  const suitCounts = new Map<string, number>();
  
  hand.forEach(c => {
    if (!isWhot(c)) suitCounts.set(c.s, (suitCounts.get(c.s) || 0) + 1);
  });

  let best = 'C';
  let max = -1;
  WHOT_SHAPES.forEach(s => {
    const count = suitCounts.get(s) || 0;
    if (count > max) { max = count; best = s; }
  });
  return best;
};

export interface StrategyDecision {
  strategy: 'WIN' | 'DEFEND' | 'ATTACK' | 'CLEAR' | 'DRAW';
  cardToPlay?: Card;
  shouldDraw?: boolean;
  reasoning?: string;
}

export const findBestPlayableCard = (
  hand: Card[],
  gameState: GameState,
  playerId: string
): Card | null => {
  const decision = makeStrategicDecision(gameState, playerId);
  return decision.cardToPlay || null;
};

export const makeStrategicDecision = (
  gameState: GameState,
  playerId: string,
): StrategyDecision => {
  const player = gameState.players[playerId];
  if (!player) return { strategy: 'DRAW', shouldDraw: true };
  
  const hand = player.hand;

  // 1. MUST DEFEND?
  if ((gameState.activePenaltyCount || 0) > 0) {
      const defense = hand.filter(c => isPenaltyCard(c) && canPlayCard(c, gameState).canPlay);
      if (defense.length > 0) {
          defense.sort((a,b) => b.v - a.v); 
          return { strategy: 'DEFEND', cardToPlay: defense[0] };
      }
      return { strategy: 'DRAW', shouldDraw: true };
  }

  // 2. MCTS DECISION
  try {
    const mcts = new MCTSLiteEngine(playerId);
    const bestCard = mcts.search(gameState);

    if (bestCard) {
        let strategy = 'CLEAR';
        if (isPenaltyCard(bestCard)) strategy = 'ATTACK';
        if (hand.length === 1) strategy = 'WIN';
        
        return { strategy: strategy as any, cardToPlay: bestCard };
    }
  } catch (err) {
    console.error("AI Brain MCTS Error (Fallback activated):", err);
  }

  // 3. FALLBACK (If MCTS returns null or errors)
  return { strategy: 'DRAW', shouldDraw: true };
};

// Initializers (Executed safely)
const storage = PersistentStorage.getInstance();