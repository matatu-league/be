import User, { determineStartingPlayer, UserType } from '../models/User';
import {
  CardType,
  Suit,
  GameState,
  PlayerState,
  PlayerInfo,
} from '../websocket/types';

export interface GameInitializationResult {
  gameState: GameState;
}

export interface ReshuffleResult {
  newDeck: CardType[];
  shuffledPlayedCards: CardType[];
}

export interface InitializeDeckParams {
  user: PlayerInfo;
  opponent: PlayerInfo;
  isBattle?: boolean;
  userCanUseLife?: boolean;
  opponentCanUseLife?: boolean;
  stake: GameState;
}

// Constants
const SUITS: Suit[] = [Suit.Hearts, Suit.Diamonds, Suit.Clubs, Suit.Spades];
const VALUES: number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15]; // 11=J, 12=Q, 13=K, 15=A
const JOKERS: CardType[] = [
  { v: 50, s: Suit.Black },
  { v: 50, s: Suit.Red },
];

// Helper function to generate game ID
function generateId(): string {
  return (
    Math.random().toString(36).substring(2, 15) +
    Math.random().toString(36).substring(2, 15)
  );
}

// Main Function - Modified for normal distribution
export async function initializeDeck({
  user,
  opponent,
  stake, // Default stake
  isBattle = false,
  userCanUseLife = false,
  opponentCanUseLife = false,
}: InitializeDeckParams) {
  // Create standard 52 + 2 Joker deck
  let deck: CardType[] = SUITS.flatMap((s) =>
    VALUES.map((v) => ({
      v,
      s,
    })),
  );

  // Add Jokers
  deck.push(...JOKERS);

  // Shuffle the deck
  deck = shuffleArray([...deck]);

  // Deal 7 cards to each player normally (like regular card dealing)
  const playerHands: Record<string, CardType[]> = {
    [user.uid]: [],
    [opponent.uid]: [],
  };

  // Deal cards alternately to each player (7 cards each)
  for (let i = 0; i < 7; i++) {
    playerHands[user.uid].push(deck.shift()!);
    playerHands[opponent.uid].push(deck.shift()!);
  }

  // Get cutting card (last card in deck) and ensure it's not a 7
  let cuttingCard: CardType = deck.pop()!;

  // If cutting card is a 7, swap it with any non-7 card from the deck
  if (cuttingCard.v === 7 && deck.length > 0) {
    // Find first non-7 card in the deck
    const non7Index = deck.findIndex((card) => card.v !== 7);

    if (non7Index !== -1) {
      // Swap the 7 cutting card with the non-7 card from deck
      const non7Card = deck[non7Index];
      deck[non7Index] = cuttingCard;
      cuttingCard = non7Card;
    }
    // If all remaining cards are 7s (very unlikely), keep the 7 as cutting card
  }

  // Generate game ID
  const gameId = generateId();

  const startingPlayer = determineStartingPlayer(user, opponent);

  await User.findOneAndUpdate(
    { uid: startingPlayer },
    { $set: { lastStartedGame: Date.now() } },
  );

  // Create game state
  const gameState: GameState = {
    gameId,
    players: {
      [user.uid]: {
        id: user.uid,
        uid: user.uid,
        hand: playerHands[user.uid],
        username: user.username,
        avatar: user.avatar,
        balance: user.balance,
        hasUsedLife: userCanUseLife,
        ready: false,
        stake: stake,
        lives: user.lives || 0,
        status: 'WAITING',
      },
      [opponent.uid]: {
        id: opponent.uid,
        uid: opponent.uid,
        hand: playerHands[opponent.uid],
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponent.balance,
        hasUsedLife: opponentCanUseLife,
        ready: !!opponent.isAI,
        stake: stake,
        lives: opponent.lives || 0,
        status: 'WAITING',
      },
    },
    status: 'ACTIVE',
    userId: user.uid,
    currentTurn: startingPlayer,
    cuttingCard,
    deck,
    ready: new Set(),
    playedCards: [],
    currentCard: null,
    chosenSuit: null,
    createdAt: new Date(),
    stake: stake,
    activePenaltyCount: 0,
    isBattle,
    actions: [],
  };

  return { gameState };
}

export const getPenaltyDrawCount = (cardValue?: number): number => {
  if (cardValue === 2) return 2;
  if (cardValue === 3) return 3;
  if (cardValue === 50) return 5;
  return 0;
};

// New Function: Reshuffle played cards and add to bottom of deck
export function reshufflePlayedCards(
  currentDeck: CardType[],
  playedCards: CardType[],
): ReshuffleResult {
  // Don't reshuffle if there are no played cards
  if (playedCards.length === 0) {
    return {
      newDeck: [...currentDeck],
      shuffledPlayedCards: [],
    };
  }

  // Shuffle the played cards (no special restrictions needed)
  const shuffledPlayedCards = shuffleArray([...playedCards]);

  // Add shuffled played cards to the bottom of the current deck
  const newDeck = [...currentDeck, ...shuffledPlayedCards];

  return {
    newDeck,
    shuffledPlayedCards,
  };
}

// Alternative function if you want to reshuffle when deck is running low
export function reshuffleWhenLow(
  currentDeck: CardType[],
  playedCards: CardType[],
  minimumCards: number = 5,
): ReshuffleResult {
  // Only reshuffle if current deck is running low
  if (currentDeck.length >= minimumCards) {
    return {
      newDeck: [...currentDeck],
      shuffledPlayedCards: [],
    };
  }

  return reshufflePlayedCards(currentDeck, playedCards);
}

// Utility Functions
function shuffleArray(array: CardType[]): CardType[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}
