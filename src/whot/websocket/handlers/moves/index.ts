// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { CardType, GameState, WsMoveDataProps } from '../../types';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../../state';
import { startTimeout } from '../../wsUtil';
import { getNextAction, NextActionType } from '../../../rules/rules';

// Import separated modules
import { drawCards } from './reshuffle';
import { validateMove } from './validation';
import { checkGameEndConditions } from './gameEndValidations';
import { manageAIMove } from '../../aiPlayer';
import { encryptJSON } from '../../../utils';

/**
 * Executes the card play logic on the game state
 */
const playCard = (
  gameState: GameState,
  playerId: string,
  card: CardType,
  newSuit?: string,
  prevCard?: CardType | null,
  currentPenaltyCount?: number,
): { isWin: boolean; nextAction: any } => {
  
  if (newSuit) gameState.chosenSuit = newSuit;

  // Remove card from hand
  gameState.players[playerId].hand = gameState.players[playerId].hand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  // Add to pile
  gameState.playedCards.push(card);
  gameState.currentCard = card;

  // Calculate Next Action based on Whot Rules
  const nextAction = getNextAction({
    prevCard: prevCard || null,
    playedCard: card,
    isPenaltyActive: (currentPenaltyCount || gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: currentPenaltyCount || gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });

  // Handle Suit Selection
  if (nextAction.type !== NextActionType.CHOOSE_SUIT && !newSuit) {
    gameState.chosenSuit = null;
  }

  // Handle Penalty Transfer/Reduction
  if (nextAction.nextPlayerPenaltyCount !== undefined) {
      gameState.activePenaltyCount = nextAction.nextPlayerPenaltyCount;
  }

  // Check Win Condition (Hand Empty)
  const isWin = gameState.players[playerId].hand.length === 0;

  return {
    isWin,
    nextAction
  };
};

/**
 * Helper to resolve DB models from active clients in the game
 * (Needed for AI moves where 'ws' is undefined)
 */
const resolveDbModel = (gameState: GameState, ws?: any) => {
    if (ws?.db) return ws.db;
    
    // Try to find any connected human player to borrow the DB context
    for (const pid of Object.keys(gameState.players)) {
        const client = clients.get(pid);
        if (client?.ws?.db) return client.ws.db;
    }
    return null;
};

export const handleMove = async ({
  ws,
  data,
}: {
  ws?: any;
  data: WsMoveDataProps;
}): Promise<void> => {
  const { gameId, cards, newSuit, activePenaltyCount } = data;
  const gameState = gameStates.get(gameId);
  
  if (!gameState) {
     if (ws) ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
     return;
  }

  // Determine Sender (From) and Receiver (To)
  const from = gameState.currentTurn;
  const to = Object.values(gameState.players).find((p) => p._id !== from)._id;

  // Resolve DB Context
  const db = resolveDbModel(gameState, ws);

  // 1. VALIDATION
  const validationResult = validateMove(
    gameState,
    from,
    cards,
    newSuit,
    activePenaltyCount,
  );

  if (!validationResult.isValid) {
    if (ws) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: validationResult.error || 'Invalid move',
        }),
      );
    }
    return;
  }

  // Update State Basics
  if (newSuit) gameState.chosenSuit = newSuit;
  // Ensure penalty count is synced
  gameState.activePenaltyCount = activePenaltyCount && activePenaltyCount > 0 ? activePenaltyCount : gameState.activePenaltyCount;
  gameState.waitTimeout = null;

  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // 2. PROCESS DRAW
  if (drawActions.length > 0) {
    const drawResult = drawCards(
      gameState,
      from,
      drawActions,
      gameState.activePenaltyCount,
    );
    
    // Reset penalty after drawing required amount
    if (gameState.activePenaltyCount > 0) {
         gameState.activePenaltyCount = 0;
    }

    if (!drawResult.success) {
      if (ws) ws.send(JSON.stringify({ type: 'ERROR', message: 'Sync Error: Deck mismatch' }));
      return;
    }
  }

  // 3. PROCESS PLAY
  let gameWon = false;
  let lastActionType = NextActionType.END_TURN;

  const lastPlayedCard = gameState.playedCards.length > 0
      ? gameState.playedCards[gameState.playedCards.length - 1]
      : null;

  for (let i = 0; i < playActions.length; i++) {
    const action = playActions[i];
    const prevCard = i === 0 ? lastPlayedCard : { v: playActions[i - 1].v, s: playActions[i - 1].s };
    const suitToPass = i === 0 ? newSuit : undefined; // Only apply suit choice to first card if bulk playing (rare in Whot)

    const result = playCard(
      gameState,
      from,
      { v: action.v, s: action.s },
      suitToPass,
      prevCard,
      gameState.activePenaltyCount,
    );

    if (result.isWin) gameWon = true;
    lastActionType = result.nextAction.type;
  }

  // 4. GAME END CHECK
  const moveData = { from, to, cards, newSuit };
  // Check generic end conditions (like empty hand)
  // For Whot, simply emptying hand is a win, handled by checkGameEndConditions usually
  const gameEnded = checkGameEndConditions(
    gameState,
    gameId,
    from,
    gameWon, // isCuttingCard replaced by isWin boolean
    moveData,
    db // Pass models for endGame logic
  );

  if (gameEnded) {
    gameState.chosenSuit = '';
    gameState.activePenaltyCount = 0;
    // Database update happens in checkGameEndConditions -> endGame
    return; 
  }

  // 5. NEXT TURN SETUP
  // Whot Logic: If action is SKIP_TURN (Hold On/Suspension), current player keeps turn.
  if (lastActionType === NextActionType.SKIP_TURN) {
      gameState.currentTurn = from; // Keep turn
  } else {
      gameState.currentTurn = to;   // Switch turn
  }

  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  startTimeout(gameId, db); // Pass DB context to timeout handler

  gameState.actions = cards;
  gameState.lastActionAt = Date.now();

  // Update current visual card
  const lastCard = cards[cards.length - 1];
  if (lastCard?.type === 'PLAY') {
    gameState.currentCard = lastCard as CardType;
    if (newSuit) gameState.chosenSuit = newSuit;
  }

  // 6. BROADCAST
  const { waitTimeout, ...cleanGameState } = gameState;
  const isReshuffling = gameState.status === 'RESHUFFLING';

  for (const player of Object.values(gameState.players)) {
    const client = clients.get(player._id);
    if (client?.ws?.readyState === 1 && !player.isAI) {
      const isSender = String(player._id) === String(from);

      if (isSender) {
        if (isReshuffling) {
          client.ws.send(
            JSON.stringify({
              type: WebSocketMessageType.MOVE,
              data: {
                gameState: encryptJSON({
                  ...cleanGameState,
                  actions: [], // Sender already animated locally
                  activePenaltyCount: 0,
                }),
              },
            }),
          );
        } else {
          client.ws.send(
            JSON.stringify({
              type: 'TIMER_UPDATE',
              data: {
                gameId,
                turnExpiresAt: gameState.turnExpiresAt,
                currentTurn: gameState.currentTurn,
                activePenaltyCount: gameState.activePenaltyCount,
              },
            }),
          );
        }
      } else {
        // Opponent
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.MOVE,
            data: {
              gameState: encryptJSON({
                ...cleanGameState,
                activePenaltyCount: gameState.activePenaltyCount,
              }),
            },
          }),
        );
      }
    }
  }

  // 7. CLEANUP & PERSIST
  if (gameState.status === 'RESHUFFLING') {
    gameState.status = 'PLAYING';
  }

  // Update In-Memory
  gameStates.set(gameId, gameState);
  
  // 8. AI MOVE TRIGGER
  // If next player is AI, trigger their move
  const nextPlayer = gameState.players[gameState.currentTurn];
  if (nextPlayer?.isAI) {
    setTimeout(async () => {
      await manageAIMove({ data: { gameId } });
    }, 500); 
  }
};