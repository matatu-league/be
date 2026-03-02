// @ts-nocheck
// player.ts
// AI Player — Execution Layer v6.1

import { getNextAction, NextActionType } from '../../rules/rules';
import { ActionCard, AIMove, Card, GameState } from '../types';
import {
  getAIDecision,
  canPlayCard,
  evaluateCard,
  selectOptimalSuit,
  trackOpponentMove,
  trackOpponentDraw,
  onGameEnd,
  isAce,
  isAceOfSpades,
  isSkipCard,
  isPenaltyCard,
  isNormalCard,
  isCuttingCard,
  actsAsMasterCard,
  isJoker,
  getGamePhase,
  shouldAvoidCutting,
  isSafeToCondense,
  AI_CONFIG,
  getMostThreateningOpponent,
} from './grandmaster-ai';

// ═══════════════════════════════════════════════════════════════════════════
//  TYPES
// ═══════════════════════════════════════════════════════════════════════════

interface DrawPlayContext {
  gameState: GameState;
  playerId: string;
  currentHand: Card[];
  actions: ActionCard[];
}

interface DrawResult {
  success: boolean;
  drawnCard?: Card;
  updatedDeck: Card[];
  updatedHand: Card[];
  actions: ActionCard[];
}

interface PlayResult {
  success: boolean;
  updatedGameState: GameState;
  updatedHand: Card[];
  actions: ActionCard[];
  actionResult?: any;
  requiresSuitChoice?: boolean;
  continueTurn?: boolean;
}

interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: ActionCard[];
  newSuit?: string;
  activePenaltyCount: number;
}

// ═══════════════════════════════════════════════════════════════════════════
//  PRIMITIVES
// ═══════════════════════════════════════════════════════════════════════════

const drawCard = (context: DrawPlayContext): DrawResult => {
  const { gameState, currentHand, actions } = context;
  if (gameState.deck.length === 0) {
    return { success: false, updatedDeck: gameState.deck, updatedHand: currentHand, actions: [...actions] };
  }
  const drawnCard = gameState.deck[gameState.deck.length - 1];
  const updatedDeck = gameState.deck.slice(0, -1);
  const updatedHand = [...currentHand, drawnCard];
  const updatedActions = [...actions, { type: 'DRAW', v: drawnCard.v, s: drawnCard.s }];
  return { success: true, drawnCard, updatedDeck, updatedHand, actions: updatedActions };
};

const playCard = (card: Card, context: DrawPlayContext, forcedSuit?: string): PlayResult => {
  const { gameState, playerId, currentHand, actions } = context;
  const rules = gameState.rules || 'JOKERS';
  const { canPlay, result } = canPlayCard(card, gameState);
  if (!canPlay) {
    return { success: false, updatedGameState: gameState, updatedHand: currentHand, actions: [...actions] };
  }

  const updatedHand = currentHand.filter(c => !(c.v === card.v && c.s === card.s));
  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];
  
  const isMaster = actsAsMasterCard(card, rules);
  
  // NEW: 15 of S triggers suit request when no penalty is active
  const requiresSuitChoice = result.type === NextActionType.CHOOSE_SUIT && (!isMaster || gameState.activePenaltyCount === 0) && updatedHand.length > 0;

  let nextPenalty: number;
  if (isMaster && gameState.activePenaltyCount > 0) {
    nextPenalty = 0;
  } else if (result.type === NextActionType.TRANSFER_PENALTY) {
    let cardPenalty = 0;
    if (isJoker(card) || card.v === 50) cardPenalty = 5;
    else if (card.v === 2 || card.v === 3) cardPenalty = card.v;
    nextPenalty = (result.nextPlayerPenaltyCount && result.nextPlayerPenaltyCount > 0)
      ? result.nextPlayerPenaltyCount
      : (gameState.activePenaltyCount + cardPenalty);
  } else if (result.type === NextActionType.REDUCE_PENALTY) {
    nextPenalty = 0;
  } else {
    nextPenalty = result.nextPlayerPenaltyCount || 0;
  }

  const chosenSuit = requiresSuitChoice
    ? (forcedSuit || selectOptimalSuit(gameState, playerId))
    : (isMaster && gameState.activePenaltyCount > 0) ? undefined : gameState.chosenSuit;

  const updatedGameState: GameState = {
    ...gameState, currentCard: card, chosenSuit, activePenaltyCount: nextPenalty,
  };

  const continueTurn =
    result.type === NextActionType.SKIP_TURN &&
    updatedGameState.activePenaltyCount === 0 &&
    updatedHand.length > 0;

  return { success: true, updatedGameState, updatedHand, actions: updatedActions, actionResult: result, requiresSuitChoice, continueTurn };
};

const drawPenaltyCards = (context: DrawPlayContext, penaltyCount: number): DrawResult => {
  let finalHand  = [...context.currentHand];
  let finalDeck  = [...context.gameState.deck];
  let allActions = [...context.actions];

  for (let i = 0; i < penaltyCount && finalDeck.length > 0; i++) {
    const r = drawCard({ ...context, gameState: { ...context.gameState, deck: finalDeck }, currentHand: finalHand, actions: [] });
    if (!r.success) break;
    finalHand  = r.updatedHand;
    finalDeck  = r.updatedDeck;
    allActions.push(...r.actions);
  }
  return { success: allActions.length > context.actions.length, updatedDeck: finalDeck, updatedHand: finalHand, actions: allActions };
};

// ═══════════════════════════════════════════════════════════════════════════
//  CARD SELECTION HELPERS
// ═══════════════════════════════════════════════════════════════════════════

const scoreCardForPlay = (card: Card, gameState: GameState, playerId: string): number => {
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = opps.length > 0 ? Math.min(...opps.map(p => p.hand?.length ?? 99)) : 99;
  const aiHand = gameState.players[playerId]?.hand || [];
  const phase = aiHand.length <= 3 || minOpp <= 3 ? 'LATE' : aiHand.length <= 7 ? 'MID' : 'EARLY';

  const deckSize = gameState.deck?.length || 99;
  const depletionBonus = deckSize <= AI_CONFIG.deckDepletionCritical ? 2.5
    : deckSize <= AI_CONFIG.deckDepletionWarning ? 1.3 : 1.0;

  if (isSkipCard(card)) {
    if (minOpp <= 1) return 1000;
    if (minOpp <= 2) return 900;
    if (aiHand.length > AI_CONFIG.skipBankThreshold && minOpp > AI_CONFIG.skipBankThreshold) return -100;
    if (phase === 'LATE') return 700;
    if (phase === 'MID') return 100;
    return -200;
  }
  if (isJoker(card)) {
    if (aiHand.length === 1) return 950;
    if (minOpp <= 2) return 800;
    if (gameState.activePenaltyCount > 0) return 800;
    return -50;
  }
  if (actsAsMasterCard(card, rules)) {
    if (gameState.activePenaltyCount > 0) return 850;
    if (aiHand.length === 1) return 900;
    // NEW: Score highly as a late-game standard Ace when no penalty
    if (phase === 'LATE') return 650;
    if (minOpp <= 3) return 550;
    return 100;
  }
  if (isAce(card)) {
    if (aiHand.length === 1) return 800;
    if (phase === 'LATE') return 600;
    if (minOpp <= 3) return 500;
    return -100;
  }
  if (isPenaltyCard(card, rules) && !isJoker(card)) {
    if (aiHand.length === 1) return Math.round(700 * depletionBonus);
    if (minOpp <= AI_CONFIG.penaltyLockThreshold) return Math.round(600 * depletionBonus);
    if (gameState.activePenaltyCount > 0) return Math.round(800 * depletionBonus);
    if (phase === 'LATE') return Math.round(500 * depletionBonus);
    return -50;
  }
  if (isNormalCard(card, rules)) {
    const base = 100 + card.v * 5;
    if (phase === 'EARLY') return base + 50;
    return base;
  }
  if (isCuttingCard(card)) {
    if (shouldAvoidCutting(gameState, playerId, card)) return -5000;
    if (aiHand.length <= 2) return 50;
    return 80;
  }
  return card.v;
};

const getBestPlayableCard = (hand: Card[], gameState: GameState, playerId: string): Card | null => {
  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return null;
  const scored = playable.map(c => ({ c, score: scoreCardForPlay(c, gameState, playerId) })).sort((a,b) => b.score - a.score);
  if (scored[0].score < 0 && gameState.activePenaltyCount === 0) return null;
  return scored[0].c;
};

// ═══════════════════════════════════════════════════════════════════════════
//  SKIP CHAIN EXECUTOR
// ═══════════════════════════════════════════════════════════════════════════

const executeSkipChain = (
  initialContext: DrawPlayContext, firstSkipCard: Card, playerId: string,
): { context: DrawPlayContext; newSuit?: string } => {
  let context = { ...initialContext };
  let newSuit: string | undefined;

  const firstPlay = playCard(firstSkipCard, context);
  if (!firstPlay.success) return { context };

  context = { ...context, gameState: firstPlay.updatedGameState, currentHand: firstPlay.updatedHand, actions: firstPlay.actions };
  let continueTurn = firstPlay.continueTurn || false;

  while (continueTurn && context.currentHand.length > 0) {
    const next = getBestPlayableCard(context.currentHand, context.gameState, playerId);
    if (!next) break;
    const r = playCard(next, context);
    if (!r.success) break;
    context = { ...context, gameState: r.updatedGameState, currentHand: r.updatedHand, actions: r.actions };
    if (r.requiresSuitChoice) newSuit = selectOptimalSuit(context.gameState, playerId);
    continueTurn = r.continueTurn || false;
  }

  if (continueTurn && context.currentHand.length > 0) {
    const drawResult = drawCard({ ...context, gameState: context.gameState });
    if (drawResult.success) {
      context = { ...context, gameState: { ...context.gameState, deck: drawResult.updatedDeck }, currentHand: drawResult.updatedHand, actions: drawResult.actions };
    }
  }
  return { context, newSuit };
};

// ═══════════════════════════════════════════════════════════════════════════
//  DRAW-UNTIL-PLAYABLE SEQUENCE
// ═══════════════════════════════════════════════════════════════════════════

const executeDrawAndPlaySequence = (
  initialGameState: GameState, playerId: string, reserveMode = false,
): { actions: ActionCard[]; context: DrawPlayContext } => {
  let context: DrawPlayContext = {
    gameState: initialGameState, playerId,
    currentHand: [...initialGameState.players[playerId].hand], actions: [],
  };
  const rules = initialGameState.rules || 'JOKERS';

  if (!reserveMode) {
    const bestInHand = getBestPlayableCard(context.currentHand, context.gameState, playerId);
    if (bestInHand) {
      if (isSkipCard(bestInHand)) {
        const { context: chainCtx } = executeSkipChain(context, bestInHand, playerId);
        return { actions: chainCtx.actions, context: chainCtx };
      }
      const playResult = playCard(bestInHand, context);
      if (playResult.success) {
        if (playResult.continueTurn) {
          context = { ...context, gameState: playResult.updatedGameState, currentHand: playResult.updatedHand, actions: playResult.actions };
          let cont = true;
          while (cont && context.currentHand.length > 0) {
            const next = getBestPlayableCard(context.currentHand, context.gameState, playerId);
            if (!next) break;
            const r = playCard(next, context);
            if (!r.success) break;
            context = { ...context, gameState: r.updatedGameState, currentHand: r.updatedHand, actions: r.actions };
            cont = r.continueTurn || false;
          }
          if (cont && context.currentHand.length > 0) {
            const dr = drawCard(context);
            if (dr.success) context.actions = dr.actions;
          }
          return { actions: context.actions, context };
        }
        context = { ...context, gameState: playResult.updatedGameState, currentHand: playResult.updatedHand, actions: playResult.actions };
        return { actions: playResult.actions, context };
      }
    }
  }

  const deckSize = initialGameState.deck?.length || 99;
  const maxDraws = reserveMode ? 1 : (deckSize <= AI_CONFIG.deckDepletionCritical ? 3 : 30);
  let drawCount = 0;

  while (drawCount < maxDraws) {
    const drawResult = drawCard(context);
    drawCount++;
    if (!drawResult.success) break;

    context = { ...context, gameState: { ...context.gameState, deck: drawResult.updatedDeck }, currentHand: drawResult.updatedHand, actions: drawResult.actions };
    const drawnCard = drawResult.drawnCard!;
    const { canPlay } = canPlayCard(drawnCard, context.gameState);

    if (canPlay) {
      if (reserveMode && (isSkipCard(drawnCard) || isPenaltyCard(drawnCard, rules) || isAce(drawnCard) || isCuttingCard(drawnCard))) break;
      if (isSkipCard(drawnCard)) {
        const { context: chainCtx } = executeSkipChain(context, drawnCard, playerId);
        return { actions: chainCtx.actions, context: chainCtx };
      }
      const playResult = playCard(drawnCard, context);
      if (playResult.success) {
        context = { ...context, gameState: playResult.updatedGameState, currentHand: playResult.updatedHand, actions: playResult.actions };
        return { actions: playResult.actions, context };
      }
    }
    if (reserveMode) break;
  }
  return { actions: context.actions, context };
};

// ═══════════════════════════════════════════════════════════════════════════
//  SMART PENALTY HANDLER
// ═══════════════════════════════════════════════════════════════════════════

const executePenaltyHandler = (
  gameState: GameState, playerId: string,
): { cards: ActionCard[]; newSuit?: string; activePenaltyCount: number } => {
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';
  let context: DrawPlayContext = { gameState, playerId, currentHand: [...hand], actions: [] };

  const penaltyCounters = hand.filter(c => {
    if (!isPenaltyCard(c, rules)) return false;
    const { canPlay, result } = canPlayCard(c, gameState);
    if (!canPlay) return false;
    return result.type === NextActionType.TRANSFER_PENALTY || result.type === NextActionType.REDUCE_PENALTY;
  });

  if (penaltyCounters.length > 0) {
    const sorted = penaltyCounters.sort((a, b) => {
      const ra = canPlayCard(a, gameState).result;
      const rb = canPlayCard(b, gameState).result;
      if (ra.type === NextActionType.TRANSFER_PENALTY && rb.type !== NextActionType.TRANSFER_PENALTY) return -1;
      if (rb.type === NextActionType.TRANSFER_PENALTY && ra.type !== NextActionType.TRANSFER_PENALTY) return 1;
      const av = isJoker(a) || a.v === 50 ? 5 : a.v;
      const bv = isJoker(b) || b.v === 50 ? 5 : b.v;
      return bv - av;
    });
    const counter = sorted[0];
    const { result: counterResult } = canPlayCard(counter, gameState);
    const r = playCard(counter, context);
    if (r.success) {
      context = { ...context, gameState: r.updatedGameState, currentHand: r.updatedHand, actions: r.actions };
      if (counterResult.type === NextActionType.REDUCE_PENALTY && (counterResult.drawCards || 0) > 0) {
        const dr = drawPenaltyCards(context, counterResult.drawCards!);
        return { cards: dr.actions, newSuit: undefined, activePenaltyCount: 0 };
      }
      return { cards: r.actions, newSuit: undefined, activePenaltyCount: r.updatedGameState.activePenaltyCount };
    }
  }

  const masterCard = hand.find(c => actsAsMasterCard(c, rules));
  if (masterCard && canPlayCard(masterCard, gameState).canPlay) {
    if (hand.length === 1 || isSafeToCondense(gameState, playerId)) {
      const r = playCard(masterCard, context);
      if (r.success) return { cards: r.actions, newSuit: undefined, activePenaltyCount: 0 };
    }
  }

  const dr = drawPenaltyCards(context, gameState.activePenaltyCount);
  return { cards: dr.actions, newSuit: undefined, activePenaltyCount: 0 };
};

// ═══════════════════════════════════════════════════════════════════════════
//  MAIN MOVE DECISION
// ═══════════════════════════════════════════════════════════════════════════

const makeAIDecision = (
  gameState: GameState, playerId: string, opponentId?: string,
): { cards: ActionCard[]; newSuit?: string; activePenaltyCount: number } => {
  const rules = gameState.rules || 'JOKERS';
  const hand = gameState.players[playerId]?.hand || [];

  if (gameState.activePenaltyCount > 0) {
    return executePenaltyHandler(gameState, playerId);
  }

  if (hand.length === 0) {
    const ctx: DrawPlayContext = { gameState, playerId, currentHand: [], actions: [] };
    const dr = drawCard(ctx);
    return { cards: dr.success ? dr.actions : [{ type: 'DRAW', v: 0, s: 'H' }], activePenaltyCount: 0 };
  }

  const primaryOpponent = opponentId || getMostThreateningOpponent(gameState, playerId) || undefined;

  let decision: any = null;
  let engineNewSuit: string | undefined;

  try {
    const aiResult = getAIDecision(gameState, playerId, primaryOpponent);
    decision = aiResult.decision;
    engineNewSuit = aiResult.selectedSuit;
  } catch (_) {}

  if (decision?.shouldDraw) {
    const { actions: drawActions, context: drawCtx } = executeDrawAndPlaySequence(gameState, playerId, true);
    return { cards: drawActions, newSuit: engineNewSuit, activePenaltyCount: drawCtx.gameState.activePenaltyCount };
  }

  let cardToPlay = decision?.cardToPlay || null;
  if (!cardToPlay || !canPlayCard(cardToPlay, gameState).canPlay) {
    cardToPlay = getBestPlayableCard(hand, gameState, playerId);
  }

  const context: DrawPlayContext = { gameState, playerId, currentHand: [...hand], actions: [] };

  if (cardToPlay && isSkipCard(cardToPlay)) {
    const { context: chainCtx, newSuit } = executeSkipChain(context, cardToPlay, playerId);
    return { cards: chainCtx.actions, newSuit, activePenaltyCount: chainCtx.gameState.activePenaltyCount };
  }

  // FIX: Ensure 15 S triggers suit request when no penalty is active
  // ── ACE / JOKER ────────────────────────────────────────────────────────
  if (cardToPlay && (isAce(cardToPlay) || isJoker(cardToPlay))) {
    const targetSuit = (!actsAsMasterCard(cardToPlay, rules) || gameState.activePenaltyCount === 0)
      ? (decision?.targetSuit || engineNewSuit || selectOptimalSuit(gameState, playerId, primaryOpponent))
      : undefined;
    const r = playCard(cardToPlay, context, targetSuit);
    if (r.success) {
      return { cards: r.actions, newSuit: r.requiresSuitChoice ? targetSuit : undefined, activePenaltyCount: r.updatedGameState.activePenaltyCount };
    }
  }

  if (cardToPlay) {
    const r = playCard(cardToPlay, context);
    if (r.success) {
      return { cards: r.actions, newSuit: r.requiresSuitChoice ? (engineNewSuit || selectOptimalSuit(gameState, playerId, primaryOpponent)) : undefined, activePenaltyCount: r.updatedGameState.activePenaltyCount };
    }
  }

  const { actions: drawActions, context: drawCtx } = executeDrawAndPlaySequence(gameState, playerId);

  if (drawActions.length > 0) {
    let newSuit: string | undefined;
    const lastPlay = [...drawActions].reverse().find(a => a.type === 'PLAY');
    if (lastPlay) {
      const lc = { v: lastPlay.v, s: lastPlay.s } as Card;
      if ((isAce(lc) || isJoker(lc)) && (!actsAsMasterCard(lc, rules) || gameState.activePenaltyCount === 0)) {
        newSuit = selectOptimalSuit(gameState, playerId, primaryOpponent);
      }
    }
    return { cards: drawActions, newSuit, activePenaltyCount: drawCtx.gameState.activePenaltyCount };
  }

  const fallbackCard = hand[0] || { v: 0, s: 'H' };
  return { cards: [{ type: 'DRAW', v: fallbackCard.v, s: fallbackCard.s, count: 1 }], activePenaltyCount: 0 };
};

// ═══════════════════════════════════════════════════════════════════════════
//  MOVE DATA BUILDER
// ═══════════════════════════════════════════════════════════════════════════

const createMoveData = (
  gameState: GameState,
  result: { cards: ActionCard[]; newSuit?: string; activePenaltyCount: number },
  playerId: string,
): MoveData => {
  const opponentId = getMostThreateningOpponent(gameState, playerId)
    || Object.keys(gameState.players).find(id => id !== playerId)
    || 'opponent';
  return {
    gameId: gameState.gameId, from: playerId, to: opponentId,
    cards: result.cards, newSuit: result.newSuit, activePenaltyCount: result.activePenaltyCount,
  };
};

// ═══════════════════════════════════════════════════════════════════════════
//  PUBLIC API
// ═══════════════════════════════════════════════════════════════════════════

export const handleAIMove = async (gameState: GameState, opponentId?: string): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;
  if (!gameState.players[aiPlayerId]) throw new Error('Invalid AI player ID');
  const result = makeAIDecision(gameState, aiPlayerId, opponentId);
  return createMoveData(gameState, result, aiPlayerId);
};

export const getGameAssessment = (gameState: GameState) => {
  const aiPlayerId = gameState.currentTurn || Object.keys(gameState.players)[0];
  const aiHand = gameState.players[aiPlayerId]?.hand || [];
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[aiPlayerId]);
  const minOpp = opps.length > 0 ? Math.min(...opps.map(p => p.hand?.length ?? 99)) : 99;
  const deckSize = gameState.deck?.length || 0;

  const phase: 'EARLY' | 'MID' | 'LATE' =
    aiHand.length > 10 || minOpp > 10 ? 'EARLY' :
    aiHand.length <= 3 || minOpp <= 3 ? 'LATE' : 'MID';

  const threatLevel = minOpp <= 1 ? 0.95 : minOpp <= 2 ? 0.85 : minOpp <= 3 ? 0.70 : minOpp <= 5 ? 0.40 : 0.15;

  let winProbability = 0.5;
  if (aiHand.length < minOpp) winProbability += 0.2;
  if (aiHand.length > minOpp + 3) winProbability -= 0.2;
  if (deckSize <= AI_CONFIG.deckDepletionCritical) {
    const penCount = aiHand.filter(c => isPenaltyCard(c, gameState.rules)).length;
    winProbability += penCount > 0 ? 0.1 : -0.05;
  }
  winProbability = Math.max(0.1, Math.min(0.9, winProbability));

  const strategy: 'AGGRESSIVE_OFFENSE' | 'OFFENSIVE' | 'DEFENSIVE' | 'BALANCED' =
    minOpp <= 2 ? 'AGGRESSIVE_OFFENSE' :
    aiHand.length < minOpp ? 'OFFENSIVE' :
    aiHand.length > minOpp + 2 ? 'DEFENSIVE' : 'BALANCED';

  const primaryThreat = getMostThreateningOpponent(gameState, aiPlayerId);

  return {
    phase, winProbability, threatLevel, strategy,
    deckSize,
    deckDepletionLevel: deckSize <= AI_CONFIG.deckDepletionCritical ? 'CRITICAL'
      : deckSize <= AI_CONFIG.deckDepletionWarning ? 'WARNING' : 'NORMAL',
    primaryThreat,
    playerCount: Object.keys(gameState.players).length,
  };
};

export const getAdvancedGameAssessment = getGameAssessment;
export { trackOpponentMove, trackOpponentDraw, onGameEnd };