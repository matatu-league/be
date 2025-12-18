// @ts-nocheck
import { WebSocketMessageType } from '../../../types/messageTypes';
import { CardType, GameState, WsMoveDataProps } from '../../types';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../../state';
import { startTimeout } from '../../wsUtil';
import { getNextAction } from '../../../rules/rules';

// Import separated modules
import { drawCards } from './reshuffle';
import { validateMove } from './validation';
import { checkGameEndConditions } from './gameEndValidations';
import { manageAIMove } from '../../aiPlayer';
import { log } from 'console';
import { encryptJSON } from '../../../utils';
import { updateGameSession } from '../../../models/GameSession';

/**
 * Helper function to play a card
 */
const playCard = (
  gameState: GameState,
  playerId: string,
  card: CardType,
  newSuit?: string,
  prevCard?: CardType | null,
  currentPenaltyCount?: number,
): { isCuttingCard: boolean; remainingCards: number } => {
  // Set new suit to game state if provided (e.g. after a joker or ace)
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Determine if this is a cutting card
  const isCuttingCard =
    (card.v === 7 && card.s === gameState.cuttingCard.s) ||
    (card.v === 7 && card.s === 'S' && gameState.cuttingCard.s === 'B') ||
    (card.v === 7 && card.s === 'C' && gameState.cuttingCard.s === 'B') ||
    (card.v === 7 && card.s === 'D' && gameState.cuttingCard.s === 'R') ||
    (card.v === 7 && card.s === 'H' && gameState.cuttingCard.s === 'R');

  // Remove the played card from the player's hand
  gameState.players[playerId].hand = gameState.players[playerId].hand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  // Add the played card to playedCards and update currentCard
  gameState.playedCards.push(card);
  gameState.currentCard = card;

  // Check if we need to clear the chosen suit based on the card effect
  const nextAction = getNextAction({
    prevCard: prevCard,
    playedCard: card,
    isPenaltyActive:
      (currentPenaltyCount || gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount:
      currentPenaltyCount || gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });

  // Clear chosen suit if the card effect doesn't allow suit choice
  if (!nextAction.allowSuitChoice && !newSuit) {
    gameState.chosenSuit = null;
  }

  return {
    isCuttingCard,
    remainingCards: gameState.players[playerId].hand.length,
  };
};

/**
 * Main implementation with enhanced validation using separated modules
 */
export const handleMove = async ({
  ws,
  data,
}: {
  ws?: WebSocket; // Made optional for AI moves
  data: WsMoveDataProps;
}): Promise<void> => {
  const { gameId, cards, newSuit, activePenaltyCount } = data;

  const gameState = gameStates.get(gameId);

  const from = gameState?.currentTurn;
  const to = Object.values(gameState.players).find((p) => p._id !== from)._id;

  // Basic game state validations
  if (!gameState) {
    if (ws) {
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
    }
    return;
  }

  const isAiBot = gameState?.currentTurn?.match('ai_bot');

  if (!gameState.players[from]) {
    if (ws) {
      ws.send(
        JSON.stringify({ type: 'ERROR', message: 'Player not found in game' }),
      );
    }
    return;
  }

  // **ENHANCED VALIDATION SECTION using separated validation module**
  const validationResult = validateMove(
    gameState,
    from,
    cards,
    newSuit,
    activePenaltyCount,
  );

  if (!validationResult.isValid) {
    console.error(validationResult.error || 'Invalid move');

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

  // Set the new suit to game state if provided
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Additional validation for penalty scenarios using separated validation
  if (activePenaltyCount && activePenaltyCount > 0) {
    gameState.activePenaltyCount = activePenaltyCount;
  } else {
    gameState.activePenaltyCount = 0;
  }

  gameState.waitTimeout = null;

  // Separate draw and play actions
  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // STEP 2: Process draw actions using separated module
  if (drawActions.length > 0) {
    const drawResult = drawCards(gameState, from, drawActions);

    if (!drawResult.success) {
      if (ws) {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Cheating Detected !!',
          }),
        );
      }
      return;
    }
  }

  // STEP 3: Process play actions
  let cuttingCardPlayed = false;
  const lastPlayedCard =
    gameState.playedCards.length > 0
      ? gameState.playedCards[gameState.playedCards.length - 1]
      : null;

  for (let i = 0; i < playActions.length; i++) {
    const action = playActions[i];
    const actionCard: CardType = { v: action.v, s: action.s };

    // For the first card, use the last played card from the game state
    // For subsequent cards, use the previous card in the sequence
    const prevCard =
      i === 0
        ? lastPlayedCard
        : { v: playActions[i - 1].v, s: playActions[i - 1].s };

    // Only pass newSuit for the first card, as subsequent cards shouldn't affect suit selection
    const suitToPass = i === 0 ? newSuit : undefined;

    const result = playCard(
      gameState,
      from,
      actionCard,
      suitToPass,
      prevCard,
      gameState.activePenaltyCount,
    );

    if (result.isCuttingCard) {
      cuttingCardPlayed = true;
    }
  }

  // STEP 4: Check for game end conditions using separated module
  const moveData = { from, to, cards, newSuit };

  const gameEnded = checkGameEndConditions(
    gameState,
    gameId,
    from,
    cuttingCardPlayed,
    moveData,
  );

  if (gameEnded) {
    gameState.chosenSuit = '';
    gameState.activePenaltyCount = 0;
  }

  // STEP 5: Continue game - set next turn and timeout
  gameState.currentTurn = to;
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  gameState.turnExpiresAt = turnExpiresAt;

  startTimeout(gameId);
  gameStates.set(gameState);

  gameState.actions = cards;
  gameState.lastActionAt = Date.now();

  const lastCard = cards[cards.length - 1];
  if (lastCard?.type === 'PLAY') {
    gameState.currentCard = lastCard as CardType;
    gameState.chosenSuit = newSuit ?? null;
  }

  const { waitTimeout, ...cleanGameState } = gameState;

  console.log(cleanGameState.actions, gameState.status, cleanGameState.deck);

  // Broadcast to all connected players (both human and AI)
  for (const player of Object.values(gameState.players)) {
    const client = clients.get(player._id);
    if (client?.ws?.readyState === 1 && !player._id.match('ai_bot')) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.MOVE,
          data: {
            gameState: encryptJSON({ ...cleanGameState, activePenaltyCount }),
          },
        }),
      );
    }
  }

  updateGameSession(gameId, gameState).catch((err) => {
    console.error('Failed to persist game state:', err);
  });

  if (gameState.status === 'RESHUFFLING') {
    gameState.status = 'PLAYING';
  }

  // Trigger AI move if next player is AI
  if (to.match('ai_bot') && !gameEnded) {
    setTimeout(async () => {
      await manageAIMove({ data: { gameId } });
    }, 100);
  }
};
