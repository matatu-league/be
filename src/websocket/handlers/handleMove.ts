import { WebSocket } from 'ws';
import { WebSocketMessageType } from '../../types/messageTypes';
import { CardType, GameState, WsMoveDataProps, WsProps } from '../types';
import { endGame } from './endGame';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../state';
import { startTimeout } from '../wsUtil';
import { reshufflePlayedCards } from '../../utils/cardUtils';

const PENALTY_CARDS = [2, 3, 50];

// Helper function to check if deck needs reshuffling and do it
const handleDeckReshuffle = (
  gameState: GameState,
) => {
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
  // gameState.reshuffle = true;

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

// Helper function to process penalty cards
const processPenaltyCard = (gameState: GameState, action: CardType): void => {
  const isPenaltyCard = (value: number | undefined) =>
    value !== undefined && PENALTY_CARDS.includes(value);

  const getPenaltyValue = (value: number) => (value === 50 ? 5 : value);

  const currentValue = gameState.currentCard?.v;
  const previousPenaltyCard = isPenaltyCard(currentValue)
    ? gameState.currentCard
    : null;

  if (isPenaltyCard(action.v)) {
    const newPenaltyValue = getPenaltyValue(action.v!);

    if (previousPenaltyCard) {
      const previousValue = getPenaltyValue(previousPenaltyCard.v);

      if (previousValue === newPenaltyValue) {
        gameState.activePenaltyCount = newPenaltyValue;
        console.log('Penalty cards match - setting penalty count');
      } else if (previousValue > newPenaltyValue) {
        console.log('Lower penalty card played - clearing penalty');
        gameState.activePenaltyCount = 0;
      } else {
        console.log('Higher penalty card played - setting new penalty');
        gameState.activePenaltyCount = newPenaltyValue;
      }
    } else {
      console.log('First penalty card played - setting penalty');
      gameState.activePenaltyCount = newPenaltyValue;
    }
  }
};

// Helper function to play a card
const playCard = (
  gameState: GameState,
  playerId: string,
  card: CardType,
  newSuit?: string,
): { isCuttingCard: boolean; remainingCards: number; } => {
  // Clear chosen suit if it exists
  if (gameState.chosenSuit) {
    gameState.chosenSuit = null;
  }

  // Process penalty cards
  processPenaltyCard(gameState, card);

    if (gameState.deck.length - gameState?.activePenaltyCount < 32) {
      console.log(
        '================shuffle (penalty-based)====================',
      );
      console.log(
        `Penalty count: ${gameState.activePenaltyCount}, Deck length: ${gameState.deck.length}`,
      );
      console.log('Current deck:', gameState.deck);
      console.log('====================================');

      // Reshuffle the deck
      handleDeckReshuffle(gameState);

      console.log('================after shuffle====================');
      console.log('Played cards:', gameState.playedCards);
      console.log('New deck size:', gameState.deck.length);
      console.log('====================================');
    }
  

  // Determine if this is a cutting card
  const isCuttingCard = card.v === 7 && card.s === gameState.cuttingCard.s;

  // Set new suit if provided (e.g. after a joker)
  if (newSuit) {
    gameState.chosenSuit = newSuit;
  }

  // Remove the played card from the player's hand
  gameState.players[playerId].hand = gameState.players[playerId].hand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  // Add the played card to playedCards and update currentCard
  gameState.playedCards.push(card);
  gameState.currentCard = card;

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
  originalCards: any[],
  from: string,
  to: string,
  newSuit: string | undefined
): void => {
  Object.keys(gameState.players).forEach((playerId) => {
    const player = clients.get(playerId);

    // Process cards for notification, preserving the original chosen suit logic
    const moveDataCards = originalCards.map((card) => {
      if (card.type === 'DRAW') {
        return {
          type: 'DRAW',
          s: card.s,
          v: card.v,
        };
      }

      // For play cards, update the current card and chosen suit
      gameState.currentCard = card as CardType;

      if (newSuit) {
        gameState.chosenSuit = newSuit;
      } else {
        gameState.chosenSuit = null;
      }

      return {
        type: 'PLAY',
        s: card.s,
        v: card.v,
      };
    });

    const { waitTimeout, moveTimeout, ...cleanGameState } = gameState;

    const moveData = {
      from,
      to,
      cards: moveDataCards,
      newSuit,
      gameState: cleanGameState
    };

    player?.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.MOVE,
        data: moveData,
      }),
    );
  });
};

// Main implementation
export const handleMove = async ({ ws, data }: WsMoveDataProps): Promise<void> => {
  const { gameId, from, to, cards, newSuit } = data;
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

  gameState.waitTimeout = null;

  // Separate draw and play actions
  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // STEP 2: Process draw actions
  // let allDrawnCards: CardType[] = [];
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

    // allDrawnCards = drawResult.drawnCards;
  }

  console.log(
    '====gameState?.activePenaltyCount==',
    gameState?.activePenaltyCount,
  );

  // STEP 3: Process play actions
  let cuttingCardPlayed = false;
  for (const action of playActions) {
    const actionCard: CardType = { v: action.v, s: action.s };
    const result = playCard(gameState, from, actionCard, newSuit);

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
  gameState.currentTurn = to;
  const turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  gameState.turnExpiresAt = turnExpiresAt;

  startTimeout(gameId);
  gameStates.set(gameId, gameState);

  // STEP 6: Notify all players about the move
  notifyPlayersOfMove(
    gameState,
    cards, // Pass original cards array to preserve the chosen suit logic
    from,
    to,
    newSuit
  );

  // STEP 7: Reset penalty count after processing move
  if (gameState.activePenaltyCount) {
    gameState.activePenaltyCount = 0;
  }
};
