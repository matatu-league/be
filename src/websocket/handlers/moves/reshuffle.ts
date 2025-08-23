import { GameState, CardType, ActionCardType } from '../../types';
import { reshufflePlayedCards } from '../../../utils/cardUtils';

export const handleDeckReshuffle = (gameState: GameState): void => {
  const topCard = gameState.playedCards[gameState.playedCards.length - 1];
  const cardsToReshuffle = gameState.playedCards.slice(0, -1);

  const reshuffleResult = reshufflePlayedCards([], cardsToReshuffle);
  const reshuffledCount = cardsToReshuffle.length;

  // New deck: reshuffled cards at the bottom, keep current deck cards on top
  gameState.deck = [...gameState.deck, ...reshuffleResult.newDeck];
  gameState.playedCards = [topCard];
  gameState.status = 'RESHUFFLING';

  console.log(
    `Reshuffled ${reshuffledCount} cards back into deck. Deck size: ${gameState.deck.length}`,
  );
};

function validateDrawActions(
  deck: { v: number; s: string }[],
  drawActions: ActionCardType[],
): boolean {
  const deckLength = deck.length;
  return drawActions.every((action, i) => {
    // top card is from the end
    const topCard = deck[deckLength - drawActions.length + i];
    return (
      topCard &&
      action.v === topCard.v &&
      action.s === topCard.s &&
      action.type === 'DRAW'
    );
  });
}

export const drawCards = (
  gameState: GameState,
  playerId: string,
  drawActions: ActionCardType[],
): { success: boolean; drawnCards: CardType[] } => {
  if (gameState.deck.length < drawActions.length) {
    return { success: false, drawnCards: [] };
  }

  // console.log(
  //   'Deck Before splice:',
  //   gameState.deck,
  // );
  // console.log(
  //   'Player hand Before draw:',
  //   gameState.players[playerId].hand,
  // );

  // console.log('====================================');
  // console.log(drawActions, gameState.deck.slice(0,drawActions.length));
  // console.log('====================================');

  console.log('======BEFORE1',gameState.deck);

  if (gameState.deck.length <= drawActions.length) {
    console.log(`Reshuffling deck. Current size: ${gameState.deck.length}`);
    console.log('======BEFORE',gameState.deck);
    
    handleDeckReshuffle(gameState);
    console.log('======AFTER',gameState.deck);
  }




  if (!validateDrawActions(gameState.deck, drawActions)) {
    console.warn('Invalid draw: drawn cards do not match top of deck');
    return { success: false, drawnCards: [] };
  }

  // Draw from the start of the deck
  const drawnCards = gameState.deck.splice(-drawActions.length).reverse();
  gameState.players[playerId].hand.push(...drawnCards);

  return { success: true, drawnCards };
};

export const validateDeckState = (
  gameState: GameState,
  requiredCards: number,
): { isValid: boolean; error?: string } => {
  if (gameState.deck.length <= requiredCards + requiredCards) {
    console.log(`Reshuffling deck. Current size: ${gameState.deck.length}`);
    handleDeckReshuffle(gameState);
  }

  return { isValid: true };
};
