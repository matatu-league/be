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

  console.log('==========PLAYED CARD=========', card, gameState.players[playerId].hand);
  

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
}: WsMoveDataProps): Promise<void> => {
  const { gameId, from, to, cards, newSuit, activePenaltyCount } = data;

  const gameState = gameStates.get(gameId);

  // Basic game state validations
  if (!gameState) {
    
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
    return;
  }

  console.log('====================================');
  console.log('RECEIVED MOVE:', { from, to, cards, newSuit, activePenaltyCount });
  console.log('====================================');

  const isAiBot = gameState.currentTurn.match('ai_bot');

  if (!gameState.players[from]) {
    ws.send(
      JSON.stringify({ type: 'ERROR', message: 'Player not found in game' }),
    );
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
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: validationResult.error || 'Invalid move',
      }),
    );
    return;
  }

  // Set the new suit to game state if provided
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Additional validation for penalty scenarios using separated validation
  if (activePenaltyCount && activePenaltyCount > 0) {
    gameState.activePenaltyCount = activePenaltyCount;
  }

  gameState.waitTimeout = null;

  // Separate draw and play actions
  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // STEP 2: Process draw actions using separated module
  if (drawActions.length > 0) {
    const drawResult = drawCards(gameState, from, drawActions);

    if (!drawResult.success) {
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Not enough cards in deck to draw',
        }),
      );
      return;
    }
  }

  // Update penalty count from payload if provided
  // if (activePenaltyCount) {
  //   gameState.activePenaltyCount = activePenaltyCount;
  // }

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
  gameStates.set(gameId, gameState);

  gameState.actions = cards;

  const lastCard = cards[cards.length - 1];
  if (lastCard?.type === 'PLAY') {
    gameState.currentCard = lastCard as CardType;
    gameState.chosenSuit = newSuit ?? null;
  }

  // if (gameState.activePenaltyCount) {
  //   gameState.activePenaltyCount = 0;
  // }

  const { waitTimeout, moveTimeout, ...cleanGameState } = gameState;

  console.log('====NEW====', cleanGameState);

  Object.keys(gameState.players).forEach((playerId) => {
    // if (playerId !== to) {
    if (!gameState.currentTurn.match('ai_bot')) {
      // console.log("=HUMAN=",data, {
      //   hands: Object.fromEntries(
      //     Object.entries(cleanGameState.players).map(([id, player]) => [
      //       player.username || id,
      //       player.hand.map(c => `${c.v}${c.s}`) // format like "10S", "9C"
      //     ])
      //   ),
      //   playedCards: cleanGameState.playedCards.map(c => `${c.v}${c.s}`),
      //   deck: cleanGameState.deck.slice(0, 10).map(c => `${c.v}${c.s}`),
      // });
      


      const client = clients.get(playerId);
      if (client?.ws?.readyState === 1) {
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.MOVE,
            data: { gameState: { ...cleanGameState, activePenaltyCount } },
          }),
        );
      } else {
        log('=============FAILED TO SEND=======', client?.ws?.readyState);
      }
    }
  });

  //
  // if (gameState.currentTurn.match('ai_bot')) {
  //   await manageAIMove({ ws, data });
  // }

  if (gameState.currentTurn.match('ai_bot') && !gameEnded) {
    // console.log('====BEFORE==AI=====', gameState);
    // await new Promise(resolve => setTimeout(resolve, 10));
    if (activePenaltyCount) {
      console.log('=================REACHED===================');
      console.log(activePenaltyCount);
      console.log('====================================');
      gameState.activePenaltyCount = activePenaltyCount;
    }

    
      await manageAIMove({ ws, data });
    

    // await
  }

  if (gameState.activePenaltyCount) {
    gameState.activePenaltyCount = 0;
  }

  // gameState.activePenaltyCount = 0;

  // STEP 7: Reset penalty count after processing move (if it was resolved)

  if (!isAiBot) {
    gameState.activePenaltyCount = 0;
  }
  if (gameState.status === 'RESHUFFLING') {
    gameState.status = 'PLAYING';
  }
};
