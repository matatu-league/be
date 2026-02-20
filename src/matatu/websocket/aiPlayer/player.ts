// AI Player - Execution Layer v5.0
// Fully integrated with Grandmaster Engine v4.0
// Supports: Suit Stripping, Surprise Finish, Skip Banking, Penalty Lock, Hand Compression
// @ts-nocheck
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
  AI_CONFIG,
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

const playCard = (
  card: Card,
  context: DrawPlayContext,
  forcedSuit?: string,
): PlayResult => {
  const { gameState, playerId, currentHand, actions } = context;
  const rules = gameState.rules || 'JOKERS';

  const { canPlay, result } = canPlayCard(card, gameState);

  if (!canPlay) {
    return { success: false, updatedGameState: gameState, updatedHand: currentHand, actions: [...actions] };
  }

  const updatedHand = currentHand.filter(c => !(c.v === card.v && c.s === card.s));
  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];

  const isMaster = actsAsMasterCard(card, rules);
  const requiresSuitChoice = result.type === NextActionType.CHOOSE_SUIT && !isMaster && updatedHand.length > 0;

  let nextPenalty: number;
  if (isMaster) {
    nextPenalty = 0;
  } else if (result.type === NextActionType.TRANSFER_PENALTY) {
    nextPenalty = result.nextPlayerPenaltyCount || 0;
  } else if (result.type === NextActionType.REDUCE_PENALTY) {
    nextPenalty = 0;
  } else {
    nextPenalty = result.nextPlayerPenaltyCount || 0;
  }

  const chosenSuit = requiresSuitChoice ? (forcedSuit || selectOptimalSuit(gameState, playerId)) : isMaster ? undefined : gameState.chosenSuit;

  const updatedGameState: GameState = {
    ...gameState,
    currentCard: card,
    chosenSuit,
    activePenaltyCount: nextPenalty,
  };

  const continueTurn =
    result.type === NextActionType.SKIP_TURN &&
    updatedGameState.activePenaltyCount === 0 &&
    updatedHand.length > 0;

  return { success: true, updatedGameState, updatedHand, actions: updatedActions, actionResult: result, requiresSuitChoice, continueTurn };
};

const drawPenaltyCards = (context: DrawPlayContext, penaltyCount: number): DrawResult => {
  let finalHand = [...context.currentHand];
  let finalDeck = [...context.gameState.deck];
  let allActions = [...context.actions];

  for (let i = 0; i < penaltyCount && finalDeck.length > 0; i++) {
    const r = drawCard({ ...context, gameState: { ...context.gameState, deck: finalDeck }, currentHand: finalHand, actions: [] });
    if (!r.success) break;
    finalHand = r.updatedHand;
    finalDeck = r.updatedDeck;
    allActions.push(...r.actions);
  }

  return { success: allActions.length > context.actions.length, updatedDeck: finalDeck, updatedHand: finalHand, actions: allActions };
};

// ═══════════════════════════════════════════════════════════════════════════
//  CARD SELECTION HELPERS
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Score a card for play priority — used in skip chain continuation.
 * Respects skip-banking and penalty-lock rules.
 */
const scoreCardForPlay = (
  card: Card,
  gameState: GameState,
  playerId: string,
): number => {
  const rules = gameState.rules || 'JOKERS';
  const opps = Object.values(gameState.players).filter(p => p !== gameState.players[playerId]);
  const minOpp = opps.length > 0 ? Math.min(...opps.map(p => p.hand?.length ?? 99)) : 99;
  const aiHand = gameState.players[playerId]?.hand || [];
  const phase = aiHand.length <= 3 || minOpp <= 3 ? 'LATE' : aiHand.length <= 7 ? 'MID' : 'EARLY';

  // Skip banking: only spend skips if it matters
  if (isSkipCard(card)) {
    if (minOpp <= 1) return 1000;
    if (minOpp <= 2) return 900;
    // Skip banking threshold: don't spend skips early
    if (aiHand.length > AI_CONFIG.skipBankThreshold && minOpp > AI_CONFIG.skipBankThreshold) return 100; // banked
    if (phase === 'LATE') return 700;
    if (phase === 'MID') return 500;
    return 200;
  }

  if (isJoker(card)) {
    if (aiHand.length === 1) return 950;
    if (minOpp <= 2) return 800;
    return 400;
  }

  if (actsAsMasterCard(card, rules)) {
    if (gameState.activePenaltyCount > 0) return 850;
    if (aiHand.length === 1) return 900;
    return -100;
  }

  if (isAce(card)) {
    if (aiHand.length === 1) return 800;
    if (phase === 'LATE') return 600;
    if (minOpp <= 3) return 500;
    return 150;
  }

  // Penalty lock: hold penalties until opponent is vulnerable
  if (isPenaltyCard(card, rules) && !isJoker(card)) {
    if (aiHand.length === 1) return 700;
    if (minOpp <= AI_CONFIG.penaltyLockThreshold) return 600;
    if (minOpp > 6) return 100; // Too early — don't use penalties
    return 300;
  }

  if (isNormalCard(card, rules)) {
    const base = 100 + card.v * 5;
    if (phase === 'EARLY') return base + 50;
    return base;
  }

  if (isCuttingCard(card)) {
    if (aiHand.length <= 2) return 50;
    return 80;
  }

  return card.v;
};

const getBestPlayableCard = (hand: Card[], gameState: GameState, playerId: string): Card | null => {
  const playable = hand.filter(c => canPlayCard(c, gameState).canPlay);
  if (playable.length === 0) return null;
  return playable.sort((a, b) => scoreCardForPlay(b, gameState, playerId) - scoreCardForPlay(a, gameState, playerId))[0];
};

// ═══════════════════════════════════════════════════════════════════════════
//  SKIP CHAIN EXECUTOR
// ═══════════════════════════════════════════════════════════════════════════

const executeSkipChain = (
  initialContext: DrawPlayContext,
  firstSkipCard: Card,
  playerId: string,
): { context: DrawPlayContext; newSuit?: string } => {
  let context = { ...initialContext };
  let newSuit: string | undefined;

  const firstPlay = playCard(firstSkipCard, context);
  if (!firstPlay.success) return { context };

  context = {
    ...context,
    gameState: firstPlay.updatedGameState,
    currentHand: firstPlay.updatedHand,
    actions: firstPlay.actions,
  };

  let continueTurn = firstPlay.continueTurn || false;

  while (continueTurn && context.currentHand.length > 0) {
    const next = getBestPlayableCard(context.currentHand, context.gameState, playerId);
    if (!next) break;

    const r = playCard(next, context);
    if (!r.success) break;

    context = {
      ...context,
      gameState: r.updatedGameState,
      currentHand: r.updatedHand,
      actions: r.actions,
    };

    if (r.requiresSuitChoice) {
      newSuit = selectOptimalSuit(context.gameState, playerId);
    }

    continueTurn = r.continueTurn || false;
  }

  // Draw one card after chain ends (if hand not empty)
  if (context.currentHand.length > 0) {
    const drawResult = drawCard({ ...context, gameState: context.gameState });
    if (drawResult.success) {
      context = {
        ...context,
        gameState: { ...context.gameState, deck: drawResult.updatedDeck },
        currentHand: drawResult.updatedHand,
        actions: drawResult.actions,
      };
    }
  }

  return { context, newSuit };
};

// ═══════════════════════════════════════════════════════════════════════════
//  DRAW-UNTIL-PLAYABLE SEQUENCE
// ═══════════════════════════════════════════════════════════════════════════

const executeDrawAndPlaySequence = (
  initialGameState: GameState,
  playerId: string,
): ActionCard[] => {
  let context: DrawPlayContext = {
    gameState: initialGameState,
    playerId,
    currentHand: [...initialGameState.players[playerId].hand],
    actions: [],
  };

  const bestInHand = getBestPlayableCard(context.currentHand, context.gameState, playerId);
  if (bestInHand) {
    if (isSkipCard(bestInHand)) {
      const { context: chainCtx } = executeSkipChain(context, bestInHand, playerId);
      return chainCtx.actions;
    }
    const playResult = playCard(bestInHand, context);
    if (playResult.success) {
      if (playResult.continueTurn) {
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand,
          actions: playResult.actions,
        };
        let cont = true;
        while (cont && context.currentHand.length > 0) {
          const next = getBestPlayableCard(context.currentHand, context.gameState, playerId);
          if (!next) break;
          const r = playCard(next, context);
          if (!r.success) break;
          context = { ...context, gameState: r.updatedGameState, currentHand: r.updatedHand, actions: r.actions };
          cont = r.continueTurn || false;
        }
        if (context.currentHand.length > 0) {
          const dr = drawCard(context);
          if (dr.success) context.actions = dr.actions;
        }
        return context.actions;
      }
      return playResult.actions;
    }
  }

  const maxDraws = 30;
  let drawCount = 0;

  while (drawCount < maxDraws) {
    const drawResult = drawCard(context);
    drawCount++;

    if (!drawResult.success) break;

    context = {
      ...context,
      gameState: { ...context.gameState, deck: drawResult.updatedDeck },
      currentHand: drawResult.updatedHand,
      actions: drawResult.actions,
    };

    const drawnCard = drawResult.drawnCard!;
    const { canPlay } = canPlayCard(drawnCard, context.gameState);

    if (canPlay) {
      if (isSkipCard(drawnCard)) {
        const { context: chainCtx, newSuit } = executeSkipChain(context, drawnCard, playerId);
        return chainCtx.actions;
      }
      const playResult = playCard(drawnCard, context);
      if (playResult.success) return playResult.actions;
    }

    break;
  }

  return context.actions;
};

// ═══════════════════════════════════════════════════════════════════════════
//  PENALTY HANDLER
// ═══════════════════════════════════════════════════════════════════════════

const executePenaltyHandler = (
  gameState: GameState,
  playerId: string,
): { cards: ActionCard[]; newSuit?: string; activePenaltyCount: number } => {
  const hand = gameState.players[playerId].hand;
  const rules = gameState.rules || 'JOKERS';

  let context: DrawPlayContext = { gameState, playerId, currentHand: [...hand], actions: [] };

  // Priority 1: Master card
  const masterCard = hand.find(c => actsAsMasterCard(c, rules));
  if (masterCard && canPlayCard(masterCard, gameState).canPlay) {
    const r = playCard(masterCard, context);
    if (r.success) return { cards: r.actions, newSuit: undefined, activePenaltyCount: 0 };
  }

  // Priority 2: Best penalty counter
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

      return { cards: r.actions, newSuit: undefined, activePenaltyCount: r.actionResult?.nextPlayerPenaltyCount ?? 0 };
    }
  }

  // Priority 3: Draw all penalty cards
  const dr = drawPenaltyCards(context, gameState.activePenaltyCount);
  return { cards: dr.actions, newSuit: undefined, activePenaltyCount: 0 };
};

// ═══════════════════════════════════════════════════════════════════════════
//  MAIN MOVE DECISION  (Grandmaster Engine v4.0 integrated)
// ═══════════════════════════════════════════════════════════════════════════

const makeAIDecision = (
  gameState: GameState,
  playerId: string,
  opponentId?: string,
): { cards: ActionCard[]; newSuit?: string; activePenaltyCount: number } => {
  const rules = gameState.rules || 'JOKERS';
  const hand = gameState.players[playerId]?.hand || [];

  // ── Penalty active ────────────────────────────────────────────────────────
  if (gameState.activePenaltyCount > 0) {
    return executePenaltyHandler(gameState, playerId);
  }

  // ── Empty hand ────────────────────────────────────────────────────────────
  if (hand.length === 0) {
    const ctx: DrawPlayContext = { gameState, playerId, currentHand: [], actions: [] };
    const dr = drawCard(ctx);
    return { cards: dr.success ? dr.actions : [{ type: 'DRAW', v: 0, s: 'H' }], activePenaltyCount: 0 };
  }

  // ── Grandmaster Engine Decision ───────────────────────────────────────────
  let cardToPlay: Card | null = null;
  let engineNewSuit: string | undefined;

  try {
    const { decision, selectedSuit } = getAIDecision(gameState, playerId, opponentId);
    cardToPlay = decision.cardToPlay || null;
    engineNewSuit = selectedSuit;
  } catch (_) {
    cardToPlay = getBestPlayableCard(hand, gameState, playerId);
  }

  // Validate engine card
  if (!cardToPlay || !canPlayCard(cardToPlay, gameState).canPlay) {
    cardToPlay = getBestPlayableCard(hand, gameState, playerId);
  }

  const context: DrawPlayContext = { gameState, playerId, currentHand: [...hand], actions: [] };

  // ── SKIP: enter skip chain ─────────────────────────────────────────────
  if (cardToPlay && isSkipCard(cardToPlay)) {
    const { context: chainCtx, newSuit } = executeSkipChain(context, cardToPlay, playerId);
    const lastPlay = [...chainCtx.actions].reverse().find(a => a.type === 'PLAY');
    let finalPenalty = 0;
    if (lastPlay) {
      const lastCard = { v: lastPlay.v, s: lastPlay.s };
      const r = getNextAction({
        prevCard: gameState.currentCard,
        playedCard: lastCard,
        selectedSuit: gameState.chosenSuit as any,
        isPenaltyActive: false,
        currentPenaltyCount: 0,
        nextPlayerPenaltyCount: 0,
        rules,
      });
      finalPenalty = r.nextPlayerPenaltyCount || 0;
    }
    return { cards: chainCtx.actions, newSuit, activePenaltyCount: finalPenalty };
  }

  // ── ACE / JOKER: play, choose suit (with strip plan awareness), end turn ──
  if (cardToPlay && (isAce(cardToPlay) || isJoker(cardToPlay))) {
    const isMaster = actsAsMasterCard(cardToPlay, rules);
    const targetSuit = !isMaster ? (engineNewSuit || selectOptimalSuit(gameState, playerId)) : undefined;

    const r = playCard(cardToPlay, context, targetSuit);
    if (r.success) {
      return {
        cards: r.actions,
        newSuit: r.requiresSuitChoice ? targetSuit : undefined,
        activePenaltyCount: r.actionResult?.nextPlayerPenaltyCount ?? 0,
      };
    }
  }

  // ── NORMAL / PENALTY / CUTTING card ───────────────────────────────────
  if (cardToPlay) {
    const r = playCard(cardToPlay, context);
    if (r.success) {
      return {
        cards: r.actions,
        newSuit: r.requiresSuitChoice ? (engineNewSuit || selectOptimalSuit(gameState, playerId)) : undefined,
        activePenaltyCount: r.actionResult?.nextPlayerPenaltyCount ?? 0,
      };
    }
  }

  // ── No playable card → draw sequence ─────────────────────────────────────
  const drawActions = executeDrawAndPlaySequence(gameState, playerId);

  if (drawActions.length > 0) {
    let newSuit: string | undefined;
    const lastPlay = [...drawActions].reverse().find(a => a.type === 'PLAY');
    if (lastPlay) {
      const lc = { v: lastPlay.v, s: lastPlay.s };
      if ((isAce(lc) || isJoker(lc)) && !actsAsMasterCard(lc, rules)) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }
    }

    let simCurrentCard = gameState.currentCard;
    let simChosenSuit = gameState.chosenSuit;
    let simPenalty = 0;
    for (const action of drawActions) {
      if (action.type !== 'PLAY') continue;
      const card = { v: action.v, s: action.s };
      const r = getNextAction({
        prevCard: simCurrentCard,
        playedCard: card,
        selectedSuit: simChosenSuit as any,
        isPenaltyActive: simPenalty > 0,
        currentPenaltyCount: simPenalty,
        nextPlayerPenaltyCount: 0,
        rules,
      });
      simCurrentCard = card;
      simPenalty = r.nextPlayerPenaltyCount ?? 0;
      if ((isAce(card) || isJoker(card)) && !actsAsMasterCard(card, rules) && simPenalty === 0) {
        simChosenSuit = newSuit || selectOptimalSuit(gameState, playerId);
      }
    }

    return { cards: drawActions, newSuit, activePenaltyCount: simPenalty };
  }

  // ── Absolute fallback ─────────────────────────────────────────────────────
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
  const opponentId = Object.keys(gameState.players).find(id => id !== playerId) || 'opponent';
  return { gameId: gameState.gameId, from: playerId, to: opponentId, cards: result.cards, newSuit: result.newSuit, activePenaltyCount: result.activePenaltyCount };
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

  const phase: 'EARLY' | 'MID' | 'LATE' =
    aiHand.length > 10 || minOpp > 10 ? 'EARLY' :
    aiHand.length <= 3 || minOpp <= 3 ? 'LATE' : 'MID';

  const threatLevel = minOpp <= 1 ? 0.95 : minOpp <= 2 ? 0.85 : minOpp <= 3 ? 0.70 : minOpp <= 5 ? 0.40 : 0.15;

  let winProbability = 0.5;
  if (aiHand.length < minOpp) winProbability += 0.2;
  if (aiHand.length > minOpp + 3) winProbability -= 0.2;
  winProbability = Math.max(0.1, Math.min(0.9, winProbability));

  const strategy: 'AGGRESSIVE_OFFENSE' | 'OFFENSIVE' | 'DEFENSIVE' | 'BALANCED' =
    minOpp <= 2 ? 'AGGRESSIVE_OFFENSE' :
    aiHand.length < minOpp ? 'OFFENSIVE' :
    aiHand.length > minOpp + 2 ? 'DEFENSIVE' : 'BALANCED';

  return { phase, winProbability, threatLevel, strategy };
};

export const getAdvancedGameAssessment = getGameAssessment;
export { trackOpponentMove, trackOpponentDraw, onGameEnd };