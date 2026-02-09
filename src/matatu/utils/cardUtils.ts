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
import { clients } from '../websocket/state'; 

// ✅ Define Interface for Injected Models
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  Theme: Model<any>;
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
  skipWalletCharge?: boolean;
}

export interface TournamentMatchResult {
  shouldRequestTournament: boolean;
  requestingPlayer: string | null;
  targetPlayer: string | null;
  matchedTournament: any | null;
}

// ✅ Track wallet changes for rollback
interface WalletChange {
  userId: string;
  amount: number;
  userDoc: any;
}

// Constants
const SUITS: Suit[] = [Suit.Hearts, Suit.Diamonds, Suit.Clubs, Suit.Spades];
const VALUES: number[] = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15]; 
const JOKERS: CardType[] = [
  { v: 50, s: Suit.Black },
  { v: 50, s: Suit.Red },
];

const safeId = (id: any): string => (id ? id.toString() : '');

// ------------------------------------------------------------------
// VALIDATION HELPERS
// ------------------------------------------------------------------

/**
 * ✅ Validate user document has required fields
 */
function validateUserDocument(user: any, label: string): void {
  if (!user) {
    throw new Error(`${label} document is null or undefined`);
  }
  if (!user._id) {
    throw new Error(`${label} missing _id`);
  }
  if (user.balance === undefined || user.balance === null) {
    throw new Error(`${label} missing balance field`);
  }
}

/**
 * ✅ Validate stake object
 */
function validateStake(stake: GameStake): void {
  if (!stake) {
    throw new Error('Stake object is required');
  }
  if (typeof stake.amount !== 'number' || stake.amount < 0) {
    throw new Error('Invalid stake amount');
  }
  if (stake.charge !== undefined && (typeof stake.charge !== 'number' || stake.charge < 0)) {
    throw new Error('Invalid stake charge');
  }
}

// ------------------------------------------------------------------
// DATABASE HELPERS
// ------------------------------------------------------------------

async function cleanupInvalidTournamentProgress(user: any): Promise<any> {
  if (!user.tournamentProgress?.length) {
    return user;
  }

  const validProgress = user.tournamentProgress.filter(
    (progress: any) => progress.tournamentId != null,
  );

  if (validProgress.length !== user.tournamentProgress.length) {
    user.tournamentProgress = validProgress;
    if (typeof user.save === 'function') {
      try {
        await user.save();
      } catch (err) {
        console.error('⚠️ Failed to save cleaned tournament progress:', err);
        // Non-fatal - continue with cleaned data in memory
      }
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

// ------------------------------------------------------------------
// TOURNAMENT LOGIC
// ------------------------------------------------------------------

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

/**
 * ✅ IMPROVED: Process tournament stake with better error handling and tracking
 */
async function processPlayerTournamentStake(
  playerDoc: any,
  tournamentProgress: any,
  stakeAmount: number,
  charge: number,
  role: 'User' | 'Opponent',
  skipWalletCharge: boolean = false,
): Promise<WalletChange | null> {
  const playerId = safeId(playerDoc._id);

  if (skipWalletCharge) {
    console.log(`💰 ${role} ${playerId}: Skipping wallet charge (Tournament Continuation)`);
    return null;
  }

  if (!shouldDeductTournamentStake(tournamentProgress)) {
    console.log(`ℹ️ ${role} ${playerId}: Already has levels - No deduction`);
    return null;
  }

  const totalDeduction = stakeAmount + charge;
  const previousBalance = playerDoc.balance;
  
  // ✅ VALIDATION: Ensure sufficient balance before deduction
  if (playerDoc.balance < totalDeduction) {
    throw new Error(`${role} ${playerId}: Insufficient balance for tournament stake. Required: ${totalDeduction}, Available: ${playerDoc.balance}`);
  }
  
  playerDoc.balance -= totalDeduction;
  
  try {
    await playerDoc.save();
    console.log(`💰 ${role} ${playerId}: Deducted ${totalDeduction} (First game of level) - Balance: ${previousBalance} → ${playerDoc.balance}`);
    
    // ✅ Return change info for potential rollback
    return {
      userId: playerId,
      amount: totalDeduction,
      userDoc: playerDoc,
    };
  } catch (err) {
    // ✅ Rollback in-memory change if save fails
    playerDoc.balance = previousBalance;
    console.error(`❌ ${role} ${playerId}: Failed to save balance deduction`, err);
    throw new Error(`Failed to deduct tournament stake for ${role}`);
  }
}

/**
 * ✅ ROLLBACK: Restore wallet balances if game creation fails
 */
async function rollbackWalletChanges(changes: WalletChange[]): Promise<void> {
  console.log(`[ROLLBACK] 🔄 Rolling back ${changes.length} wallet changes`);
  
  const rollbackPromises = changes.map(async (change) => {
    try {
      change.userDoc.balance += change.amount;
      await change.userDoc.save();
      console.log(`[ROLLBACK] ✅ Restored ${change.amount} to user ${change.userId}`);
    } catch (err) {
      console.error(`[ROLLBACK] ❌ Failed to rollback for user ${change.userId}:`, err);
      // Log critical error but continue with other rollbacks
    }
  });
  
  await Promise.allSettled(rollbackPromises);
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

function selectWinningTheme(userTheme: any, opponentTheme: any): any {
  const uPrice = userTheme?.price || 0;
  const oPrice = opponentTheme?.price || 0;
  return uPrice >= oPrice ? userTheme : opponentTheme;
}

/**
 * ✅ UPDATE CLIENT STATE
 * Links players to the game in the client state map
 */
function updateClientGameState(
  userId: string,
  opponentId: string,
  gameId: string,
  stake: GameStake,
  isUserAI: boolean,
  isOpponentAI: boolean,
): void {
  // ✅ Only update User if NOT AI
  if (!isUserAI) {
    const userClient = clients.get(userId);
    if (userClient) {
      userClient.inGameWith = opponentId;
      userClient.gameId = gameId;
      userClient.activeStake = stake;
      console.log(`[CLIENT_STATE] 🔗 Linked ${userClient.username} to game ${gameId} vs ${opponentId}`);
    } else {
      console.warn(`[CLIENT_STATE] ⚠️ User ${userId} not found in clients map`);
    }
  }

  // ✅ Only update Opponent if NOT AI
  if (!isOpponentAI) {
    const opponentClient = clients.get(opponentId);
    if (opponentClient) {
      opponentClient.inGameWith = userId;
      opponentClient.gameId = gameId;
      opponentClient.activeStake = stake;
      console.log(`[CLIENT_STATE] 🔗 Linked ${opponentClient.username} to game ${gameId} vs ${userId}`);
    } else {
      console.warn(`[CLIENT_STATE] ⚠️ Opponent ${opponentId} not found in clients map`);
    }
  }
}

/**
 * ✅ CLEANUP CLIENT STATE
 * Removes game linkage from client state (used during rollback)
 */
function cleanupClientGameState(userId: string, opponentId: string): void {
  const userClient = clients.get(userId);
  if (userClient) {
    userClient.inGameWith = undefined;
    userClient.gameId = undefined;
    userClient.activeStake = undefined;
    console.log(`[CLIENT_STATE] 🧹 Cleaned state for user ${userId}`);
  }

  const opponentClient = clients.get(opponentId);
  if (opponentClient) {
    opponentClient.inGameWith = undefined;
    opponentClient.gameId = undefined;
    opponentClient.activeStake = undefined;
    console.log(`[CLIENT_STATE] 🧹 Cleaned state for opponent ${opponentId}`);
  }
}

// ------------------------------------------------------------------
// MAIN FUNCTION (IMPROVED WITH COMPREHENSIVE ERROR HANDLING)
// ------------------------------------------------------------------
export async function initializeDeck({
  user,
  opponent,
  stake,
  isBattle = false,
  tournamentId,
  gameType = 'NORMAL',
  models,
  skipWalletCharge = false,
}: InitializeDeckParams): Promise<GameInitializationResult> {
  
  const { User, Tournament, Theme } = models;
  
  // ✅ Track wallet changes for potential rollback
  const walletChanges: WalletChange[] = [];

  try {
    // ==========================================
    // 1. INPUT VALIDATION
    // ==========================================
    if (!user || !opponent) {
      throw new Error('User and opponent are required');
    }
    
    if (!models || !User || !Tournament || !Theme) {
      throw new Error('Database models are required');
    }
    
    validateStake(stake);

    // ==========================================
    // 2. FETCH USER DOCUMENTS
    // ==========================================
    const [userDoc, opponentDoc] = await Promise.all([
      User.findById(user._id),
      User.findById(opponent._id),
    ]);

    if (!userDoc || !opponentDoc) {
      throw new Error('User or opponent not found in database');
    }

    validateUserDocument(userDoc, 'User');
    validateUserDocument(opponentDoc, 'Opponent');

    const userIdStr = safeId(userDoc._id);
    const opponentIdStr = safeId(opponentDoc._id);

    // ==========================================
    // 3. THEME RESOLUTION
    // ==========================================
    const userThemeId = userDoc.activeThemeId || 'default';
    const opponentThemeId = opponentDoc.activeThemeId || 'default';

    const relevantThemes = await Theme.find({ 
      id: { $in: [userThemeId, opponentThemeId] } 
    }).lean();

    const getThemeData = (id: string) => {
      const found = relevantThemes.find((t: any) => t.id === id);
      if (found) {
        return { 
          id: found.id, 
          price: found.price || 0, 
          name: found.name 
        };
      }
      return { id: 'default', price: 0, name: 'Default' };
    };

    const userActiveTheme = getThemeData(userThemeId);
    const opponentActiveTheme = getThemeData(opponentThemeId);
    
    // 🔥 Winner takes the board visual
    const gameActiveTheme = selectWinningTheme(userActiveTheme, opponentActiveTheme);

    // ==========================================
    // 4. DETERMINE STARTER
    // ==========================================
    const determineStarter = (u: any, o: any) => {
      const uStart = u.lastStartedGame || 0;
      const oStart = o.lastStartedGame || 0;
      return uStart <= oStart ? safeId(u._id) : safeId(o._id);
    };

    const startingPlayer = determineStarter(userDoc, opponentDoc);

    // ==========================================
    // 5. GENERATE DECK AND HANDS
    // ==========================================
    let deck: CardType[] = SUITS.flatMap((s) => VALUES.map((v) => ({ v, s })));
    deck.push(...JOKERS);
    deck = shuffleArray([...deck]);

    const userHand: CardType[] = [];
    const opponentHand: CardType[] = [];

    for (let i = 0; i < 7; i++) {
      if (deck.length === 0) {
        throw new Error('Insufficient cards in deck');
      }
      userHand.push(deck.shift()!);
      opponentHand.push(deck.shift()!);
    }

    let cuttingCard = deck.pop();
    if (!cuttingCard) {
      throw new Error('No cutting card available');
    }
    
    // Ensure cutting card isn't 7
    if (cuttingCard.v === 7 && deck.length > 0) {
      const swapIndex = deck.findIndex((c) => c.v !== 7);
      if (swapIndex !== -1) {
        [deck[swapIndex], cuttingCard] = [cuttingCard, deck[swapIndex]];
      }
    }

    // ==========================================
    // 6. UPDATE LAST STARTED GAME
    // ==========================================
    try {
      if (startingPlayer === userIdStr) {
        userDoc.lastStartedGame = Date.now();
        await userDoc.save();
      } else {
        opponentDoc.lastStartedGame = Date.now();
        await opponentDoc.save();
      }
    } catch (err) {
      console.warn('⚠️ Failed to update lastStartedGame:', err);
      // Non-fatal - continue with game creation
    }

    // ==========================================
    // 7. TOURNAMENT PROCESSING
    // ==========================================
    let tournament;
    let userCurrentTournamentProgress = null;
    let isTournamentContinuation = false;

    if (tournamentId) {
      tournament = await Tournament.findById(tournamentId);
      if (!tournament) {
        throw new Error(`Tournament ${tournamentId} not found`);
      }
    }

    // Tournament Wallet Deduction Logic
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

      // ✅ CRITICAL: Track wallet changes for potential rollback
      const userChange = await processPlayerTournamentStake(
        userDoc, 
        userCurrentTournamentProgress, 
        stake.amount, 
        stake.charge || 0, 
        'User',
        skipWalletCharge
      );
      if (userChange) walletChanges.push(userChange);
      
      const opponentChange = await processPlayerTournamentStake(
        opponentDoc, 
        opponentTournamentProgress, 
        stake.amount, 
        stake.charge || 0, 
        'Opponent',
        skipWalletCharge
      );
      if (opponentChange) walletChanges.push(opponentChange);
    }

    // ==========================================
    // 8. TOURNAMENT MATCH RESULT (NON-TOURNAMENT GAMES)
    // ==========================================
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

    // ==========================================
    // 9. CREATE GAME STATE
    // ==========================================
    const gameId = generateId();
    
    const gameState: GameState = {
      gameId,
      players: {
        [userIdStr]: {
          id: userIdStr,
          _id: userIdStr,
          hand: userHand,
          username: user.username,
          avatar: user.avatar,
          balance: userDoc.balance,
          ready: false,
          isAI: userDoc.isAI || false,
          stake: stake,
          status: 'WAITING',
          activeTheme: userActiveTheme,
        },
        [opponentIdStr]: {
          id: opponentIdStr,
          _id: opponentIdStr,
          hand: opponentHand,
          username: opponent.username,
          avatar: opponent.avatar,
          balance: opponentDoc.balance,
          ready: opponentDoc.isAI || false,
          isAI: opponentDoc.isAI || false,
          stake: stake,
          status: 'WAITING',
          activeTheme: opponentActiveTheme,
        },
      },
      status: 'ACTIVE',
      userId: userIdStr,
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
      activeTheme: gameActiveTheme,
      tournamentMatch: tournamentMatchResult,
    };

    // ==========================================
    // 10. UPDATE CLIENT STATE
    // ==========================================
    updateClientGameState(
      userIdStr,
      opponentIdStr,
      gameId,
      stake,
      userDoc.isAI || false,
      opponentDoc.isAI || false
    );

    console.log(`[INIT_DECK] ✅ Game ${gameId} initialized successfully`);
    
    return { gameState, tournamentMatchResult };

  } catch (error) {
    console.error(`[INIT_DECK] 💥 Game initialization failed:`, error);
    
    // ==========================================
    // ROLLBACK MECHANISM
    // ==========================================
    if (walletChanges.length > 0) {
      console.log(`[INIT_DECK] 🔄 Initiating rollback for ${walletChanges.length} wallet changes`);
      await rollbackWalletChanges(walletChanges);
    }
    
    // Cleanup any client state that might have been set
    const userIdStr = safeId(user?._id);
    const opponentIdStr = safeId(opponent?._id);
    if (userIdStr && opponentIdStr) {
      cleanupClientGameState(userIdStr, opponentIdStr);
    }
    
    // Re-throw the error for the caller to handle
    throw error;
  }
}

export const getPenaltyDrawCount = (cardValue?: number): number => {
  switch (cardValue) {
    case 2: return 2;
    case 3: return 3;
    case 50: return 5;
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