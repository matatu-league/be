// @ts-nocheck
import Tournament from '../models/Tournament';
import User, { determineStartingPlayer, UserType } from '../models/User';
import {
  CardType,
  Suit,
  GameState,
  PlayerState,
  PlayerInfo,
  GameStake,
} from '../websocket/types';
import { ObjectId } from 'mongodb';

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
  gameType: string | 'NORMAL' | 'TOURNAMENT';
  tournamentId?: string;
  stake: GameStake;
}

export interface TournamentMatchResult {
  shouldRequestTournament: boolean;
  requestingPlayer: string | null;
  targetPlayer: string | null;
  matchedTournament: any | null;
}

// Constants
const SUITS: Suit[] = [Suit.Hearts, Suit.Diamonds, Suit.Clubs, Suit.Spades];
const VALUES: number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15]; // 11=J, 12=Q, 13=K, 15=A
const JOKERS: CardType[] = [
  { v: 50, s: Suit.Black },
  { v: 50, s: Suit.Red },
];

// Helper function to clean up invalid tournament progress
async function cleanupInvalidTournamentProgress(user: any): Promise<any> {
  if (!user.tournamentProgress || user.tournamentProgress.length === 0) {
    return user;
  }

  // Filter out any tournament progress entries with null/undefined tournamentId
  const validProgress = user.tournamentProgress.filter(
    (progress: any) => progress.tournamentId != null,
  );

  if (validProgress.length !== user.tournamentProgress.length) {
    user.tournamentProgress = validProgress;
    await user.save();
  }

  return user;
}

// Helper function to get tournaments where user is allowed to participate
async function getUserTournaments(user: any): Promise<any[]> {
  try {
    // First clean up any invalid tournament progress
    const cleanedUser = await cleanupInvalidTournamentProgress(user);

    // Ensure user has tournament progress populated - include all tournament fields including levelNames
    const userWithTournaments = await User.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );

    if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
      return [];
    }

    // Transform tournament progress into the desired format, filtering out null tournaments
    const tournaments = userWithTournaments.tournamentProgress
      .filter((progress: any) => progress.tournamentId) // Filter out entries with null/undefined tournamentId
      .map((progress: any) => {
        const tournament = progress.tournamentId;
        // Get level names from the tournament's database field
        const levelNames = tournament.levelNames || [];

        return {
          grandPrize: tournament.grandPrize,
          _id: tournament._id,
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: progress.levels || [], // Use progress levels array
          levelNames: levelNames,
          tournamentCount: tournament.levels, // Total levels in tournament
          matchFormat: tournament.matchFormat || 3,
          stake: tournament.stake,
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          tournamentId: tournament._id.toString(),
        };
      });

    return tournaments;
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
}

// Helper function to check if a tournament is completed for a user
export function isTournamentCompleted(userTournament: any): boolean {
  if (!userTournament || !userTournament.levels) {
    return false;
  }

  const { levels, tournamentCount, matchFormat } = userTournament;

  // Check if user has completed all levels
  if (levels.length !== tournamentCount) {
    return false;
  }

  // Check the last level to see if match format is satisfied
  const lastLevel = levels[levels.length - 1];
  if (!lastLevel || !lastLevel.scores) {
    return false;
  }

  // Get the scores from the last level
  const scores = Object.values(lastLevel.scores) as number[];
  
  // Check if any player has won according to match format
  // For best of 3 (matchFormat = 3), need 2 wins
  // For best of 5 (matchFormat = 5), need 3 wins
  // For single match (matchFormat = 1), need 1 win
  const requiredWins = Math.ceil(matchFormat / 2);
  const hasWinner = scores.some((score) => score >= requiredWins);

  return hasWinner;
}

// Helper function to determine if user needs to pay tournament stake
function shouldDeductTournamentStake(userTournament: any): boolean {
  // Deduct stake only if user has zero levels (first time entry)
  return !userTournament || !userTournament.levels || userTournament.levels.length === 0;
}

// Helper function to determine eligible tournament stakes based on current stake
function getEligibleTournamentStakes(currentStake: number): number[] {
  if (currentStake === 25) {
    return [1000];
  } else if (currentStake === 200) {
    return [1000, 2000];
  } else if (currentStake === 500) {
    return [2000, 5000, 10000];
  } else if (currentStake === 1000) {
    return [5000, 10000];
  }
  return [];
}

// Helper function to generate game ID
function generateId(): string {
  return new ObjectId().toString();
}

// Must have balance >= (stake amount + charge)
function hasEnoughBalance(
  playerBalance: number,
  tournamentStake: number,
  tournamentCharge: number = 0,
): boolean {
  const totalRequired = tournamentStake + tournamentCharge;
  console.log(
    `Balance check: ${playerBalance} >= ${tournamentStake} (stake) + ${tournamentCharge} (charge) = ${totalRequired} -> ${
      playerBalance >= totalRequired
    }`,
  );
  return playerBalance >= totalRequired;
}

// Helper function to find best tournament match for a player
function findBestTournamentMatch(
  player: any,
  currentStake: number,
  excludeGlobalChampionship: boolean = true,
): any | null {
  if (player.uid.match('ai_bot')) {
    return null;
  }
  console.log('=== Finding tournament for player:', player.uid, '===');

  if (!player.tournaments || player.tournaments.length === 0) {
    console.log('Player has no tournaments');
    return null;
  }

  const eligibleStakes = getEligibleTournamentStakes(currentStake);
  console.log(
    'Eligible stakes for current stake',
    currentStake,
    ':',
    eligibleStakes,
  );

  if (eligibleStakes.length === 0) {
    console.log('No eligible tournament stakes for current game stake');
    return null;
  }

  // Filter tournaments excluding 'Global Championship' and matching eligible stakes
  const eligibleTournaments = player.tournaments.filter((tournament: any) => {
    if (
      excludeGlobalChampionship &&
      tournament.name === 'Global Championship'
    ) {
      return false;
    }

    const tournamentStake = tournament.stake?.amount || 0;
    const isEligible = eligibleStakes.includes(tournamentStake);
    console.log(
      `Tournament "${tournament.name}" (stake: ${tournamentStake}):`,
      isEligible ? 'ELIGIBLE' : 'NOT ELIGIBLE',
    );
    return isEligible;
  });

  console.log('Eligible tournaments count:', eligibleTournaments.length);

  if (eligibleTournaments.length === 0) {
    return null;
  }

  // Sort by stake amount (highest first) to get best match
  eligibleTournaments.sort((a: any, b: any) => {
    const stakeA = a.stake?.amount || 0;
    const stakeB = b.stake?.amount || 0;
    return stakeB - stakeA;
  });

  const bestMatch = eligibleTournaments[0];
  console.log(
    'Best match found:',
    bestMatch.name,
    'with stake:',
    bestMatch.stake?.amount,
  );

  return bestMatch;
}

// Main function to match tournaments between two players
export function matchTournamentStakes(
  userDoc: any,
  opponentDoc: any,
  currentStake: number,
): TournamentMatchResult {
  // CRITICAL: Prevent AI bots from being tournament requesters
  const userIsAI =
    userDoc.uid?.startsWith('ai_bot_') ||
    userDoc.isAI === true;
  const opponentIsAI =
    opponentDoc.uid?.startsWith('ai_bot_') ||
    opponentDoc.isAI === true;

  console.log('User is AI:', userIsAI);
  console.log('Opponent is AI:', opponentIsAI);

  // If both are AI (shouldn't happen), no tournament
  if (userIsAI && opponentIsAI) {
    console.log('Both players are AI - no tournament matching allowed');
    return {
      shouldRequestTournament: false,
      requestingPlayer: null,
      targetPlayer: null,
      matchedTournament: null,
    };
  }

  // Check if either player has tournaments (excluding Global Championship)
  const userHasTournaments = Boolean(
    userDoc.tournaments &&
      userDoc.tournaments.length > 0 &&
      userDoc.tournaments.some((t: any) => t.name !== 'Global Championship'),
  );
  const opponentHasTournaments = Boolean(
    opponentDoc.tournaments &&
      opponentDoc.tournaments.length > 0 &&
      opponentDoc.tournaments.some(
        (t: any) => t.name !== 'Global Championship',
      ),
  );

  console.log('User has eligible tournaments:', userHasTournaments);
  console.log('Opponent has eligible tournaments:', opponentHasTournaments);

  if (!userHasTournaments && !opponentHasTournaments) {
    console.log('Neither player has eligible tournaments');
    return {
      shouldRequestTournament: false,
      requestingPlayer: null,
      targetPlayer: null,
      matchedTournament: null,
    };
  }

  // Find best matches for both players
  const userBestMatch = findBestTournamentMatch(userDoc, currentStake);
  const opponentBestMatch = findBestTournamentMatch(opponentDoc, currentStake);

  const userMatchStake = userBestMatch?.stake?.amount || 0;
  const opponentMatchStake = opponentBestMatch?.stake?.amount || 0;

  // Get tournament charges
  const userMatchCharge = userBestMatch?.stake?.charge || 0;
  const opponentMatchCharge = opponentBestMatch?.stake?.charge || 0;

  console.log(
    '\nUser best match stake:',
    userMatchStake,
    '+ charge:',
    userMatchCharge,
    '= total:',
    userMatchStake + userMatchCharge,
  );
  console.log(
    'Opponent best match stake:',
    opponentMatchStake,
    '+ charge:',
    opponentMatchCharge,
    '= total:',
    opponentMatchStake + opponentMatchCharge,
  );

  // Check if each player can afford their OWN tournament (stake + charge)
  const userCanAffordOwn = hasEnoughBalance(
    userDoc.balance,
    userMatchStake,
    userMatchCharge,
  );
  const opponentCanAffordOwn =
    opponentMatchStake > 0 &&
    hasEnoughBalance(
      opponentDoc.balance,
      opponentMatchStake,
      opponentMatchCharge,
    );

  console.log('User can afford their tournament:', userCanAffordOwn);
  console.log('Opponent can afford their tournament:', opponentCanAffordOwn);

  let requestingPlayer: string | null = null;
  let targetPlayer: string | null = null;
  let matchedTournament: any | null = null;

  // Prioritize based on who has a valid tournament they can afford
  // CRITICAL: Only allow human players to be requesters
  if (userMatchStake > 0 && opponentMatchStake > 0) {
    // Both players have eligible tournaments

    if (userCanAffordOwn && opponentCanAffordOwn) {
      // Both can afford their tournaments - choose the higher stake
      // BUT: Only allow human to be requester
      if (userMatchStake >= opponentMatchStake) {
        // Check if opponent can also afford user's tournament (stake + charge)
        if (
          hasEnoughBalance(
            opponentDoc.balance,
            userMatchStake,
            userMatchCharge,
          ) &&
          !userIsAI
        ) {
          requestingPlayer = userDoc.uid;
          targetPlayer = opponentDoc.uid;
          matchedTournament = userBestMatch;
          console.log(
            'Both can afford - User tournament selected (higher/equal stake)',
          );
        } else if (userIsAI) {
          console.log(
            'User is AI - cannot be tournament requester, checking opponent',
          );
          // Fallback to opponent if they're human and user can afford their tournament
          if (
            !opponentIsAI &&
            hasEnoughBalance(
              userDoc.balance,
              opponentMatchStake,
              opponentMatchCharge,
            )
          ) {
            requestingPlayer = opponentDoc.uid;
            targetPlayer = userDoc.uid;
            matchedTournament = opponentBestMatch;
            console.log('Opponent tournament selected (user is AI)');
          } else {
            console.log('No valid human requester - no match');
          }
        } else {
          console.log(
            'Opponent cannot afford user tournament (stake + charge) - no match',
          );
        }
      } else {
        // Opponent has higher stake - check if user can afford it (stake + charge)
        // BUT: Only allow human to be requester
        if (
          hasEnoughBalance(
            userDoc.balance,
            opponentMatchStake,
            opponentMatchCharge,
          ) &&
          !opponentIsAI
        ) {
          requestingPlayer = opponentDoc.uid;
          targetPlayer = userDoc.uid;
          matchedTournament = opponentBestMatch;
          console.log(
            'Both can afford - Opponent tournament selected (higher stake)',
          );
        } else if (opponentIsAI) {
          console.log(
            'Opponent is AI - cannot be tournament requester, checking user',
          );
          // Fallback to user if they're human and opponent can afford their tournament
          if (
            !userIsAI &&
            hasEnoughBalance(
              opponentDoc.balance,
              userMatchStake,
              userMatchCharge,
            )
          ) {
            requestingPlayer = userDoc.uid;
            targetPlayer = opponentDoc.uid;
            matchedTournament = userBestMatch;
            console.log('User tournament selected (opponent is AI)');
          } else {
            console.log('No valid human requester - no match');
          }
        } else {
          console.log(
            'User cannot afford opponent tournament (stake + charge) - no match',
          );
        }
      }
    } else if (userCanAffordOwn && !userIsAI) {
      // Only user can afford their tournament AND user is human
      if (
        hasEnoughBalance(opponentDoc.balance, userMatchStake, userMatchCharge)
      ) {
        requestingPlayer = userDoc.uid;
        targetPlayer = opponentDoc.uid;
        matchedTournament = userBestMatch;
        console.log(
          'Only user can afford their tournament - User tournament selected',
        );
      } else {
        console.log(
          'Opponent cannot afford user tournament (stake + charge) - no match',
        );
      }
    } else if (opponentCanAffordOwn && !opponentIsAI) {
      // Only opponent can afford their tournament AND opponent is human
      if (
        hasEnoughBalance(
          userDoc.balance,
          opponentMatchStake,
          opponentMatchCharge,
        )
      ) {
        requestingPlayer = opponentDoc.uid;
        targetPlayer = userDoc.uid;
        matchedTournament = opponentBestMatch;
        console.log(
          'Only opponent can afford their tournament - Opponent tournament selected',
        );
      } else {
        console.log(
          'User cannot afford opponent tournament (stake + charge) - no match',
        );
      }
    } else {
      console.log(
        'No valid human player with affordable tournament - no match',
      );
    }
  } else if (userMatchStake > 0 && userCanAffordOwn && !userIsAI) {
    // Only user has a tournament and can afford it AND is human
    if (
      hasEnoughBalance(opponentDoc.balance, userMatchStake, userMatchCharge)
    ) {
      requestingPlayer = userDoc.uid;
      targetPlayer = opponentDoc.uid;
      matchedTournament = userBestMatch;
      console.log('Only user has tournament - User tournament selected');
    } else {
      console.log(
        'Opponent cannot afford user tournament (stake + charge) - no match',
      );
    }
  } else if (opponentMatchStake > 0 && opponentCanAffordOwn && !opponentIsAI) {
    // Only opponent has a tournament and can afford it AND is human
    if (
      hasEnoughBalance(userDoc.balance, opponentMatchStake, opponentMatchCharge)
    ) {
      requestingPlayer = opponentDoc.uid;
      targetPlayer = userDoc.uid;
      matchedTournament = opponentBestMatch;
      console.log(
        'Only opponent has tournament - Opponent tournament selected',
      );
    } else {
      console.log(
        'User cannot afford opponent tournament (stake + charge) - no match',
      );
    }
  }

  // FINAL VALIDATION: Ensure requesting player is never an AI
  if (
    requestingPlayer &&
    (requestingPlayer.startsWith('ai_bot_') ||
      requestingPlayer.includes('ai_bot_cipher'))
  ) {
    console.error(
      'SECURITY VIOLATION: AI player set as tournament requester - blocking tournament',
    );
    return {
      shouldRequestTournament: false,
      requestingPlayer: null,
      targetPlayer: null,
      matchedTournament: null,
    };
  }

  console.log('\n=== TOURNAMENT MATCHING RESULT ===');
  console.log('Should request tournament:', matchedTournament !== null);
  console.log('Requesting player:', requestingPlayer);
  console.log('Target player:', targetPlayer);
  console.log('Matched tournament:', matchedTournament?.name || 'None');
  console.log('=================================\n');

  return {
    shouldRequestTournament: matchedTournament !== null,
    requestingPlayer,
    targetPlayer,
    matchedTournament,
  };
}

// Helper function to get active theme from user's themes array
function getActiveTheme(userDoc: any): any {
  if (!userDoc.themes || userDoc.themes.length === 0) {
    return {
      id: 'default',
      price: 0,
      name: 'Default',
    };
  }

  const activeTheme = userDoc.themes.find(
    (theme: any) => theme.active === true,
  );

  if (!activeTheme) {
    return {
      id: 'default',
      price: 0,
      name: 'Default',
    };
  }

  return {
    id: activeTheme.id,
    price: activeTheme.price || 0,
    name: activeTheme.name,
  };
}

// Helper function to select active theme based on highest price weight
function selectActiveTheme(userTheme: any, opponentTheme: any): any {
  const userPrice = userTheme?.price || 0;
  const opponentPrice = opponentTheme?.price || 0;

  // Return the theme with the highest price (weight)
  if (userPrice >= opponentPrice) {
    return {
      id: userTheme?.id || 'default',
      price: userPrice,
      name: userTheme?.name || 'Default',
    };
  } else {
    return {
      id: opponentTheme?.id || 'default',
      price: opponentPrice,
      name: opponentTheme?.name || 'Default',
    };
  }
}

// Main Function - Modified with improved tournament stake deduction
export async function initializeDeck({
  user,
  opponent,
  stake,
  isBattle = false,
  tournamentId,
  gameType = 'NORMAL',
}: InitializeDeckParams) {
  // Fetch both users once by their UIDs
  const [userDoc, opponentDoc] = await Promise.all([
    User.findOne({ uid: user.uid }),
    User.findOne({ uid: opponent.uid }),
  ]);

  if (!userDoc || !opponentDoc) {
    throw new Error('User or opponent not found');
  }

  // Extract active themes for both players
  const userActiveTheme = getActiveTheme(userDoc);
  const opponentActiveTheme = getActiveTheme(opponentDoc);

  // Select the active theme for the game based on highest price weight
  const gameActiveTheme = selectActiveTheme(
    userActiveTheme,
    opponentActiveTheme,
  );

  // Create standard 52 + 2 Joker deck
  let tournament;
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

  // Deal 7 cards to each player normally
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
    const non7Index = deck.findIndex((card) => card.v !== 7);

    if (non7Index !== -1) {
      const non7Card = deck[non7Index];
      deck[non7Index] = cuttingCard;
      cuttingCard = non7Card;
    }
  }

  // Generate game ID
  const gameId = generateId();

  const startingPlayer = determineStartingPlayer(user, opponent);

  // Update the starting player's lastStartedGame timestamp
  if (startingPlayer === userDoc.uid) {
    userDoc.lastStartedGame = Date.now();
    await userDoc.save();
  } else {
    opponentDoc.lastStartedGame = Date.now();
    await opponentDoc.save();
  }

  // Fetch tournament if tournamentId is provided
  if (tournamentId) {
    tournament = await Tournament.findById(tournamentId);
  }

  // ============================================
  // ADDED: Get user's current tournament progress
  // ============================================
  let userCurrentTournamentProgress = null;
  
  if (gameType === 'TOURNAMENT' && tournamentId) {
    const userTournaments = await getUserTournaments(userDoc);
    userCurrentTournamentProgress = userTournaments.find(
      (t: any) => t.tournamentId === tournamentId
    );
    
    console.log(`\n=== USER TOURNAMENT PROGRESS ===`);
    console.log(`User: ${user.uid}`);
    console.log(`Tournament: ${tournamentId}`);
    console.log(`Progress:`, userCurrentTournamentProgress);
    console.log(`=================================\n`);
  }
  // ============================================
  // END ADDED
  // ============================================

  // IMPROVED TOURNAMENT STAKES DEDUCTION - Using getUserTournaments
  if (gameType === 'TOURNAMENT' && tournament && tournamentId) {
    const tournamentStake = stake.amount;
    const tournamentCharge = stake.charge || 0;
    
    console.log(`\n=== CHECKING TOURNAMENT STAKES DEDUCTION ===`);
    console.log(`Tournament: ${tournament.name} (ID: ${tournamentId})`);
    console.log(`Stake Amount: ${tournamentStake}, Charge: ${tournamentCharge}`);
    
    // Get comprehensive tournament progress for both players
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc),
      getUserTournaments(opponentDoc),
    ]);
    
    // Find specific tournament progress for this tournament
    const userTournamentProgress = userTournaments.find(
      (t: any) => t.tournamentId === tournamentId
    );
    
    const opponentTournamentProgress = opponentTournaments.find(
      (t: any) => t.tournamentId === tournamentId
    );
    
    // Deduct from user only if this is their first entry (levels.length === 0)
    if (shouldDeductTournamentStake(userTournamentProgress)) {
      const userTotalDeduction = tournamentStake + tournamentCharge;
      userDoc.balance -= userTotalDeduction;
      console.log(`✅ User ${userDoc.uid}: First entry - Deducted ${userTotalDeduction} (New Balance: ${userDoc.balance})`);
      await userDoc.save();
    } else {
      const levelsCount = userTournamentProgress?.levels?.length || 0;
      console.log(`ℹ️ User ${userDoc.uid}: Already has ${levelsCount} levels - No deduction`);
    }
    
    // Deduct from opponent only if this is their first entry (levels.length === 0)
    if (shouldDeductTournamentStake(opponentTournamentProgress)) {
      const opponentTotalDeduction = tournamentStake + tournamentCharge;
      opponentDoc.balance -= opponentTotalDeduction;
      console.log(`✅ Opponent ${opponentDoc.uid}: First entry - Deducted ${opponentTotalDeduction} (New Balance: ${opponentDoc.balance})`);
      await opponentDoc.save();
    } else {
      const levelsCount = opponentTournamentProgress?.levels?.length || 0;
      console.log(`ℹ️ Opponent ${opponentDoc.uid}: Already has ${levelsCount} levels - No deduction`);
    }
    
    console.log(`=== TOURNAMENT STAKES CHECK COMPLETED ===\n`);
  }

  // Match tournaments between players if not already in tournament mode
  let tournamentMatchResult: TournamentMatchResult | null = null;
  if (gameType !== 'TOURNAMENT') {
    // Fetch tournaments for both users
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc),
      getUserTournaments(opponentDoc),
    ]);

    // Add tournaments to user documents temporarily for matching
    const userDocWithTournaments = {
      ...userDoc.toObject(),
      tournaments: userTournaments,
    };
    const opponentDocWithTournaments = {
      ...opponentDoc.toObject(),
      tournaments: opponentTournaments,
    };

    tournamentMatchResult = await matchTournamentStakes(
      userDocWithTournaments,
      opponentDocWithTournaments,
      stake.amount,
    );
  }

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
        balance: userDoc.balance,
        ready: false,
        stake: stake,
        status: 'WAITING',
        activeTheme: userActiveTheme,
      },
      [opponent.uid]: {
        id: opponent.uid,
        uid: opponent.uid,
        hand: playerHands[opponent.uid],
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponentDoc.balance,
        ready: opponent.uid.match('ai_bot') ? true : false,
        stake: stake,
        status: 'WAITING',
        activeTheme: opponentActiveTheme,
      },
    },
    status: 'ACTIVE',
    userId: user.uid,
    currentTurn: startingPlayer,
    gameType,
    tournamentId,
    matchFormat: tournament?.matchFormat,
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
    activeTheme: gameActiveTheme,
    tournamentMatch: tournamentMatchResult,
    // ============================================
    // ADDED: Attach user's current tournament progress to game state
    // ============================================
    userTournamentProgress: userCurrentTournamentProgress,
    // ============================================
    // END ADDED
    // ============================================
  };

  console.log('Tournament Match Result:', tournamentMatchResult);

  return { gameState, tournamentMatchResult };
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
  if (playedCards.length === 0) {
    return {
      newDeck: [...currentDeck],
      shuffledPlayedCards: [],
    };
  }

  const shuffledPlayedCards = shuffleArray([...playedCards]);
  const newDeck = [...shuffledPlayedCards, ...currentDeck];

  return {
    newDeck,
    shuffledPlayedCards,
  };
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