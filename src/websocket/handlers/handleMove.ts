import { WebSocketMessageType } from '../../types/messageTypes';
import {
  ActionCardType,
  CardType,
  GameState,
  Suit,
  WsMoveDataProps,
} from '../types';
import { endGame } from './endGame';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../state';
import { startTimeout } from '../wsUtil';
import { reshufflePlayedCards } from '../../utils/cardUtils';
import { getNextAction, NextActionType } from '../../../rules/rules'; // Import from rules file
import { buildValidationPairs } from './moves/validation';

const PENALTY_CARDS = [2, 3, 50];

// Helper function to get penalty value from card
const getPenaltyValue = (cardValue: number): number => {
  if (cardValue === 50) return 5;
  if (cardValue === 2) return 2;
  if (cardValue === 3) return 3;
  return 0;
};

// Helper function to check if a card is a penalty card
const isPenaltyCard = (cardValue: number): boolean => {
  return PENALTY_CARDS.includes(cardValue);
};

// Helper function to convert ActionCard to CardType
const toCardType = (action: ActionCardType): CardType => ({ v: action.v, s: action.s });

// Helper function to validate card ownership
const validateCardOwnership = (
  playerHand: CardType[],
  playCards: ActionCardType[]
): { isValid: boolean; error?: string } => {
  for (const action of playCards) {
    const hasCard = playerHand.some(card => 
      card.v === action.v && card.s === action.s
    );
    
    if (!hasCard) {
      return { isValid: false, error: 'Player does not have this card' };
    }
  }
  
  return { isValid: true };
};

// Helper function to validate suit selection
const validateSuitSelection = (
  playCards: ActionCardType[],
  newSuit?: string
): { isValid: boolean; error?: string } => {
  if (!newSuit) return { isValid: true };
  
  const hasJoker = playCards.some(action => action.v === 8);
  const hasAce = playCards.some(action => action.v === 15);
  
  if (!hasJoker && !hasAce) {
    return { isValid: false, error: 'Can only choose suit when playing a joker or ace' };
  }
  
  const validSuits = ['H', 'D', 'C', 'S'];
  if (!validSuits.includes(newSuit)) {
    return { isValid: false, error: 'Invalid suit selected' };
  }
  
  return { isValid: true };
};

// Enhanced validation function using getNextAction from rules
const validateMove = (
  gameState: GameState,
  playerId: string,
  cards: ActionCardType[],
  newSuit?: string,
  activePenaltyCount?: number
): { isValid: boolean; error?: string } => {
  const player = gameState.players[playerId];
  
  // Basic validations
  if (!player) {
    return { isValid: false, error: 'Player not found in game' };
  }
  
  if (gameState.currentTurn !== playerId) {
    return { isValid: false, error: 'Not your turn' };
  }
  
  // Filter and validate PLAY cards
  const playCards = cards.filter(card => card.type === 'PLAY');
  
  // Validate card ownership
  const ownershipResult = validateCardOwnership(player.hand, playCards);
  if (!ownershipResult.isValid) {
    return ownershipResult;
  }
  
  // Validate suit selection
  const suitResult = validateSuitSelection(playCards, newSuit);
  if (!suitResult.isValid) {
    return suitResult;
  }
  
  // Use getNextAction for validation logic
  if (playCards.length > 0) {
    const lastPlayedCard = gameState.playedCards.length > 0 
      ? gameState.playedCards[gameState.playedCards.length - 1] 
      : null;
    
    const validationPairs = buildValidationPairs(playCards, lastPlayedCard);
    
    // Single loop to validate all pairs using getNextAction
    for (let i = 0; i < validationPairs.length; i++) {
      const { previous, current, isFirstPair } = validationPairs[i];
      
      // For the first pair, use the current game state's selected suit, or the new suit if being set
      // For subsequent pairs, don't use any selected suit (clean validation)
      const selectedSuit = isFirstPair ? (newSuit || gameState.chosenSuit) : null;
      const currentPenaltyCount = isFirstPair ? (activePenaltyCount || gameState.activePenaltyCount || 0) : 0;
      
      const nextAction = getNextAction({
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: currentPenaltyCount > 0,
        selectedSuit: selectedSuit,
        currentPenaltyCount: currentPenaltyCount,
        nextPlayerPenaltyCount: 0, // This will be calculated by getNextAction
      });

      console.log('Validation params:', {
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: currentPenaltyCount > 0,
        selectedSuit: selectedSuit,
        currentPenaltyCount: currentPenaltyCount,
      }, nextAction);
      
      if (!nextAction.valid) {
        console.log(`Validation failed for card at position ${i + 1}:`, nextAction.message);
        
        return { 
          isValid: false, 
          error: `Invalid card sequence at position ${i + 1}: ${nextAction.message}` 
        };
      }
    }
  }
  
  return { isValid: true };
};

// Helper function to check if deck needs reshuffling and do it
const handleDeckReshuffle = (gameState: GameState) => {
  // Keep the top card (last played card) in played cards
  const topCard = gameState.playedCards[gameState.playedCards.length - 1];

  // Get all played cards except the top one for reshuffling
  const cardsToReshuffle = gameState.playedCards.slice(0, -1);

  // Store the current deck cards (will go on top)
  const remainingDeckCards = [...gameState.deck];

  // Reshuffle the played cards (excluding top card)
  const reshuffleResult = reshufflePlayedCards([], cardsToReshuffle);

  const reshuffledCount = cardsToReshuffle.length;

  // Build new deck: reshuffled cards at bottom, remaining deck cards on top
  gameState.deck = [...remainingDeckCards, ...reshuffleResult.newDeck];

  // Keep only the top card in played cards
  gameState.playedCards = [topCard];

  console.log(
    `Reshuffled ${reshuffledCount} played cards back into deck (kept top card). New deck size: ${gameState.deck.length}`,
  );
};

// Helper function to draw cards from deck
const drawCards = (
  gameState: GameState,
  playerId: string,
  cardCount: number,
): { success: boolean; drawnCards: CardType[] } => {
  if (gameState.deck.length < cardCount) {
    return { success: false, drawnCards: [] };
  }

  // Draw cards from the top of the deck (end of array)
  const drawnCards = gameState.deck.splice(-cardCount, cardCount);

  // Add the drawn cards to the player's hand
  gameState.players[playerId].hand.push(...drawnCards);

  console.log(
    `Player ${playerId} drew ${cardCount} cards. Deck size now: ${gameState.deck.length}`,
  );

  return { success: true, drawnCards };
};

// Helper function to process penalty cards using getNextAction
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
    selectedSuit: gameState.chosenSuit, // Use suit from game state
    currentPenaltyCount: currentPenaltyCount || gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
  });

  // Update penalty count based on the action result
  if (nextAction.valid) {
    gameState.activePenaltyCount = nextAction.nextPlayerPenaltyCount || 0;
    console.log(`Penalty processing: ${nextAction.message}`);
  }
};

// Helper function to play a card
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

// Helper function to handle game end conditions
const checkGameEndConditions = (
  gameState: GameState,
  gameId: string,
  playerId: string,
  cuttingCardPlayed: boolean,
  moveData: any,
): boolean => {
  // Check if player has only 1 card left (will be 0 after this move)
  if (gameState.players[playerId].hand.length === 1) {
    const opponent = Object.keys(gameState.players).find(
      (id) => id !== playerId,
    );
    endGame({
      gameId,
      winner: playerId,
      loser: opponent,
      reason: 'NO_CARDS',
      additionalData: moveData,
    });
    return true;
  }

  // Check cutting card condition
  if (cuttingCardPlayed) {
    const allPlayers = Object.keys(gameState.players);

    const playerCardSums = allPlayers.map((id) => {
      const totalValue = gameState.players[id].hand.reduce((sum, card) => {
        if (card.s === 'S' && card.v === 15) return sum + 60;
        if (card.v === 2) return sum + 20;
        if (card.v === 3) return sum + 30;
        return sum + Number(card.v);
      }, 0);

      return { id, totalValue };
    });

    playerCardSums.sort((a, b) => a.totalValue - b.totalValue);

    // Build card summary to include in additionalData
    const cardTotals: Record<string, number> = {};
    playerCardSums.forEach(({ id, totalValue }) => {
      cardTotals[id] = totalValue;
    });

    endGame({
      gameId,
      winner: playerCardSums[0].id,
      loser: playerCardSums[1].id,
      reason: 'CUTTING_CARD',
      additionalData: {
        ...moveData,
        cardTotals,
      },
    });
    return true;
  }

  return false;
};

// Helper function to send move notifications to all players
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

// Main implementation with enhanced validation using getNextAction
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

  // **ENHANCED VALIDATION SECTION using getNextAction**
  const validationResult = validateMove(gameState, from, cards, newSuit, activePenaltyCount);
  console.log('====validationResult =====', validationResult );
  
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

  // Additional validation for penalty scenarios using getNextAction
  if (activePenaltyCount && activePenaltyCount > 0) {
    const hasDrawAction = cards.some(card => card.type === 'DRAW');
    const playCards = cards.filter(card => card.type === 'PLAY');
    
    if (hasDrawAction) {
      // Drawing cards is valid when penalty is active
      console.log('Player is drawing cards to resolve penalty');
    } else if (playCards.length > 0) {
      // Validate using getNextAction for penalty resolution
      const lastPlayedCard = gameState.playedCards.length > 0 
        ? gameState.playedCards[gameState.playedCards.length - 1] 
        : null;
      
      const firstPlayCard = toCardType(playCards[0]);
      const penaltyAction = getNextAction({
        prevCard: lastPlayedCard,
        playedCard: firstPlayCard,
        isPenaltyActive: true,
        selectedSuit: gameState.chosenSuit, // Use suit from game state
        currentPenaltyCount: activePenaltyCount,
        nextPlayerPenaltyCount: 0,
      });
      
      if (!penaltyAction.valid) {
        ws.send(
          JSON.stringify({ 
            type: 'ERROR', 
            message: `Penalty resolution failed: ${penaltyAction.message}` 
          })
        );
        return;
      }
    }
  }

  // Validate deck state before processing
  const totalDrawCards = cards.filter(card => card.type === 'DRAW').length;
  if (totalDrawCards > gameState.deck.length) {
    // Check if we need to reshuffle
    if (gameState.playedCards.length > 1) {
      handleDeckReshuffle(gameState);
      
      // Re-check after reshuffle
      if (totalDrawCards > gameState.deck.length) {
        ws.send(
          JSON.stringify({ 
            type: 'ERROR', 
            message: 'Not enough cards available even after reshuffle' 
          })
        );
        return;
      }
    } else {
      ws.send(
        JSON.stringify({ 
          type: 'ERROR', 
          message: 'Not enough cards in deck to draw' 
        })
      );
      return;
    }
  }

  gameState.waitTimeout = null;

  // Separate draw and play actions
  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // STEP 2: Process draw actions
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

  // STEP 4: Check for game end conditions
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
  // gameState.currentTurn = to;
  
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  gameState.turnExpiresAt = turnExpiresAt;

  startTimeout(gameId);
  gameStates.set(gameId, gameState);

  // STEP 6: Notify all players about the move
  notifyPlayersOfMove(
    gameState,
    cards, // Pass original cards array
    to,
    gameState.chosenSuit, // Use suit from game state
    gameState.activePenaltyCount, // Use penalty count from game state
  );

  // STEP 7: Reset penalty count after processing move (if it was resolved)
  // Only reset if penalties were actually resolved by drawing or playing appropriate cards
  const hasDrawAction = cards.some(card => card.type === 'DRAW');
  if (hasDrawAction && gameState.activePenaltyCount > 0) {
    gameState.activePenaltyCount = 0;
  }
};