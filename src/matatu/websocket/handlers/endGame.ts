// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  clients,
  gameStates,
  missedGameResults,
  playerGameMap,
  pendingRequests,
} from '../state';
import {
  updateTournamentProgress,
  handleTournamentContinuation,
} from './tournaments/updateTournamentProgress';
import { clearAllTimeoutsForGame, validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { handleNearbyPlayers } from './handleNearbyPlayers';

const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
} as const;

const SPECIAL_GAME_AMOUNT = 50;
const AI_POINTS_REWARD = 0;

// Prize Configuration for Tournaments
const PRIZE_CONFIG = {
  tiers: [
    {
      amount: 1000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
      ],
    },
    {
      amount: 2000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
        { gamesCount: 7, charge: 175, points: 21 },
        { gamesCount: 9, charge: 225, points: 27 },
      ],
    },
    {
      amount: 5000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 150, points: 9 },
        { gamesCount: 5, charge: 250, points: 15 },
        { gamesCount: 7, charge: 350, points: 21 },
        { gamesCount: 9, charge: 400, points: 27 },
        { gamesCount: 11, charge: 500, points: 33 },
        { gamesCount: 13, charge: 600, points: 39 },
      ],
    },
    {
      amount: 10000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 300, points: 9 },
        { gamesCount: 5, charge: 500, points: 15 },
        { gamesCount: 7, charge: 700, points: 21 },
        { gamesCount: 9, charge: 800, points: 27 },
        { gamesCount: 11, charge: 1000, points: 33 },
        { gamesCount: 13, charge: 1200, points: 39 },
      ],
    },
  ],
};

export interface PlayerInfo {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  isAI: boolean;
}

export interface GameRequest {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  tournamentId?: string;
  gameType: 'NORMAL' | 'TOURNAMENT';
  timestamp: number;
  timeout: NodeJS.Timeout;
  broadcastId?: string;
  isContinuation?: boolean;
  skipBalanceCheck?: boolean;
}

interface EndGameProps {
  gameId: string;
  winner: string;
  loser?: {
    _id: string;
    stake: GameStake;
  };
  reason: string;
  additionalData?: Record<string, any>;
  models?: any;
}

enum TournamentPhase {
  ROUND_COMPLETE = 'ROUND_COMPLETE',
  LEVEL_COMPLETE = 'LEVEL_COMPLETE',
  TOURNAMENT_COMPLETE = 'TOURNAMENT_COMPLETE',
  TIMEOUT = 'TIMEOUT',
}

const isZeroStake = (amount: number): boolean => amount === 0;
const isFreeGame = (amount: number): boolean => amount === SPECIAL_GAME_AMOUNT;

// Helper to look up points from PRIZE_CONFIG
const getTournamentPoints = (prizeAmount: number, matchFormat: number): number => {
  const tier = PRIZE_CONFIG.tiers.find((t) => t.amount === prizeAmount);
  if (!tier) return 0;
  
  const format = tier.formats.find((f) => f.gamesCount === matchFormat);
  return format ? format.points : 0;
};

// Helper to modify the object in-place WITHOUT saving to avoid VersionError
const clearTournamentProgressInPlace = (user: any, tournamentId: string) => {
  if (!user || !user.tournamentProgress) return;

  const tIdStr = String(tournamentId);
  const initialLength = user.tournamentProgress.length;

  // Filter in place
  user.tournamentProgress = user.tournamentProgress.filter(
    (tp: any) => String(tp.tournamentId) !== tIdStr,
  );

  if (user.tournamentProgress.length !== initialLength) {
    user.markModified('tournamentProgress');
  }
};

const processTournamentProgress = async (
  gameState: any,
  winnerUser: any,
  loserUser: any,
  tournament: any,
  isTimeout: boolean,
  models: any
) => {
  const tournamentIdStr = String(tournament._id);

  const totalLevels = Array.isArray(tournament.levels) 
    ? tournament.levels.length 
    : (tournament.levels || 1);

  // ✅ FIX: For timeout in multi-level tournaments, only end the current match, not the entire tournament
  if (isTimeout) {
    // Check if this is a multi-level tournament
    if (totalLevels > 1) {
      console.log(`[Tournament Timeout] Multi-level tournament - ending current match only, tournament continues`);
      
      // ✅ Process the timeout as a regular game win for the connected player
      // This will update scores but won't end the entire tournament
      const tournamentResult = await updateTournamentProgress(
        gameState,
        winnerUser,
        loserUser,
        tournament,
        models
      );

      // ✅ Override phase to be TIMEOUT but preserve tournament continuation logic
      return {
        phase: TournamentPhase.TIMEOUT,
        tournamentCompleted: tournamentResult.tournamentCompleted, // Will be false unless last match
        grandPrizeAwarded: tournamentResult.grandPrizeAwarded,
        winnerNewLevel: tournamentResult.winnerNewLevel,
        loserResetToLevel: tournamentResult.loserResetToLevel,
        matchWinner: tournamentResult.matchWinner,
        currentScores: tournamentResult.currentScore || {},
        currentRound: tournamentResult.currentScore ? 
          (Number(tournamentResult.currentScore[String(winnerUser._id)]) || 0) + 
          (Number(tournamentResult.currentScore[String(loserUser._id)]) || 0) : 0,
        requiredWins: tournamentResult.requiredWins,
        isTimeoutButContinues: true, // ✅ Flag to indicate special timeout handling
      };
    } else {
      // ✅ Single-level tournament timeout - award grand prize to winner
      console.log(`[Tournament Timeout] Single-level tournament - awarding grand prize to winner`);
      clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
      clearTournamentProgressInPlace(loserUser, tournamentIdStr);

      return {
        phase: TournamentPhase.TIMEOUT,
        tournamentCompleted: true,
        grandPrizeAwarded: true, 
        currentScores: null,
        currentRound: 0,
        matchWinner: String(winnerUser._id),
        requiredWins: 0,
        isTimeoutButContinues: false,
      };
    }
  }

  // ✅ Pass models to updateTournamentProgress
  const tournamentResult = await updateTournamentProgress(
    gameState,
    winnerUser,
    loserUser,
    tournament,
    models
  );

  // ✅ DOUBLE CHECK: Enforce Single Level Tournament Completion
  if (totalLevels === 1 && tournamentResult.matchWinner && !tournamentResult.tournamentCompleted) {
    tournamentResult.tournamentCompleted = true;
  }

  // ✅ Determine phase strictly from updateTournamentProgress results
  // Default is ROUND_COMPLETE unless conditions below are met
  let phase = TournamentPhase.ROUND_COMPLETE;

  if (tournamentResult.tournamentCompleted) {
    phase = TournamentPhase.TOURNAMENT_COMPLETE;
  } else if (tournamentResult.matchWinner) {
    phase = TournamentPhase.LEVEL_COMPLETE;
  }

  // Handle progress cleanup if tournament is done
  if (phase === TournamentPhase.TOURNAMENT_COMPLETE) {
    clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
    clearTournamentProgressInPlace(loserUser, tournamentIdStr);
  }

  // ✅ Safe Score Access
  const currentScores = tournamentResult.currentScore || {};
  
  const wId = String(winnerUser._id);
  const lId = String(loserUser._id);
  const winnerScore = Number(currentScores[wId]) || 0;
  const loserScore = Number(currentScores[lId]) || 0;
  
  const currentRound = winnerScore + loserScore; 

  console.log(`[ProcessTournament] Phase: ${phase}, Winner: ${tournamentResult.matchWinner}, Completed: ${tournamentResult.tournamentCompleted}`);

  return {
    phase,
    tournamentCompleted: tournamentResult.tournamentCompleted,
    grandPrizeAwarded: tournamentResult.grandPrizeAwarded,
    winnerNewLevel: tournamentResult.winnerNewLevel,
    loserResetToLevel: tournamentResult.loserResetToLevel,
    matchWinner: tournamentResult.matchWinner,
    currentScores,
    currentRound,
    requiredWins: tournamentResult.requiredWins,
    isTimeoutButContinues: false,
  };
};

const calculatePlayerRewards = (
  user: any,
  isWinner: boolean,
  gameType: string,
  tournamentPhase: TournamentPhase | null,
  tournamentData: any,
  stake: GameStake,
  isNoShow: boolean,
  isTimeout: boolean,
  isTimeoutButContinues: boolean = false, // ✅ New parameter
) => {
  const { charge = 0, amount = 0, points = 0 } = stake || {};
  const freeGame = isFreeGame(amount); 
  const zeroStake = isZeroStake(amount);

  let balanceChange = 0;
  let pointsChange = 0;
  let gamesPlayedInc = 0;
  let gamesWonInc = 0;
  let grandPrizeAwarded = false;

  if (user.isAI) {
    pointsChange = AI_POINTS_REWARD;
    return {
      balanceChange,
      pointsChange,
      gamesPlayedInc,
      gamesWonInc,
      grandPrizeAwarded,
    };
  }

  if (isWinner) {
    if (isNoShow)
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };

    if (zeroStake) {
      if (gameType !== GAME_TYPES.TOURNAMENT) {
        pointsChange = points;
        gamesPlayedInc = 1;
        gamesWonInc = 1;
      }
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    if (freeGame && gameType !== GAME_TYPES.TOURNAMENT) {
      pointsChange = 6; 
      gamesPlayedInc = 1;
      gamesWonInc = 1;
      balanceChange = -(amount + charge);
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    if (gameType === GAME_TYPES.TOURNAMENT && tournamentPhase) {
      switch (tournamentPhase) {
        case TournamentPhase.TIMEOUT:
          // ✅ FIX: Different handling for timeout in multi-level vs single-level
          if (isTimeoutButContinues) {
            // Multi-level tournament timeout - just points for the match win
            pointsChange = 0; // No points for timeout wins in ongoing tournaments
            gamesPlayedInc = 1;
            gamesWonInc = 1;
          } else {
            // Single-level tournament timeout - award grand prize
            const timeoutPrizeAmount = Number(tournamentData?.grandPrize?.value || 0);
            const timeoutMatchFormat = Number(tournamentData?.matchFormat || 1);
            const timeoutDbPoints = Number(tournamentData?.grandPrize?.points || 0);
            const timeoutConfigPoints = getTournamentPoints(timeoutPrizeAmount, timeoutMatchFormat);
            pointsChange = timeoutDbPoints > 0 ? timeoutDbPoints : (timeoutConfigPoints > 0 ? timeoutConfigPoints : points);
            gamesPlayedInc = 1;
            gamesWonInc = 1;

            if (tournamentData?.grandPrize?.value) {
              const prizeValue = Number(tournamentData.grandPrize.value);
              balanceChange = prizeValue - charge; 
              grandPrizeAwarded = true;
            }
          }
          break;

        case TournamentPhase.ROUND_COMPLETE:
        case TournamentPhase.LEVEL_COMPLETE:
          pointsChange = 0;
          gamesPlayedInc = 1;
          gamesWonInc = 1;
          break;

        case TournamentPhase.TOURNAMENT_COMPLETE:
          const prizeAmount = Number(tournamentData?.grandPrize?.value || 0);
          const matchFormat = Number(tournamentData?.matchFormat || 1);
          const dbPoints = Number(tournamentData?.grandPrize?.points || 0);
          const configPoints = getTournamentPoints(prizeAmount, matchFormat);
          pointsChange = dbPoints > 0 ? dbPoints : (configPoints > 0 ? configPoints : points);
          gamesPlayedInc = 1;
          gamesWonInc = 1;

          if (tournamentData?.grandPrize?.value) {
            const prizeValue = Number(tournamentData.grandPrize.value);
            balanceChange = prizeValue - charge; 
            grandPrizeAwarded = true;
          }
          break;
      }
    } else {
      balanceChange = amount - charge;
      pointsChange = points;
      gamesPlayedInc = 1;
      gamesWonInc = 1;
    }
  } else {
    // LOSER LOGIC
    if (zeroStake) {
      if (gameType !== GAME_TYPES.TOURNAMENT) {
        pointsChange = points;
        gamesPlayedInc = 1;
      }
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }
    if (isNoShow) {
      if (gameType !== GAME_TYPES.TOURNAMENT)
        balanceChange = -(amount + charge);
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    if (gameType === GAME_TYPES.TOURNAMENT) {
      if (tournamentPhase === TournamentPhase.TIMEOUT) {
        // ✅ FIX: Loser in timeout gets points regardless of continuation status
        const timeoutPrizeAmount = Number(tournamentData?.grandPrize?.value || 0);
        const timeoutMatchFormat = Number(tournamentData?.matchFormat || 1);
        const timeoutDbPoints = Number(tournamentData?.grandPrize?.points || 0);
        const timeoutConfigPoints = getTournamentPoints(timeoutPrizeAmount, timeoutMatchFormat);
        pointsChange = timeoutDbPoints > 0 ? timeoutDbPoints : (timeoutConfigPoints > 0 ? timeoutConfigPoints : points);
        gamesPlayedInc = 1;
      } else if (
        tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
        tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE
      ) {
        const completePrizeAmount = Number(tournamentData?.grandPrize?.value || 0);
        const completeMatchFormat = Number(tournamentData?.matchFormat || 1);
        const completeDbPoints = Number(tournamentData?.grandPrize?.points || 0);
        const completeConfigPoints = getTournamentPoints(completePrizeAmount, completeMatchFormat);
        pointsChange = completeDbPoints > 0 ? completeDbPoints : (completeConfigPoints > 0 ? completeConfigPoints : points);
        gamesPlayedInc = 1;
      } else if (tournamentPhase === TournamentPhase.ROUND_COMPLETE) {
        pointsChange = 0;
        gamesPlayedInc = 1;
      }
    } else {
      balanceChange = -(amount + charge);
      if (freeGame) {
        pointsChange = 3; 
      } else {
        pointsChange = points;
      }
      gamesPlayedInc = 1;
    }
  }

  return {
    balanceChange,
    pointsChange,
    gamesPlayedInc,
    gamesWonInc,
    grandPrizeAwarded,
  };
};

export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
  models, 
}: EndGameProps): Promise<void> => {
  console.log(`[EndGame Debug] Triggered for Game: ${gameId}. Reason: ${reason}`);

  const gameState = gameStates.get(gameId);
  if (!gameState) {
    console.error(`[EndGame Debug] ❌ Game state missing for ${gameId}`);
    return;
  }

  // ✅ RESOLVE DB MODELS
  let db = models || additionalData.models;
  
  if (!db) {
    const winnerClient = clients.get(winner);
    if (winnerClient?.ws?.db) {
      db = winnerClient.ws.db;
    } else if (loser?._id) {
      const loserClient = clients.get(loser._id);
      if (loserClient?.ws?.db) {
        db = loserClient.ws.db;
      }
    }
  }

  if (!db) {
    console.error(`❌ Critical: DB Models not found for endGame. Cannot save results.`);
    gameStates.delete(gameId);
    playerGameMap.delete(winner);
    if (loser?._id) playerGameMap.delete(loser._id);
    return;
  }

  const { User, Tournament } = db;
  const pendingRequestId = gameState.pendingRequestId;
  const { gameType, stake } = gameState;
  
  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;
  
  // Clean up timeouts for this specific game ID
  clearAllTimeoutsForGame(gameId);

  // Handle Nearby Players notification
  handleNearbyPlayers(winner, null, db);
  if (loser?._id) handleNearbyPlayers(loser._id, null, db);

  let tournamentData = null;
  let tournamentPhase: TournamentPhase | null = null;
  let tournamentInfo: any = {};
  let isTimeoutButContinues = false; // ✅ Track if timeout but tournament continues
  
  const isNoShow = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeout = reason === 'TIMEOUT' || reason === 'OPPONENT_DISCONNECTED';

  try {
    // ✅ FIX: Handle case where loser might be null (e.g., no-show before game starts)
    const userPromises = [User.findOne({ _id: winner })];
    if (loser?._id) {
      userPromises.push(User.findOne({ _id: loser._id }));
    }
    const [winnerUser, loserUser] = await Promise.all(userPromises);

    // ✅ FIX: Validate users exist
    if (!winnerUser) {
      console.error(`❌ Winner user not found: ${winner}`);
      gameStates.delete(gameId);
      playerGameMap.delete(winner);
      if (loser?._id) playerGameMap.delete(loser._id);
      return;
    }

    // ------------------------------------------------------------------
    // 1. PROCESS TOURNAMENT LOGIC (Determine Phase)
    // ------------------------------------------------------------------
    if (
      gameType === GAME_TYPES.TOURNAMENT &&
      gameState.tournamentId &&
      winnerUser &&
      loserUser
    ) {
      const tournament = await Tournament.findById(gameState.tournamentId);
      if (tournament) {
        tournamentData = tournament;
        const progressResult = await processTournamentProgress(
          gameState,
          winnerUser,
          loserUser,
          tournament,
          isTimeout,
          db
        );
        tournamentPhase = progressResult.phase;
        isTimeoutButContinues = progressResult.isTimeoutButContinues || false;
        tournamentInfo = {
          tournamentCompleted: progressResult.tournamentCompleted,
          grandPrizeAwarded: progressResult.grandPrizeAwarded,
          winnerNewLevel: progressResult.winnerNewLevel,
          loserResetToLevel: progressResult.loserResetToLevel,
          matchWinner: progressResult.matchWinner,
          currentScores: progressResult.currentScores,
          currentRound: progressResult.currentRound,
          requiredWins: progressResult.requiredWins,
        };
      } else {
        console.error(`❌ Tournament not found: ${gameState.tournamentId}`);
        // ✅ Clear tournament data from game state if tournament doesn't exist
        gameState.tournamentId = undefined;
      }
    }

    // ------------------------------------------------------------------
    // 2. CONDITIONAL CLEANUP
    // ------------------------------------------------------------------
    // We ALWAYS clear the playerGameMap for the OLD gameId.
    // We CONDITIONALLY clear the client 'inGameWith' status logic.
    // ✅ FIX: Ensure we use String keys for maps
    const winnerIdStr = String(winner);
    playerGameMap.delete(winnerIdStr);
    
    if (loser?._id) {
        const loserIdStr = String(loser._id);
        playerGameMap.delete(loserIdStr);
    }

    const isTournamentRoundContinue = 
      gameType === GAME_TYPES.TOURNAMENT && 
      tournamentPhase === TournamentPhase.ROUND_COMPLETE;

    // ✅ Only clear busy status if NOT continuing a tournament round
    if (!isTournamentRoundContinue) {
        console.log(`[EndGame Debug] Clearing busy status for players (Normal/Level Complete).`);
        
        // ✅ CRITICAL FIX: Cast IDs to String when accessing clients map
        const wClient = clients.get(String(winner));
        if (wClient) {
            wClient.inGameWith = undefined;
            wClient.gameId = undefined;
            wClient.activeStake = undefined;
            console.log(`[EndGame Debug] Cleared winner ${winner} busy status`);
        } else {
            console.warn(`[EndGame Debug] Winner client ${winner} not found in clients map during cleanup`);
        }

        if (loser?._id) {
            const lClient = clients.get(String(loser._id));
            if (lClient) {
                lClient.inGameWith = undefined;
                lClient.gameId = undefined;
                lClient.activeStake = undefined;
                console.log(`[EndGame Debug] Cleared loser ${loser._id} busy status`);
            } else {
                console.warn(`[EndGame Debug] Loser client ${loser._id} not found in clients map during cleanup`);
            }
        }
        
        // Notify lobby that players are free
        broadcastOnlineUsers();
    } else {
        console.log(`[EndGame Debug] 🔒 Keeping players busy (Tournament Round Complete).`);
    }

    // ------------------------------------------------------------------
    // 3. REWARDS & SAVING
    // ------------------------------------------------------------------
    if (winnerUser) {
        const winnerRewards = calculatePlayerRewards(
          winnerUser,
          true,
          gameType,
          tournamentPhase,
          tournamentData,
          stake,
          isNoShow,
          isTimeout,
          isTimeoutButContinues, // ✅ Pass new flag
        );
        
        // ✅ FIX: Validate balance changes don't go negative
        const newBalance = winnerUser.balance + winnerRewards.balanceChange;
        if (newBalance < 0) {
          console.warn(`⚠️ Winner balance would go negative: ${newBalance}. Adjusting to 0.`);
          winnerRewards.balanceChange = -winnerUser.balance;
        }
        
        winnerUser.balance += winnerRewards.balanceChange;
        winnerUser.points += winnerRewards.pointsChange;
        winnerUser.gamesPlayed += winnerRewards.gamesPlayedInc;
        winnerUser.gamesWon += winnerRewards.gamesWonInc;
        
        // ✅ FIX: Prevent division by zero
        if (winnerRewards.gamesPlayedInc > 0 && winnerUser.gamesPlayed > 0) {
          winnerUser.winRate = Math.round(
            (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
          );
        }
        
        winnerUser.lastPlayed = new Date();
        
        try {
          await winnerUser.save();
        } catch (saveError) {
          console.error(`❌ Failed to save winner user: ${winner}`, saveError);
          // ✅ Attempt to reload and retry once
          try {
            const freshWinner = await User.findOne({ _id: winner });
            if (freshWinner) {
              freshWinner.balance += winnerRewards.balanceChange;
              freshWinner.points += winnerRewards.pointsChange;
              freshWinner.gamesPlayed += winnerRewards.gamesPlayedInc;
              freshWinner.gamesWon += winnerRewards.gamesWonInc;
              if (winnerRewards.gamesPlayedInc > 0 && freshWinner.gamesPlayed > 0) {
                freshWinner.winRate = Math.round(
                  (freshWinner.gamesWon / freshWinner.gamesPlayed) * 100,
                );
              }
              freshWinner.lastPlayed = new Date();
              await freshWinner.save();
              console.log(`✅ Winner user saved on retry`);
            }
          } catch (retryError) {
            console.error(`❌ Failed to save winner user on retry`, retryError);
          }
        }
    }

    if (loserUser) {
      const loserRewards = calculatePlayerRewards(
        loserUser,
        false,
        gameType,
        tournamentPhase,
        tournamentData,
        stake,
        isNoShow,
        isTimeout,
        isTimeoutButContinues, // ✅ Pass new flag
      );

      // ✅ FIX: Validate balance changes don't go negative
      const newBalance = loserUser.balance + loserRewards.balanceChange;
      if (newBalance < 0) {
        console.warn(`⚠️ Loser balance would go negative: ${newBalance}. Adjusting to 0.`);
        loserRewards.balanceChange = -loserUser.balance;
      }

      loserUser.balance += loserRewards.balanceChange;
      loserUser.points += loserRewards.pointsChange;
      loserUser.gamesPlayed += loserRewards.gamesPlayedInc;
      
      // ✅ FIX: Prevent division by zero
      if (loserRewards.gamesPlayedInc > 0 && loserUser.gamesPlayed > 0) {
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

      // ✅ FIX: Only validate stake if not a no-show and not a tournament game
      if (!isNoShow && gameType !== GAME_TYPES.TOURNAMENT && loser?.stake?.amount) {
        try {
            await validateNewStake({
              balance: loserUser.balance,
              gameStake: stake.amount,
              userStake: loser.stake.amount,
              userId: loser._id, 
            });
        } catch (error) {
            console.error(`[EndGame Debug] ⚠️ validateNewStake failed, but continuing to save user. Error:`, error);
        }
      }

      loserUser.lastPlayed = new Date();
      
      try {
        await loserUser.save();
      } catch (saveError) {
        console.error(`❌ Failed to save loser user: ${loser._id}`, saveError);
        // ✅ Attempt to reload and retry once
        try {
          const freshLoser = await User.findOne({ _id: loser._id });
          if (freshLoser) {
            freshLoser.balance += loserRewards.balanceChange;
            freshLoser.points += loserRewards.pointsChange;
            freshLoser.gamesPlayed += loserRewards.gamesPlayedInc;
            if (loserRewards.gamesPlayedInc > 0 && freshLoser.gamesPlayed > 0) {
              freshLoser.winRate = Math.round(
                (freshLoser.gamesWon / freshLoser.gamesPlayed) * 100,
              );
            }
            freshLoser.lastPlayed = new Date();
            await freshLoser.save();
            console.log(`✅ Loser user saved on retry`);
          }
        } catch (retryError) {
          console.error(`❌ Failed to save loser user on retry`, retryError);
        }
      }
    }

    // ------------------------------------------------------------------
    // 4. CONTINUE TOURNAMENT?
    // ------------------------------------------------------------------
    if (isTournamentRoundContinue && tournamentData && loser?._id && winnerUser && loserUser) {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);
      
      console.log(`[EndGame Debug] 🔄 Scheduling tournament continuation after 1 second delay`);
      
      setTimeout(async () => {
        try {
          await handleTournamentContinuation(
            gameState,
            winnerUser,
            loserUser,
            tournamentData,
            gameType,
            db, // ✅ Pass db to continuation handler
          );
        } catch (continuationError) {
          console.error(`❌ Tournament continuation failed:`, continuationError);
          // ✅ Clean up if continuation fails
          const wClient = clients.get(String(winner));
          if (wClient) {
            wClient.inGameWith = undefined;
            wClient.gameId = undefined;
            wClient.activeStake = undefined;
          }
          if (loser?._id) {
            const lClient = clients.get(String(loser._id));
            if (lClient) {
              lClient.inGameWith = undefined;
              lClient.gameId = undefined;
              lClient.activeStake = undefined;
            }
          }
          broadcastOnlineUsers();
        }
      }, 1000);
    } else {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);
    }

  } catch (err) {
    console.error('❌ Failed to process endGame:', err);
    if (pendingRequestId) pendingRequests.delete(pendingRequestId);
    
    // ✅ Emergency cleanup on error
    const wClient = clients.get(String(winner));
    if (wClient) {
      wClient.inGameWith = undefined;
      wClient.gameId = undefined;
      wClient.activeStake = undefined;
    }
    if (loser?._id) {
      const lClient = clients.get(String(loser._id));
      if (lClient) {
        lClient.inGameWith = undefined;
        lClient.gameId = undefined;
        lClient.activeStake = undefined;
      }
    }
    broadcastOnlineUsers();
  }

  // ------------------------------------------------------------------
  // 5. SEND GAME OVER PAYLOAD
  // ------------------------------------------------------------------
  const gameOverState = {
    winner,
    loser: loser?._id,
    reason,
    stake: gameState.stake,
    isNoShowScenario: isNoShow,
    gameType,
    tournamentData: tournamentData
      ? {
          id: String(tournamentData._id),
          name: tournamentData.name,
          levels: tournamentData.levels,
          grandPrize: tournamentData.grandPrize,
        }
      : null,
    ...tournamentInfo,
    tournamentEndedByTimeout: tournamentPhase === TournamentPhase.TIMEOUT && !isTimeoutButContinues,
    isMatchComplete:
      tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
      tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE ||
      (tournamentPhase === TournamentPhase.TIMEOUT && !isTimeoutButContinues),
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { waitTimeout, pendingRequestId: _, ...safeGameState } = gameState;
  gameStates.delete(gameId); // Finally remove old game state

  console.log('========= GAME OVER STATE =========', gameOverState);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);
    const payload = {
      type: WebSocketMessageType.GAME_OVER,
      data: {
        gameState: { ...safeGameState, status: 'GAME_OVER', gameOverState },
      },
    };
    
    if (client?.ws?.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch (sendError) {
        console.error(`❌ Failed to send GAME_OVER to ${playerId}:`, sendError);
        // ✅ Store in missed results if send fails
        missedGameResults.set(playerId, {
          ...safeGameState,
          status: 'GAME_OVER',
          gameOverState,
        });
      }
    } else {
      console.log(`📦 Storing missed game result for offline player: ${playerId}`);
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: 'GAME_OVER',
        gameOverState,
      });
    }
  });
};