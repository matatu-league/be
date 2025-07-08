import { GameState, CardType, ActionCardType } from '../../types';
import { getNextAction } from '../../../../rules/rules';

/**
 * Helper function to convert ActionCard to CardType
 */
const toCardType = (action: ActionCardType) => ({ v: action.v, s: action.s });

/**
 * Validates that a player owns all the cards they're trying to play
 * Note: DRAW cards are not validated for ownership as they come from the deck
 */
export const validateCardOwnership = (
  playerHand: CardType[],
  playCards: ActionCardType[]
): { isValid: boolean; error?: string } => {
  // Create a copy of the player's hand to track card usage
  const remainingCards = [...playerHand];
  
  for (const action of playCards) {
    // Skip ownership validation for DRAW cards as they come from the deck
    if (action.type === 'DRAW') {
      continue;
    }
    
    const cardIndex = remainingCards.findIndex(card => 
      card.v === action.v && card.s === action.s
    );
    
    if (cardIndex === -1) {
      return { isValid: false, error: 'Player does not have this card' };
    }
    
    // Remove the used card from remainingCards to prevent duplicate usage
    remainingCards.splice(cardIndex, 1);
  }
  
  return { isValid: true };
};

/**
 * Validates suit selection when playing jokers or aces
 */
export const validateSuitSelection = (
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

/**
 * Validates action card list structure according to skip card rules
 * - Skip cards (8 and 11) can be followed by any card, but cannot be the last card unless followed by a DRAW
 * - Normal cards are final cards - no card can be played after a normal card
 * - DRAW cards can follow any card and are considered valid endings
 */
export const validateActionCardList = (
  cards: ActionCardType[]
): { isValid: boolean; error?: string } => {
  if (cards.length === 0) {
    return { isValid: false, error: 'Must play at least one card' };
  }
  
  // Separate PLAY and DRAW cards
  const playCards = cards.filter(card => card.type === 'PLAY');
  const drawCards = cards.filter(card => card.type === 'DRAW');
  
  // If there are only DRAW cards, that's valid (drawing from deck)
  if (playCards.length === 0 && drawCards.length > 0) {
    return { isValid: true };
  }
  
  // If there are PLAY cards present, check for consecutive DRAW cards
  if (playCards.length > 0) {
    // Check for consecutive DRAW cards
    for (let i = 0; i < cards.length - 1; i++) {
      const currentCard = cards[i];
      const nextCard = cards[i + 1];
      
      if (currentCard.type === 'DRAW' && nextCard.type === 'DRAW') {
        return {
          isValid: false,
          error: 'DRAW cards cannot be consecutive when PLAY cards are present in the sequence'
        };
      }
    }
  }
  
  // If there are only PLAY cards, apply the original rules
  if (playCards.length > 0 && drawCards.length === 0) {
    if (playCards.length === 1) {
      const card = playCards[0];
      const isSkip = card.v === 8 || card.v === 11;
      
      // Single skip card is not allowed (skip cards cannot be the last card)
      if (isSkip) {
        return { 
          isValid: false, 
          error: `Skip card (value ${card.v}) cannot be played alone. Skip cards must be followed by another card.` 
        };
      }
      
      return { isValid: true };
    }
    
    // Check the last PLAY card - it cannot be a skip card
    const lastCard = playCards[playCards.length - 1];
    const isLastSkip = lastCard.v === 8 || lastCard.v === 11;
    
    if (isLastSkip) {
      return { 
        isValid: false, 
        error: `Skip card (value ${lastCard.v}) cannot be the last card in the sequence.` 
      };
    }
    
    // Check for invalid sequences in PLAY cards
    for (let i = 0; i < playCards.length - 1; i++) {
      const currentCard = playCards[i];
      const isCurrentSkip = currentCard.v === 8 || currentCard.v === 11;
      
      // If current card is normal (not skip), no card can follow it
      if (!isCurrentSkip) {
        return { 
          isValid: false, 
          error: `Normal card (value ${currentCard.v}) at position ${i + 1} cannot be followed by another card. Normal cards are final cards.` 
        };
      }
    }
  }
  
  // If there are both PLAY and DRAW cards, validate the sequence
  if (playCards.length > 0 && drawCards.length > 0) {
    // Find the positions of PLAY and DRAW cards in the original sequence
    const playIndices = [];
    const drawIndices = [];
    
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].type === 'PLAY') {
        playIndices.push(i);
      } else if (cards[i].type === 'DRAW') {
        drawIndices.push(i);
      }
    }
    
    // Check if PLAY cards follow the skip card rules
    for (let i = 0; i < playIndices.length - 1; i++) {
      const currentIndex = playIndices[i];
      const nextIndex = playIndices[i + 1];
      const currentCard = cards[currentIndex];
      const isCurrentSkip = currentCard.v === 8 || currentCard.v === 11;
      
      // Check if there are only DRAW cards between consecutive PLAY cards
      const betweenCards = cards.slice(currentIndex + 1, nextIndex);
      const hasNonDrawBetween = betweenCards.some(card => card.type !== 'DRAW');
      
      if (hasNonDrawBetween) {
        return { 
          isValid: false, 
          error: `Only DRAW cards can appear between PLAY cards.` 
        };
      }
      
      // If current PLAY card is normal and there's another PLAY card after it, that's invalid
      if (!isCurrentSkip) {
        return { 
          isValid: false, 
          error: `Normal card (value ${currentCard.v}) cannot be followed by another PLAY card. Normal cards are final cards.` 
        };
      }
    }
    
    // Check if the last PLAY card is a skip card - this is now allowed if followed by DRAW
    const lastPlayIndex = playIndices[playIndices.length - 1];
    const lastPlayCard = cards[lastPlayIndex];
    const isLastPlaySkip = lastPlayCard.v === 8 || lastPlayCard.v === 11;
    
    // If the last PLAY card is a skip card, there must be at least one DRAW card after it
    if (isLastPlaySkip) {
      const drawsAfterLastPlay = drawIndices.some(index => index > lastPlayIndex);
      if (!drawsAfterLastPlay) {
        return { 
          isValid: false, 
          error: `Skip card (value ${lastPlayCard.v}) cannot be the final card. It must be followed by a DRAW card.` 
        };
      }
    }
  }
  
  return { isValid: true };
};

/**
 * Builds validation pairs for sequential card validation
 */
export const buildValidationPairs = (
  playCards: ActionCardType[],
  lastPlayedCard: CardType | null
): Array<{ previous: CardType | null; current: CardType; isFirstPair: boolean }> => {
  if (playCards.length === 0) return [];
  
  if (playCards.length === 1) {
    return [{
      previous: lastPlayedCard,
      current: toCardType(playCards[0]),
      isFirstPair: true
    }];
  }
  
  // Multiple cards: validate sequential pairs
  const pairs = [];
  
  // First pair: lastPlayedCard -> first card
  pairs.push({
    previous: lastPlayedCard,
    current: toCardType(playCards[0]),
    isFirstPair: true
  });
  
  // Subsequent pairs: previous card -> current card
  for (let i = 1; i < playCards.length; i++) {
    pairs.push({
      previous: toCardType(playCards[i - 1]),
      current: toCardType(playCards[i]),
      isFirstPair: false
    });
  }
  
  return pairs;
};

/**
 * Validates penalty resolution moves
 */
export const validatePenaltyResolution = (
  gameState: GameState,
  cards: ActionCardType[],
  activePenaltyCount: number
): { isValid: boolean; error?: string } => {
  const hasDrawAction = cards.some(card => card.type === 'DRAW');
  const playCards = cards.filter(card => card.type === 'PLAY');
  
  if (hasDrawAction) {
    // Drawing cards is valid when penalty is active
    return { isValid: true };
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
      selectedSuit: gameState.chosenSuit,
      currentPenaltyCount: activePenaltyCount,
      nextPlayerPenaltyCount: 0,
    });
    
    if (!penaltyAction.valid) {
      return { 
        isValid: false, 
        error: `Penalty resolution failed: ${penaltyAction.message}` 
      };
    }
  }
  
  return { isValid: true };
};

/**
 * Main move validation function using getNextAction from rules
 */
export const validateMove = (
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
  
  // Validate action card list structure (now handles both PLAY and DRAW cards)
  const actionListResult = validateActionCardList(cards);
  if (!actionListResult.isValid) {
    return actionListResult;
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
    
      // Always use chosenSuit from gameState for first validation
      const selectedSuit = isFirstPair ? gameState.chosenSuit : null;
    
      const currentPenaltyCount = isFirstPair
        ? activePenaltyCount || gameState.activePenaltyCount || 0
        : 0;
    
      const nextAction = getNextAction({
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: currentPenaltyCount > 0,
        selectedSuit,
        currentPenaltyCount,
        nextPlayerPenaltyCount: 0,
      });
    
      console.log('Validation params:', {
        prevCard: previous,
        playedCard: current,
        isPenaltyActive: currentPenaltyCount > 0,
        selectedSuit,
        currentPenaltyCount,
      });
    
      if (!nextAction.valid) {
        console.log(`Validation failed for card at position ${i + 1}:`, nextAction.message);
    
        return {
          isValid: false,
          error: `Invalid card sequence at position ${i + 1}: ${nextAction.message}`,
        };
      }
    }
  }
  
  return { isValid: true };
};