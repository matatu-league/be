// @ts-nocheck
import { Model } from 'mongoose';
import {
  CardType,
  Suit,
  GameState,
  PlayerState,
  PlayerInfo,
  GameStake,
} from '../websocket/types';
import { ObjectId } from 'mongodb';

// ✅ Define Interface for Injected Models
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  Theme: Model<any>; // ✅ Added Theme Model
}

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
  models: GameModels;
}

export interface TournamentMatchResult {
  shouldRequestTournament: boolean;
  requestingPlayer: string | null;
  targetPlayer: string | null;
  matchedTournament: any | null;
}

const safeId = (id: any): string => (id ? id.toString() : '');

// ------------------------------------------------------------------
// 🎴 WHOT DECK CONFIGURATION
// ------------------------------------------------------------------
const WHOT_CONFIG = {
  C: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  T: [1, 2, 3, 4, 5, 7, 8, 10, 11, 12, 13, 14],
  X: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  S: [1, 2, 3, 5, 7, 10, 11, 13, 14],
  R: [1, 2, 3, 4, 5, 7, 8],
  W: [20, 20, 20, 20, 20] 
};

function generateWhotDeck(): CardType[] {
  const deck: CardType[] = [];
  for (const [shape, values] of Object.entries(WHOT_CONFIG)) {
    for (const value of values) {
      deck.push({ v: value, s: shape as any });
    }
  }
  return shuffleArray(deck);
}

// ------------------------------------------------------------------
// HELPERS
// ------------------------------------------------------------------

async function cleanupInvalidTournamentProgress(user: any): Promise<any> {
  if (!user.tournamentProgress?.length) return user;

  const validProgress = user.tournamentProgress.filter(
    (progress: any) => progress.tournamentId != null,
  );

  if (validProgress.length !== user.tournamentProgress.length) {
    user.tournamentProgress = validProgress;
    if (typeof user.save === 'function') {
        await user.save();
    }
  }
  return user;
}

async function getUserTournaments(user: any, UserModel: Model<any>): Promise<any[]> {
  try {
    const cleanedUser = await cleanupInvalidTournamentProgress(user);

    const userWithTournaments = await UserModel.findById(cleanedUser._id).populate(
      'tournamentProgress.tournamentId',
      'name type levels grandPrize status allowedUsers matchFormat stake levelNames',
    );

    if (!userWithTournaments?.tournamentProgress) return [];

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

function shouldDeductTournamentStake(userTournament: any): boolean {
  return !userTournament?.levels || userTournament.levels.length === 0;
}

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
    case 25: return [1000];
    case 200: return [1000, 2000];
    case 500: return [2000, 5000, 10000];
    case 1000: return [5000, 10000];
    default: return [];
  }
}

function generateId(): string {
  return new ObjectId().toString();
}

function hasEnoughBalance(playerBalance: number, stake: number, charge: number = 0): boolean {
  const total = stake + charge;
  return playerBalance >= total;
}

function findBestTournamentMatch(
  player: any,
  currentStake: number,
  excludeGlobalChampionship: boolean = true,
): any | null {
  if (player.isAI) return null;
  if (!player.tournaments?.length) return null;

  const eligibleStakes = getEligibleTournamentStakes(currentStake);
  if (!eligibleStakes.length) return null;

  const eligibleTournaments = player.tournaments.filter((t: any) => {
    if (excludeGlobalChampionship && t.name === 'Global Championship') return false;
    return eligibleStakes.includes(t.stake?.amount || 0);
  });

  if (!eligibleTournaments.length) return null;

  eligibleTournaments.sort(
    (a: any, b: any) => (b.stake?.amount || 0) - (a.stake?.amount || 0),
  );

  return eligibleTournaments[0];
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

  if (userIsAI) return noMatch;

  const userHasTournaments = userDoc.tournaments?.some((t: any) => t.name !== 'Global Championship');
  const opponentHasTournaments = opponentDoc.tournaments?.some((t: any) => t.name !== 'Global Championship');

  if (!userHasTournaments && !opponentHasTournaments) return noMatch;

  const userBestMatch = findBestTournamentMatch(userDoc, currentStake);
  const opponentBestMatch = findBestTournamentMatch(opponentDoc, currentStake);

  const uStake = userBestMatch?.stake?.amount || 0;
  const uCharge = userBestMatch?.stake?.charge || 0;
  const oStake = opponentBestMatch?.stake?.amount || 0;
  const oCharge = opponentBestMatch?.stake?.charge || 0;

  const uAffordsSelf = hasEnoughBalance(userDoc.balance, uStake, uCharge);
  const oAffordsSelf = oStake > 0 && hasEnoughBalance(opponentDoc.balance, oStake, oCharge);

  let result: Partial<TournamentMatchResult> = {};
  const userIdStr = safeId(userDoc._id);
  const opponentIdStr = safeId(opponentDoc._id);

  if (opponentIsAI) {
    if (uStake > 0 && uAffordsSelf && hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
      result = { requestingPlayer: userIdStr, targetPlayer: opponentIdStr, matchedTournament: userBestMatch };
    }
  } else {
    // Human vs Human Logic
    if (uStake > 0 && oStake > 0) {
      if (uAffordsSelf && oAffordsSelf) {
        if (uStake >= oStake) {
          if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
            result = { requestingPlayer: userIdStr, targetPlayer: opponentIdStr, matchedTournament: userBestMatch };
          }
        } else {
          if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
            result = { requestingPlayer: opponentIdStr, targetPlayer: userIdStr, matchedTournament: opponentBestMatch };
          }
        }
      } else if (uAffordsSelf) {
        if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
          result = { requestingPlayer: userIdStr, targetPlayer: opponentIdStr, matchedTournament: userBestMatch };
        }
      } else if (oAffordsSelf) {
        if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
          result = { requestingPlayer: opponentIdStr, targetPlayer: userIdStr, matchedTournament: opponentBestMatch };
        }
      }
    } else if (uStake > 0 && uAffordsSelf) {
      if (hasEnoughBalance(opponentDoc.balance, uStake, uCharge)) {
        result = { requestingPlayer: userIdStr, targetPlayer: opponentIdStr, matchedTournament: userBestMatch };
      }
    } else if (oStake > 0 && oAffordsSelf) {
      if (hasEnoughBalance(userDoc.balance, oStake, oCharge)) {
        result = { requestingPlayer: opponentIdStr, targetPlayer: userIdStr, matchedTournament: opponentBestMatch };
      }
    }
  }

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

// ------------------------------------------------------------------
// 🎨 THEME HELPERS
// ------------------------------------------------------------------

/**
 * Resolves the theme object by comparing price.
 * Highest price theme wins.
 */
function selectActiveTheme(userTheme: any, opponentTheme: any): any {
  const uPrice = userTheme?.price || 0;
  const oPrice = opponentTheme?.price || 0;
  return uPrice >= oPrice ? userTheme : opponentTheme;
}

// ------------------------------------------------------------------
// MAIN FUNCTION (Updated)
// ------------------------------------------------------------------
export async function initializeDeck({
  user,
  opponent,
  stake,
  isBattle = false,
  tournamentId,
  gameType = 'NORMAL',
  models
}: InitializeDeckParams) {
  
  // ✅ 1. Destructure all needed models
  const { User, Tournament, Theme } = models;

  // ✅ 2. Fetch User Docs
  const [userDoc, opponentDoc] = await Promise.all([
    User.findById(user._id),
    User.findById(opponent._id),
  ]);

  if (!userDoc || !opponentDoc) {
    throw new Error('User or opponent not found');
  }

  // ✅ 3. Theme Resolution Logic
  // Get active Theme IDs from User docs (default to 'default' if not set)
  const userThemeId = userDoc.activeThemeId || 'default';
  const opponentThemeId = opponentDoc.activeThemeId || 'default';

  // Fetch only the relevant themes from the DB
  const relevantThemes = await Theme.find({ 
    id: { $in: [userThemeId, opponentThemeId] } 
  }).lean();

  const getThemeData = (id: string) => {
    const found = relevantThemes.find((t: any) => t.id === id);
    if (found) {
      return { id: found.id, price: found.price || 0, name: found.name };
    }
    return { id: 'default', price: 0, name: 'Default' }; // Fallback
  };

  const userActiveTheme = getThemeData(userThemeId);
  const opponentActiveTheme = getThemeData(opponentThemeId);
  const gameActiveTheme = selectActiveTheme(userActiveTheme, opponentActiveTheme);

  // ----------------------------------------------------------

  const determineStarter = (u: any, o: any) => {
      const uStart = u.lastStartedGame || 0;
      const oStart = o.lastStartedGame || 0;
      return uStart <= oStart ? safeId(u._id) : safeId(o._id);
  };

  // ⚡️ GENERATE WHOT DECK ⚡️
  let deck: CardType[] = generateWhotDeck();

  // Deal Cards: Updated to 7 cards
  const DEAL_COUNT = 7; 
  const userHand: CardType[] = [];
  const opponentHand: CardType[] = [];

  for (let i = 0; i < DEAL_COUNT; i++) {
    userHand.push(deck.shift()!);
    opponentHand.push(deck.shift()!);
  }

  // Draw Initial Top Card
  let cuttingCard = deck.pop()!;
  
  // ✅ WHOT RULE: Start card cannot be a special Power Card
  const POWER_CARD_VALUES = [1, 2, 5, 8, 14, 20];
  
  if (POWER_CARD_VALUES.includes(cuttingCard.v) && deck.length > 0) {
    const swapIndex = deck.findIndex((c) => !POWER_CARD_VALUES.includes(c.v));
    if (swapIndex !== -1) {
      [deck[swapIndex], cuttingCard] = [cuttingCard, deck[swapIndex]];
    }
  }

  const gameId = generateId();
  const startingPlayer = determineStarter(userDoc, opponentDoc);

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

  if (tournamentId) {
    tournament = await Tournament.findById(tournamentId);
  }

  if (gameType === 'TOURNAMENT' && tournamentId) {
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc, User),
      getUserTournaments(opponentDoc, User),
    ]);

    userCurrentTournamentProgress = userTournaments.find((t: any) => t.tournamentId === tournamentId);
    const opponentTournamentProgress = opponentTournaments.find((t: any) => t.tournamentId === tournamentId);

    if (userCurrentTournamentProgress) {
      isTournamentContinuation = !shouldDeductTournamentStake(userCurrentTournamentProgress);
    }

    console.log(`\n=== PROCESS TOURNAMENT STAKES ===`);
    await processPlayerTournamentStake(userDoc, userCurrentTournamentProgress, stake.amount, stake.charge || 0, 'User');
    await processPlayerTournamentStake(opponentDoc, opponentTournamentProgress, stake.amount, stake.charge || 0, 'Opponent');
    console.log(`=== TOURNAMENT STAKES COMPLETED ===\n`);
  }

  let tournamentMatchResult: TournamentMatchResult | null = null;
  if (gameType !== 'TOURNAMENT') {
    const [userTournaments, opponentTournaments] = await Promise.all([
      getUserTournaments(userDoc, User),
      getUserTournaments(opponentDoc, User),
    ]);

    tournamentMatchResult = matchTournamentStakes(
      { ...userDoc.toObject(), tournaments: userTournaments },
      { ...opponentDoc.toObject(), tournaments: opponentTournaments },
      stake.amount,
    );
  }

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
        activeTheme: userActiveTheme, // ✅ Assigned Resolved Theme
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
        activeTheme: opponentActiveTheme, // ✅ Assigned Resolved Theme
      },
    },
    status: 'ACTIVE',
    userId: safeId(user._id),
    currentTurn: startingPlayer,
    gameType,
    tournamentId,
    isTournamentContinuation,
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
    activeTheme: gameActiveTheme, // ✅ Assigned Game Theme (Highest Price)
    tournamentMatch: tournamentMatchResult,
  };

  return { gameState, tournamentMatchResult };
}

// 🎴 WHOT PENALTY RULES
export const getPenaltyDrawCount = (cardValue?: number): number => {
  switch (cardValue) {
    case 2: return 2; 
    case 14: return 1; 
    default: return 0;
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