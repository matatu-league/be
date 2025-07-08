import { WebSocketMessageType } from '../../../types/messageTypes';
import {
  ActionCardType,
  CardType,
  GameState,
  Suit,
  WsMoveDataProps,
} from '../../types';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../../state';
import { startTimeout } from '../../wsUtil';
import { getNextAction } from '../../../../rules/rules';

// Import separated modules
import { drawCards, validateDeckState } from './reshuffle';
import { validateMove, validatePenaltyResolution } from './validation';
import { checkGameEndConditions } from './gameEndValidations';

const PENALTY_CARDS = [2, 3, 50];

/**
 * Helper function to get penalty value from card
 */
const getPenaltyValue = (cardValue: number): number => {
  if (cardValue === 50) return 5;
  if (cardValue === 2) return 2;
  if (cardValue === 3) return 3;
  return 0;
};

/**
 * Helper function to check if a card is a penalty card
 */
const isPenaltyCard = (cardValue: number): boolean => {
  return PENALTY_CARDS.includes(cardValue);
};

/**
 * Helper function to convert ActionCard to CardType
 */
const toCardType = (action: ActionCardType): CardType => ({ v: action.v, s: action.s });

/**
 * Helper function to process penalty cards using getNextAction
 */
const processPenaltyCard = (
  gameState: GameState, 
  action: CardType,
  prevCard: CardType | null,
  currentPenaltyCount?: number
): void => {
  // Use getNextAction to determine the penalty logic
  const nextAction = getNextAction({
    prevCard: prevCard,
    playedCard: action,
    isPenaltyActive: (currentPenaltyCount || gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: currentPenaltyCount || gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });

  // Update penalty count based on the action result
  if (nextAction.valid) {
    gameState.activePenaltyCount = nextAction.nextPlayerPenaltyCount || 0;
    console.log(`Penalty processing: ${nextAction.message}`);
  }
};

/**
 * Helper function to play a card
 */
const playCard = (
  gameState: GameState,
  playerId: string,
  card: CardType,
  newSuit?: string,
  prevCard?: CardType | null,
  currentPenaltyCount?: number
): { isCuttingCard: boolean; remainingCards: number } => {
  // Set new suit to game state if provided (e.g. after a joker or ace)
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Process penalty cards using the rules engine
  processPenaltyCard(gameState, card, prevCard, currentPenaltyCount);

  // Determine if this is a cutting card
  const isCuttingCard = card.v === 7 && card.s === gameState.cuttingCard.s;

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
    isPenaltyActive: (currentPenaltyCount || gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount: currentPenaltyCount || gameState.activePenaltyCount || 0,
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
 * Helper function to send move notifications to all players
 */
const notifyPlayersOfMove = (
  gameState: GameState,
  actionCards: ActionCardType[],
  to: string,
  newSuit?: Suit,
  activePenaltyCount?: number,
): void => {
  // Set currentCard and chosenSuit only once using the last played card
  const lastCard = actionCards[actionCards.length - 1];
  if (lastCard?.type === 'PLAY') {
    gameState.currentCard = lastCard as CardType;
    gameState.chosenSuit = newSuit ?? null;
  }

  // Set the actions once
  gameState.actions = actionCards;

  // Remove non-serializable or unnecessary fields
  const { waitTimeout, moveTimeout, ...cleanGameState } = gameState;
  const moveData = { gameState: cleanGameState };

  // Notify all players
  const player = clients.get(to);
  player?.ws.send(
    JSON.stringify({
      type: WebSocketMessageType.MOVE,
      data: moveData,
    }),
  );
};

/**
 * Main implementation with enhanced validation using separated modules
 */
export const handleMove = async ({
  ws,
  data,
}: WsMoveDataProps): Promise<void> => {
  const { gameId, from, to, cards, newSuit, activePenaltyCount } = data;
  console.log(`=====data====`, data);

  const gameState = gameStates.get(gameId);

  // Basic game state validations
  if (!gameState) {
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
    return;
  }

  if (!gameState.players[from]) {
    ws.send(
      JSON.stringify({ type: 'ERROR', message: 'Player not found in game' }),
    );
    return;
  }

  // **ENHANCED VALIDATION SECTION using separated validation module**
  const validationResult = validateMove(gameState, from, cards, newSuit, activePenaltyCount);
  
  if (!validationResult.isValid) {
    ws.send(
      JSON.stringify({ 
        type: 'ERROR', 
        message: validationResult.error || 'Invalid move' 
      })
    );
    return;
  }

  // Set the new suit to game state if provided
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Additional validation for penalty scenarios using separated validation
  if (activePenaltyCount && activePenaltyCount > 0) {
    const penaltyValidation = validatePenaltyResolution(gameState, cards, activePenaltyCount);
    
    if (!penaltyValidation.isValid) {
      ws.send(
        JSON.stringify({ 
          type: 'ERROR', 
          message: penaltyValidation.error || 'Invalid penalty resolution' 
        })
      );
      return;
    }
  }

  // Validate deck state using separated reshuffle module
  const totalDrawCards = cards.filter(card => card.type === 'DRAW').length;
  const deckValidation = validateDeckState(gameState, totalDrawCards);
  
  if (!deckValidation.isValid) {
    ws.send(
      JSON.stringify({ 
        type: 'ERROR', 
        message: deckValidation.error || 'Deck validation failed' 
      })
    );
    return;
  }

  gameState.waitTimeout = null;

  // Separate draw and play actions
  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // STEP 2: Process draw actions using separated module
  if (drawActions.length > 0) {
    const drawResult = drawCards(gameState, from, drawActions.length);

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
  if (activePenaltyCount !== undefined) {
    gameState.activePenaltyCount = activePenaltyCount;
  }

  // STEP 3: Process play actions
  let cuttingCardPlayed = false;
  const lastPlayedCard = gameState.playedCards.length > 0 
    ? gameState.playedCards[gameState.playedCards.length - 1] 
    : null;

  for (let i = 0; i < playActions.length; i++) {
    const action = playActions[i];
    const actionCard: CardType = { v: action.v, s: action.s };
    
    // For the first card, use the last played card from the game state
    // For subsequent cards, use the previous card in the sequence
    const prevCard = i === 0 ? lastPlayedCard : { v: playActions[i - 1].v, s: playActions[i - 1].s };
    
    // Only pass newSuit for the first card, as subsequent cards shouldn't affect suit selection
    const suitToPass = i === 0 ? newSuit : undefined;
    
    const result = playCard(
      gameState, 
      from, 
      actionCard, 
      suitToPass, 
      prevCard,
      gameState.activePenaltyCount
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
    return;
  }

  // STEP 5: Continue game - set next turn and timeout
  gameState.currentTurn = to;
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  gameState.turnExpiresAt = turnExpiresAt;

  startTimeout(gameId);
  gameStates.set(gameId, gameState);

  // STEP 6: Notify all players about the move
  notifyPlayersOfMove(
    gameState,
    cards,
    to,
    gameState.chosenSuit,
    gameState.activePenaltyCount,
  );

  // STEP 7: Reset penalty count after processing move (if it was resolved)
  // Only reset if penalties were actually resolved by drawing or playing appropriate cards
  const hasDrawAction = cards.some(card => card.type === 'DRAW');
  if (hasDrawAction && gameState.activePenaltyCount > 0) {
    gameState.activePenaltyCount = 0;
  }
};