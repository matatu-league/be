// AI Player - Execution Layer
// Handles HOW to execute decisions from the strategy brain
// @ts-nocheck
import { getNextAction, NextActionType } from '../../rules/rules';
import { ActionCardType, ActionCard, AIMove, Card, GameState } from '../types';
import {
  makeStrategicDecision,
  canPlayCard,
  evaluateCard,
  selectOptimalSuit,
  findBestPlayableCard,
  isAce,
  isAceOfSpades,
  isSkipCard,
  isPenaltyCard,
  isNormalCard,
  isCuttingCard,
  AI_CONFIG,
} from './ai-strategy-brain';

// ===== CENTRALIZED DRAW/PLAY SYSTEM =====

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

/**
 * Centralized card drawing helper
 */
const drawCard = (context: DrawPlayContext): DrawResult => {
  const { gameState, currentHand, actions } = context;

  if (gameState.deck.length === 0) {
    return {
      success: false,
      updatedDeck: gameState.deck,
      updatedHand: currentHand,
      actions: [...actions],
    };
  }

  // Draw from the LAST card in the deck array (end of array)
  const drawnCard = gameState.deck[gameState.deck.length - 1];
  const updatedDeck = gameState.deck.slice(0, -1);
  const updatedHand = [...currentHand, drawnCard];
  const updatedActions = [
    ...actions,
    { type: 'DRAW', v: drawnCard.v, s: drawnCard.s },
  ];

  return {
    success: true,
    drawnCard,
    updatedDeck,
    updatedHand,
    actions: updatedActions,
  };
};

/**
 * Centralized card playing helper
 */
const playCard = (card: Card, context: DrawPlayContext): PlayResult => {
  const { gameState, playerId, currentHand, actions } = context;

  const { canPlay, result } = canPlayCard(card, gameState);

  if (!canPlay) {
    return {
      success: false,
      updatedGameState: gameState,
      updatedHand: currentHand,
      actions: [...actions],
    };
  }

  const updatedHand = currentHand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  const updatedActions = [...actions, { type: 'PLAY', v: card.v, s: card.s }];

  const isAceOfSpadesPlay = isAceOfSpades(card);
  let requiresSuitChoice = result.type === NextActionType.CHOOSE_SUIT;

  if (isAceOfSpadesPlay) {
    requiresSuitChoice =
      context.currentHand.length === 1 ||
      (gameState.activePenaltyCount === 0 &&
        context.currentHand.filter((c) => c.s === 'S' && !isAce(c)).length >= 2);
  }

  const updatedGameState = {
    ...gameState,
    currentCard: card,
    chosenSuit: requiresSuitChoice
      ? selectOptimalSuit(gameState, playerId)
      : gameState.chosenSuit,
    activePenaltyCount: isAceOfSpadesPlay
      ? 0
      : result.nextPlayerPenaltyCount || gameState.activePenaltyCount,
  };

  const continueTurn =
    result.type === NextActionType.SKIP_TURN &&
    updatedGameState.activePenaltyCount === 0 &&
    updatedHand.length > 0;

  return {
    success: true,
    updatedGameState,
    updatedHand,
    actions: updatedActions,
    actionResult: result,
    requiresSuitChoice,
    continueTurn,
  };
};

/**
 * Draw cards for penalty situations
 */
const drawPenaltyCards = (
  context: DrawPlayContext,
  penaltyCount: number,
): DrawResult => {
  let currentContext = {
    ...context,
    gameState: { ...context.gameState },
    currentHand: [...context.currentHand],
    actions: [...context.actions],
  };
  let totalActions = [...context.actions];
  let finalHand = [...context.currentHand];
  let finalDeck = [...context.gameState.deck];

  for (let i = 0; i < penaltyCount && finalDeck.length > 0; i++) {
    const drawResult = drawCard({
      ...currentContext,
      gameState: { ...currentContext.gameState, deck: finalDeck },
      currentHand: finalHand,
      actions: [],
    });

    if (!drawResult.success) break;

    totalActions.push(...drawResult.actions);
    finalHand = [...drawResult.updatedHand];
    finalDeck = [...drawResult.updatedDeck];
  }

  return {
    success: totalActions.length > context.actions.length,
    updatedDeck: finalDeck,
    updatedHand: finalHand,
    actions: totalActions,
  };
};

/**
 * Try to draw and immediately play a card
 */
const drawAndTryPlay = (
  context: DrawPlayContext,
): {
  success: boolean;
  updatedContext: DrawPlayContext;
  continueTurn: boolean;
} => {
  const drawResult = drawCard(context);

  if (!drawResult.success || !drawResult.drawnCard) {
    return {
      success: false,
      updatedContext: context,
      continueTurn: false,
    };
  }

  const updatedContext: DrawPlayContext = {
    ...context,
    gameState: { ...context.gameState, deck: drawResult.updatedDeck },
    currentHand: drawResult.updatedHand,
    actions: drawResult.actions,
  };

  const playResult = playCard(drawResult.drawnCard, updatedContext);

  if (playResult.success) {
    return {
      success: true,
      updatedContext: {
        ...updatedContext,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      },
      continueTurn: playResult.continueTurn || false,
    };
  }

  return {
    success: true,
    updatedContext,
    continueTurn: false,
  };
};

/**
 * Enhanced drawing logic using centralized helpers
 */
const executeDrawAndPlaySequence = (
  gameState: GameState,
  playerId: string,
  maxDraws: number = 20,
): ActionCard[] => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: [],
  };

  let continueTurn = true;
  let drawCount = 0;

  while (
    continueTurn &&
    drawCount < maxDraws &&
    context.gameState.deck.length > 0
  ) {
    continueTurn = false;

    const playableCard = findBestPlayableCard(
      context.currentHand,
      context.gameState,
      playerId,
    );

    if (playableCard) {
      const playResult = playCard(playableCard, context);

      if (playResult.success) {
        context = {
          ...context,
          gameState: playResult.updatedGameState,
          currentHand: playResult.updatedHand,
          actions: playResult.actions,
        };

        continueTurn = playResult.continueTurn || false;
      }
    } else {
      const drawPlayResult = drawAndTryPlay(context);
      drawCount++;

      if (drawPlayResult.success) {
        context = drawPlayResult.updatedContext;
        continueTurn = drawPlayResult.continueTurn;
      } else {
        break;
      }
    }
  }

  return context.actions;
};

// ===== STRATEGY EXECUTION =====

/**
 * Execute penalty handling strategy
 */
const executePenaltyStrategy = (
  gameState: GameState,
  playerId: string,
  decision: any,
): AIMove => {
  const hand = gameState.players[playerId].hand;

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  // If we have a card to play
  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);
    
    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };

      let newSuit: string | undefined;
      if (playResult.requiresSuitChoice) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }

      // Check for combo opportunities after penalty card
      const sameSuitCutting = context.currentHand.find(
        (c) => c.s === decision.cardToPlay.s && isCuttingCard(c),
      );
      
      if (sameSuitCutting) {
        const cuttingResult = playCard(sameSuitCutting, context);
        if (cuttingResult.success) {
          context = {
            ...context,
            gameState: cuttingResult.updatedGameState,
            currentHand: cuttingResult.updatedHand,
            actions: cuttingResult.actions,
          };

          // Try skip card follow-up
          const sameSuitSkip = context.currentHand.find(
            (c) => c.s === sameSuitCutting.s && isSkipCard(c),
          );
          
          if (sameSuitSkip) {
            const skipResult = playCard(sameSuitSkip, context);
            if (skipResult.success) {
              context.actions = skipResult.actions;
            }
          }
        }
      }

      // Handle reduced penalty draws
      if (
        playResult.actionResult?.type === NextActionType.REDUCE_PENALTY &&
        playResult.actionResult.drawCards > 0
      ) {
        const drawResult = drawPenaltyCards(
          context,
          playResult.actionResult.drawCards,
        );
        context.actions = drawResult.actions;
      }

      return {
        cards: context.actions,
        newSuit,
        reasoning: decision.reasoning,
        confidence: 0.85,
        expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
      };
    }
  }

  // Must draw penalty cards
  const drawResult = drawPenaltyCards(context, gameState.activePenaltyCount);

  return {
    cards: drawResult.actions,
    reasoning: decision.reasoning,
    confidence: 0.5,
    expectedOutcome: NextActionType.END_TURN,
  };
};

/**
 * Execute skip chain strategy
 */
const executeSkipChainStrategy = (
  gameState: GameState,
  playerId: string,
  decision: any,
): AIMove => {
  const hand = gameState.players[playerId].hand;

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  // Play the first skip card
  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);
    
    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };

      // Try to chain more skip cards
      let continueTurn = playResult.continueTurn || false;
      
      while (continueTurn && context.currentHand.length > 0) {
        const nextSkip = context.currentHand.find((card) => {
          if (!isSkipCard(card)) return false;
          const { canPlay } = canPlayCard(card, context.gameState);
          return canPlay;
        });

        if (nextSkip) {
          const skipResult = playCard(nextSkip, context);
          if (
            skipResult.success &&
            skipResult.actionResult?.type === NextActionType.SKIP_TURN
          ) {
            context = {
              ...context,
              gameState: skipResult.updatedGameState,
              currentHand: skipResult.updatedHand,
              actions: skipResult.actions,
            };
            continueTurn = skipResult.continueTurn || false;
          } else {
            continueTurn = false;
          }
        } else {
          continueTurn = false;
        }
      }

      // Try follow-up card
      const followUpCard = findBestPlayableCard(
        context.currentHand,
        context.gameState,
        playerId,
      );

      if (followUpCard) {
        const followUpResult = playCard(followUpCard, context);
        if (followUpResult.success) {
          context.actions = followUpResult.actions;
        }
      } else if (context.currentHand.length > 0) {
        const drawResult = drawCard(context);
        if (drawResult.success) {
          context.actions = drawResult.actions;
        }
      }

      return {
        cards: context.actions,
        reasoning: decision.reasoning,
        confidence: 0.85,
        expectedOutcome: NextActionType.SKIP_TURN,
      };
    }
  }

  // Fallback to regular play
  return executeRegularStrategy(gameState, playerId, decision);
};

/**
 * Execute ace strategy
 */
const executeAceStrategy = (
  gameState: GameState,
  playerId: string,
  decision: any,
): AIMove => {
  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...gameState.players[playerId].hand],
    actions: [],
  };

  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);
    
    if (playResult.success) {
      let newSuit: string | undefined;
      if (playResult.requiresSuitChoice) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }

      return {
        cards: playResult.actions,
        newSuit,
        reasoning: decision.reasoning,
        confidence: 0.9,
        expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
      };
    }
  }

  // Fallback
  return executeRegularStrategy(gameState, playerId, decision);
};

/**
 * Execute regular play strategy
 */
const executeRegularStrategy = (
  gameState: GameState,
  playerId: string,
  decision: any,
): AIMove => {
  const hand = gameState.players[playerId].hand;

  let context: DrawPlayContext = {
    gameState,
    playerId,
    currentHand: [...hand],
    actions: [],
  };

  // If we have a specific card to play
  if (decision.cardToPlay) {
    const playResult = playCard(decision.cardToPlay, context);
    
    if (playResult.success) {
      context = {
        ...context,
        gameState: playResult.updatedGameState,
        currentHand: playResult.updatedHand,
        actions: playResult.actions,
      };

      let newSuit: string | undefined;
      if (playResult.requiresSuitChoice) {
        newSuit = selectOptimalSuit(gameState, playerId);
      }

      // Handle skip card chains
      if (playResult.actionResult?.type === NextActionType.SKIP_TURN) {
        let continueTurn = playResult.continueTurn || false;
        
        while (continueTurn && context.currentHand.length > 0) {
          const nextSkip = context.currentHand.find((card) => {
            if (!isSkipCard(card)) return false;
            const { canPlay } = canPlayCard(card, context.gameState);
            return canPlay;
          });

          if (nextSkip) {
            const skipResult = playCard(nextSkip, context);
            if (skipResult.success) {
              context = {
                ...context,
                gameState: skipResult.updatedGameState,
                currentHand: skipResult.updatedHand,
                actions: skipResult.actions,
              };
              continueTurn = skipResult.continueTurn || false;
            } else {
              continueTurn = false;
            }
          } else {
            continueTurn = false;
          }
        }

        // Try follow-up
        const followUpCard = findBestPlayableCard(
          context.currentHand,
          context.gameState,
          playerId,
        );

        if (followUpCard) {
          const followUpResult = playCard(followUpCard, context);
          if (followUpResult.success) {
            context.actions = followUpResult.actions;
            if (followUpResult.requiresSuitChoice) {
              newSuit = selectOptimalSuit(context.gameState, playerId);
            }
          }
        } else if (context.currentHand.length > 0) {
          const drawResult = drawCard(context);
          if (drawResult.success) {
            context.actions = drawResult.actions;
          }
        }
      }

      return {
        cards: context.actions,
        newSuit,
        reasoning: decision.reasoning,
        confidence: 0.75,
        expectedOutcome: playResult.actionResult?.type || NextActionType.END_TURN,
      };
    }
  }

  // No playable card - draw until we can play
  const drawActions = executeDrawAndPlaySequence(gameState, playerId);

  let newSuit: string | undefined;
  const lastPlayAction = drawActions
    .filter((action) => action.type === 'PLAY')
    .pop();

  if (
    lastPlayAction &&
    lastPlayAction.v === 15 &&
    gameState.activePenaltyCount === 0
  ) {
    newSuit = selectOptimalSuit(gameState, playerId);
  }

  let expectedOutcome = NextActionType.END_TURN;
  if (newSuit) {
    expectedOutcome = NextActionType.CHOOSE_SUIT;
  } else if (
    drawActions.some(
      (action) =>
        action.type === 'PLAY' && isPenaltyCard({ v: action.v, s: action.s }),
    )
  ) {
    expectedOutcome = NextActionType.TRANSFER_PENALTY;
  }

  return {
    cards:
      drawActions.length > 0
        ? drawActions
        : [{ type: 'DRAW', v: 2, s: 'H', count: 1 }],
    newSuit,
    reasoning: 'No playable cards - drawing and playing matching cards',
    confidence: 0.5,
    expectedOutcome,
  };
};

// ===== MAIN AI DECISION ORCHESTRATOR =====

const makeAIDecision = (gameState: GameState, playerId: string): AIMove => {
  // Get strategic decision from the brain
  const decision = makeStrategicDecision(gameState, playerId);

  // Apply occasional errors for realism
  const shouldMakeError = Math.random() < AI_CONFIG.errorRate;
  if (shouldMakeError && decision.strategy === 'REGULAR') {
    const hand = gameState.players[playerId].hand;
    const playableCards = hand.filter((card) => {
      const { canPlay } = canPlayCard(card, gameState);
      return canPlay;
    });
    
    if (playableCards.length > 1) {
      const scoredCards = playableCards.map((card) => ({
        card,
        score: evaluateCard(card, gameState, playerId),
      }));
      scoredCards.sort((a, b) => b.score - a.score);
      decision.cardToPlay = scoredCards[1].card; // Use second-best card
    }
  }

  // Execute strategy based on decision
  switch (decision.strategy) {
    case 'PENALTY':
      return executePenaltyStrategy(gameState, playerId, decision);
    
    case 'EMERGENCY':
      // Emergency uses skip chain if available, otherwise ace, otherwise regular
      const skipMove = executeSkipChainStrategy(gameState, playerId, decision);
      if (skipMove.cards.length > 0) return skipMove;
      
      const aceMove = executeAceStrategy(gameState, playerId, decision);
      if (aceMove.cards.length > 0) return aceMove;
      
      return executeRegularStrategy(gameState, playerId, decision);
    
    case 'SKIP_CHAIN':
      return executeSkipChainStrategy(gameState, playerId, decision);
    
    case 'ACE':
      return executeAceStrategy(gameState, playerId, decision);
    
    case 'REGULAR':
    default:
      return executeRegularStrategy(gameState, playerId, decision);
  }
};

// ===== MOVE DATA CREATION =====

const createMoveData = (
  gameState: GameState,
  aiMove: AIMove,
  playerId: string,
): MoveData => {
  const opponentId =
    Object.keys(gameState.players).find((id) => id !== playerId) || 'opponent';

  const currentHand = gameState.players[playerId].hand;
  const drawActions = aiMove.cards.filter((card) => card.type === 'DRAW');
  const playActions = aiMove.cards.filter((card) => card.type === 'PLAY');
  const finalHandSize =
    currentHand.length + drawActions.length - playActions.length;
  const isGameEnding = finalHandSize <= 0;

  let newPenaltyCount = gameState.activePenaltyCount;
  let effectiveNewSuit = aiMove.newSuit;
  let simulatedCurrentCard = gameState.currentCard;
  let simulatedChosenSuit = gameState.chosenSuit;

  if (isGameEnding) {
    newPenaltyCount = 0;
    effectiveNewSuit = undefined;
  } else if (
    playActions.length === 0 &&
    drawActions.length > 0 &&
    gameState.activePenaltyCount > 0
  ) {
    // AI is serving the penalty by drawing cards only
    newPenaltyCount = 0;
  } else if (playActions.length > 0) {
    // Simulate playing each card in sequence
    for (const playAction of playActions) {
      const playedCard = { v: playAction.v, s: playAction.s };

      const actionResult = getNextAction({
        prevCard: simulatedCurrentCard,
        playedCard,
        selectedSuit: simulatedChosenSuit,
        isPenaltyActive: newPenaltyCount > 0,
        currentPenaltyCount: newPenaltyCount,
        nextPlayerPenaltyCount: 0,
      });

      simulatedCurrentCard = playedCard;

      if (actionResult.nextPlayerPenaltyCount !== undefined) {
        newPenaltyCount = actionResult.nextPlayerPenaltyCount;
      }

      // Handle suit selection for Aces
      if (playedCard.v === 15) {
        if (isAceOfSpades(playedCard)) {
          if (gameState.activePenaltyCount > 0) {
            effectiveNewSuit = undefined;
            newPenaltyCount = 0;
          } else {
            simulatedChosenSuit = selectOptimalSuit(gameState, playerId);
            effectiveNewSuit = simulatedChosenSuit;
          }
        } else {
          if (newPenaltyCount === 0) {
            simulatedChosenSuit = selectOptimalSuit(gameState, playerId);
            effectiveNewSuit = simulatedChosenSuit;
          }
        }
      }
    }
  }

  return {
    gameId: gameState.gameId,
    from: playerId,
    to: opponentId,
    cards: aiMove.cards,
    newSuit: effectiveNewSuit,
    activePenaltyCount: newPenaltyCount,
  };
};

// ===== PUBLIC API =====

export const handleAIMove = async (gameState: GameState): Promise<MoveData> => {
  const aiPlayerId = gameState.currentTurn;
  const aiMove = makeAIDecision(gameState, aiPlayerId);
  return createMoveData(gameState, aiMove, aiPlayerId);
};

// Export assessment function for external use
export { assessGameState as getAdvancedGameAssessment } from './ai-strategy-brain';
export { assessGameState as getGameAssessment } from './ai-strategy-brain';

// Additional types
interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: ActionCard[];
  newSuit?: string;
  activePenaltyCount: number;
}