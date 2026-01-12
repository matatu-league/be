// @ts-nocheck
import Tournament from '@common/models/Tournament';
import User, { determineStartingPlayer, UserType } from '@common/models/User';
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
  tournamentMatchResult: TournamentMatchResult | null;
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

/**
 * Safely converts a MongoDB ObjectId or string to a string.
 */
const safeId = (id: any): string => (id ? id.toString() : '');

/**
 * Cleans up invalid tournament progress entries.
 */
async function cleanupInvalidTournamentProgress(user: any): Promise<any> {
  if (!user.tournamentProgress?.length) {
    return user;
  }

  const validProgress = user.tournamentProgress.filter(
    (progress: any) => progress.tournamentId != null,
  );

  if (validProgress.length !== user.tournamentProgress.length) {
    user.tournamentProgress = validProgress;
    await user.save();
  }

  return user;
}

/**
 * Retrieves tournaments a user is participating in.
 */
async function getUserTournaments(user: any): Promise<any[]> {
  try {
    const cleanedUser = await cleanupInvalidTournamentProgress(user);

    // Use findById for cleaner syntax
    const userWithTournaments = await User.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );

    if (!userWithTournaments?.tournamentProgress) {
      return [];
    }

    return userWithTournaments.tournamentProgress
      .filter((progress: any) => progress.tournamentId)
      .map((progress: any) => {
        const tournament = progress.tournamentId;
        return {
          grandPrize: tournament.grandPrize,
          _id: safeId(tournament._id),
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: progress.levels || [],
          levelNames: tournament.levelNames || [],
          tournamentCount: tournament.levels,
          matchFormat: tournament.matchFormat || 3,
          stake: tournament.stake,
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          tournamentId: safeId(tournament._id),
          // Adding explicit userProgress object for compatibility if needed
          userProgress: {
            currentLevel: progress.currentLevel,
            opponentsPlayed: progress.opponentsPlayed,
            status: progress.status,
            lastUpdated: progress.lastUpdated,
            levels: progress.levels || [],
          },
        };
      });
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
}

/**
 * Checks if a tournament is fully completed for a user.
 */
export function isTournamentCompleted(userTournament: any): boolean {
  if (!userTournament?.levels) return false;

  const { levels, tournamentCount, matchFormat } = userTournament;

  if (levels.length !== tournamentCount) return false;

  const lastLevel = levels[levels.length - 1];
  if (!lastLevel?.scores) return false;

  const scores = Object.values(lastLevel.scores) as number[];
  const requiredWins = Math.ceil(matchFormat / 2);

  return scores.some((score) => score >= requiredWins);
}

/**
 * Determines if stake should be deducted (only on first entry).
 */
function shouldDeductTournamentStake(userTournament: any): boolean {
  return !userTournament?.levels || userTournament.levels.length === 0;
}

/**
 * Helper to process and save stake deduction for a single player.
 */
async function processPlayerTournamentStake(
  playerDoc: any,
  tournamentProgress: any,
  stakeAmount: number,
  charge: number,
  role: 'User' | 'Opponent',
) {
  const playerId = safeId(playerDoc._id);

  if (shouldDeductTournamentStake(tournamentProgress)) {
    const totalDeduction = stakeAmount + charge;
    playerDoc.balance -= totalDeduction;
    await playerDoc.save();
    console.log(
      `✅ ${role} ${playerId}: First entry - Deducted ${totalDeduction} (New Balance: ${playerDoc.balance})`,
    );
  } else {
    const levelsCount = tournamentProgress?.levels?.length || 0;
    console.log(
      `ℹ️ ${role} ${playerId}: Already has ${levelsCount} levels - No deduction`,
    );
  }
}

function getEligibleTournamentStakes(currentStake: number): number[] {
  switch (currentStake) {
    case 25:
      return [1000];
    case 200:
      return [1000, 2000];
    case 500:
      return [2000, 5000, 10000];
    case 1000:
      return [5000, 10000];
    default:
      return [];
  }
}

function generateId(): string {
  return new ObjectId().toString();
}

function hasEnoughBalance(
  playerBalance: number,
  stake: number,
  charge: number = 0,
): boolean {
  const total = stake + charge;
  const sufficient = playerBalance >= total;
  return sufficient;
}

function findBestTournamentMatch(
  player: any,
  currentStake: number,
  excludeGlobalChampionship: boolean = true,
): any | null {
  if (player.isAI) return null;

  const playerId = safeId(player._id);

  if (!player.tournaments?.length) {
    return null;
  }

  const eligibleStakes = getEligibleTournamentStakes(currentStake);
  if (!eligibleStakes.length) {
    return null;
  }

  const eligibleTournaments = player.tournaments.filter((t: any) => {
    if (excludeGlobalChampionship && t.name === 'Global Championship')
      return false;
    const isEligible = eligibleStakes.includes(t.stake?.amount || 0);
    return isEligible;
  });

  if (!eligibleTournaments.length) return null;

  // Sort by stake amount descending
  eligibleTournaments.sort(
    (a: any, b: any) => (b.stake?.amount || 0) - (a.stake?.amount || 0),
  );

  const bestMatch = eligibleTournaments[0];
  console.log(
    'Best match found:',
    bestMatch.name,
    'with stake:',
    bestMatch.stake?.amount,
  );

  return bestMatch;
}

export function matchTournamentStakes(
  userDoc: any,
  opponentDoc: any,
  currentStake: number,
): TournamentMatchResult {
  const userIsAI = userDoc.isAI;
  const opponentIsAI = opponentDoc.isAI;

  const noMatch: TournamentMatchResult = {
    shouldRequestTournament: false,
    requestingPlayer: null,
    targetPlayer: null,
    matchedTournament: null,
  };

  if (userIsAI) return noMatch; // AI users can't start tournaments

  const userHasTournaments = userDoc.tournaments?.some(
    (t: any) => t.name !== 'Global Championship',
  );
  const opponentHasTournaments = opponentDoc.tournaments?.some(
    (t: any) => t.name !== 'Global Championship',
  );

  if (!userHasTournaments && !opponentHasTournaments) return noMatch;

  const userBestMatch = findBestTournamentMatch(userDoc, currentStake);
  const opponentBestMatch = findBestTournamentMatch(opponentDoc, currentStake);

  const uStake = userBestMatch?.stake?.amount || 0;
  const uCharge = userBestMatch?.stake?.charge || 0;
  const oStake = opponentBestMatch?.stake?.amount || 0;
  const oCharge = opponentBestMatch?.stake?.charge || 0;

  const uAffordsSelf = hasEnoughBalance(userDoc.balance, uStake, uCharge);
  const oAffordsSelf =
    oStake > 0 && hasEnoughBalance(opponentDoc.balance, oStake, oCharge);

  let result: Partial<TournamentMatchResult> = {};
  const userIdStr = safeId(userDoc._id);
  const opponentIdStr = safeId(opponentDoc._id);

  // Logic to determine match
  if (opponentIsAI) {
    // Only user can request against AI
    if (
      uStake > 0 &&
      uAffordsSelf &&
      hasEnoughBalance(opponentDoc.balance, uStake, uCharge)
    ) {
      result = {
        requestingPlayer: userIdStr,
        targetPlayer: opponentIdStr,
        matchedTournament: userBestMatch,
      };
    }
  } else {
    // Both Human
    if (uStake > 0 && oStake > 0) {
      // Prioritize higher stake if both affordable
      if (uAffordsSelf && oAffordsSelf) {
        if (uStake >= oStake) {
          if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
            result = {
              requestingPlayer: userIdStr,
              targetPlayer: opponentIdStr,
              matchedTournament: userBestMatch,
            };
          }
        } else {
          if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
            result = {
              requestingPlayer: opponentIdStr,
              targetPlayer: userIdStr,
              matchedTournament: opponentBestMatch,
            };
          }
        }
      } else if (uAffordsSelf) {
        if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
          result = {
            requestingPlayer: userIdStr,
            targetPlayer: opponentIdStr,
            matchedTournament: userBestMatch,
          };
        }
      } else if (oAffordsSelf) {
        if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
          result = {
            requestingPlayer: opponentIdStr,
            targetPlayer: userIdStr,
            matchedTournament: opponentBestMatch,
          };
        }
      }
    } else if (uStake > 0 && uAffordsSelf) {
      if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
        result = {
          requestingPlayer: userIdStr,
          targetPlayer: opponentIdStr,
          matchedTournament: userBestMatch,
        };
      }
    } else if (oStake > 0 && oAffordsSelf) {
      if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
        result = {
          requestingPlayer: opponentIdStr,
          targetPlayer: userIdStr,
          matchedTournament: opponentBestMatch,
        };
      }
    }
  }

  // Final Safety Check
  if (!result.matchedTournament) return noMatch;

  const requesterIsAI =
    (result.requestingPlayer === userIdStr && userDoc.isAI) ||
    (result.requestingPlayer === opponentIdStr && opponentDoc.isAI);

  if (requesterIsAI) {
    console.error('SECURITY VIOLATION: AI player set as tournament requester');
    return noMatch;
  }

  return {
    shouldRequestTournament: true,
    requestingPlayer: result.requestingPlayer!,
    targetPlayer: result.targetPlayer!,
    matchedTournament: result.matchedTournament,
  };
}

function getActiveTheme(userDoc: any): any {
  const activeTheme = userDoc.themes?.find(
    (theme: any) => theme.active === true,
  );
  return activeTheme
    ? {
        id: activeTheme.id,
        price: activeTheme.price || 0,
        name: activeTheme.name,
      }
    : {
        id: 'default',
        price: 0,
        name: 'Default',
      };
}

function selectActiveTheme(userTheme: any, opponentTheme: any): any {
  const uPrice = userTheme?.price || 0;
  const oPrice = opponentTheme?.price || 0;
  return uPrice >= oPrice ? userTheme : opponentTheme;
}

// ============================================
// MAIN FUNCTION
// ============================================
export async function initializeDeck({
  user,
  opponent,
  stake,
  isBattle = false,
  tournamentId,
  gameType = 'NORMAL',
}: InitializeDeckParams) {
  // Use findById for both users
  const [userDoc, opponentDoc] = await Promise.all([
    User.findById(user._id),
    User.findById(opponent._id),
  ]);

  if (!userDoc || !opponentDoc) {
    throw new Error('User or opponent not found');
  }

  const userActiveTheme = getActiveTheme(userDoc);
  const opponentActiveTheme = getActiveTheme(opponentDoc);
  const gameActiveTheme = selectActiveTheme(
    userActiveTheme,
    opponentActiveTheme,
  );

  // Deck Creation
  let deck: CardType[] = SUITS.flatMap((s) => VALUES.map((v) => ({ v, s })));
  deck.push(...JOKERS);
  deck = shuffleArray([...deck]);

  // Deal Cards
  const userHand: CardType[] = [];
  const opponentHand: CardType[] = [];

  for (let i = 0; i < 7; i++) {
    userHand.push(deck.shift()!);
    opponentHand.push(deck.shift()!);
  }

  // Cutting Card Logic
  let cuttingCard = deck.pop()!;
  if (cuttingCard.v === 7 && deck.length > 0) {
    const swapIndex = deck.findIndex((c) => c.v !== 7);
    if (swapIndex !== -1) {
      [deck[swapIndex], cuttingCard] = [cuttingCard, deck[swapIndex]];
    }
  }

  const gameId = generateId();

  const startingPlayer = determineStartingPlayer(
    userDoc.toObject() as unknown as UserType,
    opponentDoc.toObject() as unknown as UserType,
  );

  // Update starting player timestamp
  if (startingPlayer === safeId(userDoc._id)) {
    userDoc.lastStartedGame = Date.now();
    await userDoc.save();
  } else {
    opponentDoc.lastStartedGame = Date.now();
    await opponentDoc.save();
  }

  let tournament;
  let userCurrentTournamentProgress = null;
  let isTournamentContinuation = false;

  // Handle Tournament Specifics
  if (tournamentId) {
    tournament = await Tournament.findById(tournamentId);
  }

  if (gameType === 'TOURNAMENT' && tournamentId) {
    // Fetch detailed tournament info for both
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc),
      getUserTournaments(opponentDoc),
    ]);

    userCurrentTournamentProgress = userTournaments.find(
      (t: any) => t.tournamentId === tournamentId,
    );
    const opponentTournamentProgress = opponentTournaments.find(
      (t: any) => t.tournamentId === tournamentId,
    );

    // Check if this is a continuation (already has levels) or a new entry (stake deduction required)
    if (userCurrentTournamentProgress) {
      isTournamentContinuation = !shouldDeductTournamentStake(
        userCurrentTournamentProgress,
      );
    }

    console.log(`\n=== PROCESS TOURNAMENT STAKES ===`);

    // Process User Stake
    await processPlayerTournamentStake(
      userDoc,
      userCurrentTournamentProgress,
      stake.amount,
      stake.charge || 0,
      'User',
    );

    // Process Opponent Stake
    await processPlayerTournamentStake(
      opponentDoc,
      opponentTournamentProgress,
      stake.amount,
      stake.charge || 0,
      'Opponent',
    );

    console.log(`=== TOURNAMENT STAKES COMPLETED ===\n`);
  }

  // Match Tournaments (if not already in one)
  let tournamentMatchResult: TournamentMatchResult | null = null;
  if (gameType !== 'TOURNAMENT') {
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc),
      getUserTournaments(opponentDoc),
    ]);

    tournamentMatchResult = matchTournamentStakes(
      { ...userDoc.toObject(), tournaments: userTournaments },
      { ...opponentDoc.toObject(), tournaments: opponentTournaments },
      stake.amount,
    );
  }

  // Construct Game State
  const gameState: GameState = {
    gameId,
    players: {
      [safeId(user._id)]: {
        id: safeId(user._id),
        _id: safeId(user._id),
        hand: userHand,
        username: user.username,
        avatar: user.avatar,
        balance: userDoc.balance,
        ready: false,
        isAI: userDoc.isAI,
        stake: stake,
        status: 'WAITING',
        activeTheme: userActiveTheme,
      },
      [safeId(opponent._id)]: {
        id: safeId(opponent._id),
        _id: safeId(opponent._id),
        hand: opponentHand,
        username: opponent.username,
        avatar: opponent.avatar,
        balance: opponentDoc.balance,
        ready: opponentDoc.isAI,
        isAI: opponentDoc.isAI,
        stake: stake,
        status: 'WAITING',
        activeTheme: opponentActiveTheme,
      },
    },
    status: 'ACTIVE',
    userId: safeId(user._id),
    currentTurn: startingPlayer,
    gameType,
    tournamentId,
    isTournamentContinuation, // Added flag here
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
  };

  return { gameState, tournamentMatchResult };
}

export const getPenaltyDrawCount = (cardValue?: number): number => {
  switch (cardValue) {
    case 2:
      return 2;
    case 3:
      return 3;
    case 50:
      return 5;
    default:
      return 0;
  }
};

export function reshufflePlayedCards(
  currentDeck: CardType[],
  playedCards: CardType[],
): ReshuffleResult {
  if (playedCards.length === 0) {
    return { newDeck: [...currentDeck], shuffledPlayedCards: [] };
  }

  const shuffledPlayedCards = shuffleArray([...playedCards]);
  return {
    newDeck: [...shuffledPlayedCards, ...currentDeck],
    shuffledPlayedCards,
  };
}

function shuffleArray(array: CardType[]): CardType[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}
