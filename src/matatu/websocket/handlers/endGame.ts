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

// ❌ REMOVED GLOBAL IMPORTS: User, Tournament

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
  timestamp: number;
  tournamentId?: string;
  gameType: 'NORMAL' | 'TOURNAMENT';
  timeout?: NodeJS.Timeout | null;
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
  models?: any; // ✅ Added optional models prop for direct injection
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

  // ✅ FIX: For 1-level tournaments, timeout should award prizes to the non-timeout player
  const totalLevels = Array.isArray(tournament.levels) 
    ? tournament.levels.length 
    : (tournament.levels || 1);

  if (isTimeout) {
    // ✅ FIX: If it's a 1-level tournament and timeout occurs, treat it as tournament complete
    if (totalLevels === 1) {
      // The "winner" passed in is the player who didn't timeout
      // Award them the tournament completion
      clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
      clearTournamentProgressInPlace(loserUser, tournamentIdStr);

      return {
        phase: TournamentPhase.TOURNAMENT_COMPLETE,
        tournamentCompleted: true,
        grandPrizeAwarded: true, // ✅ Award prize to winner
        currentScores: null,
        currentRound: 0,
        matchWinner: String(winnerUser._id), // Winner gets the prize
        requiredWins: 0,
      };
    } else {
      // Multi-level tournament: timeout resets both players
      clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
      clearTournamentProgressInPlace(loserUser, tournamentIdStr);

      return {
        phase: TournamentPhase.TIMEOUT,
        tournamentCompleted: true,
        grandPrizeAwarded: false,
        currentScores: null,
        currentRound: 0,
        matchWinner: null,
        requiredWins: 0,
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
  // If it's a 1-level tournament and a match was won, it MUST be complete.
  if (totalLevels === 1 && tournamentResult.matchWinner && !tournamentResult.tournamentCompleted) {
    tournamentResult.tournamentCompleted = true;
  }

  // ✅ FIX: Determine phase strictly from updateTournamentProgress results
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

  // ✅ Safe Score Access for Payload Display
  const currentScores = tournamentResult.currentScore || {};
  
  // Calculate current round for display (total games played in this match)
  const wId = String(winnerUser._id);
  const lId = String(loserUser._id);
  const winnerScore = Number(currentScores[wId]) || 0;
  const loserScore = Number(currentScores[lId]) || 0;
  
  const currentRound = winnerScore + loserScore; 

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
          // ✅ FIX: Winner in timeout should still get rewards if tournament completes
          // This is handled by TOURNAMENT_COMPLETE case now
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
          
          const configPoints = getTournamentPoints(prizeAmount, matchFormat);
          pointsChange = configPoints > 0 ? configPoints : points;
          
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
    // Loser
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
      if (tournamentPhase !== TournamentPhase.TIMEOUT) {
        if (
          tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
          tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE
        ) {
          pointsChange = points;
        } else {
          pointsChange = 0;
        }
        gamesPlayedInc = 1;
      } else {
        // ✅ FIX: Loser in timeout for 1-level tournament should still get points
        // Check if it was a 1-level tournament that completed via timeout
        const totalLevels = Array.isArray(tournamentData?.levels) 
          ? tournamentData.levels.length 
          : (tournamentData?.levels || 1);
        
        if (totalLevels === 1) {
          // Award participation points to the loser
          pointsChange = points;
          gamesPlayedInc = 1;
        }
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
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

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
    console.error(`❌ Critical: DB Models not found for endGame (Game: ${gameId}). Cannot save results.`);
    gameStates.delete(gameId);
    playerGameMap.delete(winner);
    if (loser?._id) playerGameMap.delete(loser._id);
    return;
  }

  const { User, Tournament } = db;

  const pendingRequestId = gameState.pendingRequestId;
  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?._id) playerGameMap.delete(loser._id);
  clearAllTimeoutsForGame(gameId);

  const wClient = clients.get(winner);
  if (wClient) wClient.inGame = false;
  if (loser?._id) {
    const lClient = clients.get(loser._id);
    if (lClient) lClient.inGame = false;
  }

  broadcastOnlineUsers();

  const { gameType, stake } = gameState;
  const isNoShow = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeout = reason === 'TIMEOUT';

  // ✅ Pass models to handleNearbyPlayers
  handleNearbyPlayers(winner, null, db);
  if (loser?._id) handleNearbyPlayers(loser._id, null, db);

  let tournamentData = null;
  let tournamentPhase: TournamentPhase | null = null;
  let tournamentInfo: any = {};

  try {
    const userPromises = [User.findOne({ _id: winner })];
    if (loser?._id) userPromises.push(User.findOne({ _id: loser._id }));
    const [winnerUser, loserUser] = await Promise.all(userPromises);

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
      }
    }

    const winnerRewards = calculatePlayerRewards(
      winnerUser,
      true,
      gameType,
      tournamentPhase,
      tournamentData,
      stake,
      isNoShow,
      isTimeout,
    );
    winnerUser.balance += winnerRewards.balanceChange;
    winnerUser.points += winnerRewards.pointsChange;
    winnerUser.gamesPlayed += winnerRewards.gamesPlayedInc;
    winnerUser.gamesWon += winnerRewards.gamesWonInc;
    if (winnerRewards.gamesPlayedInc > 0)
      winnerUser.winRate = Math.round(
        (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
      );
    winnerUser.lastPlayed = new Date();
    await winnerUser.save();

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
      );
      loserUser.balance += loserRewards.balanceChange;
      loserUser.points += loserRewards.pointsChange;
      loserUser.gamesPlayed += loserRewards.gamesPlayedInc;
      if (loserRewards.gamesPlayedInc > 0)
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );

      // ✅ FIX: Don't validate balance for tournament games at all
      // Players in tournaments have already paid the full amount upfront
      if (!isNoShow && gameType !== GAME_TYPES.TOURNAMENT) {
        await validateNewStake({
          balance: loserUser.balance,
          gameStake: stake.amount,
          userStake: loser?.stake.amount,
          userId: loser._id, 
        });
      }

      loserUser.lastPlayed = new Date();
      await loserUser.save();
    }

    const shouldContinueTournament =
      tournamentPhase === TournamentPhase.ROUND_COMPLETE &&
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentData &&
      loser?._id &&
      winnerUser &&
      loserUser;

    if (shouldContinueTournament) {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);
      setTimeout(async () => {
        await handleTournamentContinuation(
          gameState,
          winnerUser,
          loserUser,
          tournamentData,
          gameType,
        );
      }, 1000);
    } else {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);
    }
  } catch (err) {
    console.error('❌ Failed to process endGame:', err);
    if (pendingRequestId) pendingRequests.delete(pendingRequestId);
  }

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
    tournamentEndedByTimeout: tournamentPhase === TournamentPhase.TIMEOUT,
    isMatchComplete:
      tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
      tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE ||
      tournamentPhase === TournamentPhase.TIMEOUT,
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { waitTimeout, pendingRequestId: _, ...safeGameState } = gameState;
  gameStates.delete(gameId);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);
    const payload = {
      type: WebSocketMessageType.GAME_OVER,
      data: {
        gameState: { ...safeGameState, status: 'GAME_OVER', gameOverState },
      },
    };
    
    if (client?.ws?.readyState === WebSocket.OPEN) {
      client.ws.send(JSON.stringify(payload));
    } else {
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: 'GAME_OVER',
        gameOverState,
      });
    }
  });
};
