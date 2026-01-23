//// @ts-nocheck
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
// import { handleNearbyPlayers } from './handlers/handleNearbyPlayers';
import { clearAllTimeoutsForGame, validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
// import { deleteGameSession } from '@common/models/GameSession';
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

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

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

const determineTournamentPhase = (
  isTournamentGame: boolean,
  isTimeout: boolean,
  tournamentResult: any,
  newWinnerScore: number,
  requiredWins: number,
): TournamentPhase | null => {
  if (!isTournamentGame) return null;
  if (isTimeout) return TournamentPhase.TIMEOUT;

  if (tournamentResult.tournamentCompleted)
    return TournamentPhase.TOURNAMENT_COMPLETE;

  if (newWinnerScore >= requiredWins) return TournamentPhase.LEVEL_COMPLETE;

  return TournamentPhase.ROUND_COMPLETE;
};

const processTournamentProgress = async (
  gameState: any,
  winnerUser: any,
  loserUser: any,
  tournament: any,
  isTimeout: boolean,
  models: any // ✅ Pass models
) => {
  const tournamentIdStr = String(tournament._id);

  if (isTimeout) {
    // Fix: Use in-place modification to avoid parallel save conflicts
    clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
    clearTournamentProgressInPlace(loserUser, tournamentIdStr);

    return {
      phase: TournamentPhase.TIMEOUT,
      tournamentCompleted: true,
      grandPrizeAwarded: false,
      currentScores: null,
      currentRound: 0,
      requiredWins: 0,
      matchWinner: null,
    };
  }

  const requiredWins = getRequiredWins(tournament.matchFormat);
  const winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
    (tp: any) => String(tp.tournamentId) === tournamentIdStr,
  );

  let currentWinnerScore = 0;
  let currentLoserScore = 0;

  if (winnerTournamentProgressIndex !== -1) {
    const winnerTournamentProgress =
      winnerUser.tournamentProgress[winnerTournamentProgressIndex];
    const winnerLevelData = winnerTournamentProgress.levels.find(
      (l: any) => l.level === winnerTournamentProgress.currentLevel,
    );
    if (winnerLevelData?.scores) {
      const wIdStr = String(winnerUser._id);
      const lIdStr = String(loserUser._id);
      currentWinnerScore = Number(winnerLevelData.scores[wIdStr]) || 0;
      currentLoserScore = Number(winnerLevelData.scores[lIdStr]) || 0;
    }
  }

  const newWinnerScore = currentWinnerScore + 1;
  const currentRound = currentWinnerScore + currentLoserScore + 1;

  // This function modifies the user objects in memory
  // ✅ Pass models to updateTournamentProgress
  const tournamentResult = await updateTournamentProgress(
    gameState,
    winnerUser,
    loserUser,
    tournament,
    models
  );

  const phase = determineTournamentPhase(
    true,
    false,
    tournamentResult,
    newWinnerScore,
    requiredWins,
  );

  const currentScores = {
    [String(winnerUser._id)]: newWinnerScore,
    [String(loserUser._id)]: currentLoserScore,
  };

  if (phase === TournamentPhase.TOURNAMENT_COMPLETE) {
    clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
    clearTournamentProgressInPlace(loserUser, tournamentIdStr);
  }

  return {
    phase,
    tournamentCompleted: tournamentResult.tournamentCompleted,
    grandPrizeAwarded: tournamentResult.grandPrizeAwarded,
    winnerNewLevel: tournamentResult.winnerNewLevel,
    loserResetToLevel: tournamentResult.loserResetToLevel,
    matchWinner: tournamentResult.matchWinner,
    currentScores,
    currentRound,
    requiredWins,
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
      // Modified: Deduct amount + charge even for winner in freestake (50)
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
          break;
        case TournamentPhase.ROUND_COMPLETE:
        case TournamentPhase.LEVEL_COMPLETE:
          pointsChange = 0; // No points for intermediate games or levels
          gamesPlayedInc = 1;
          gamesWonInc = 1;
          break;
        case TournamentPhase.TOURNAMENT_COMPLETE:
          // Determine points based on PRIZE_CONFIG
          const prizeAmount = Number(tournamentData?.grandPrize?.value || 0);
          const matchFormat = Number(tournamentData?.matchFormat || 1);
          
          const configPoints = getTournamentPoints(prizeAmount, matchFormat);
          
          // Use config points if available, otherwise fallback to per-game stake points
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
          // User is eliminated. They get the standard points from the stake (Consolation/Participation)
          // or 0 depending on strict interpretation. defaulting to stake points as 'consolation'.
          pointsChange = points;
        } else {
          // Intermediate game loss
          pointsChange = 0;
        }
        gamesPlayedInc = 1;
      }
    } else {
      balanceChange = -(amount + charge);
      if (freeGame) {
        pointsChange = 3; 
        // Modified: removed balanceChange = 0. Loser pays in freestake (50) too.
        // balanceChange remains -(amount + charge)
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
  models, // Accept models if passed directly
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  // ✅ RESOLVE DB MODELS
  // 1. Try passed models
  // 2. Try additionalData (backwards compat)
  // 3. Try fetching from active client (winner or loser)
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
    // Cleanup memory state at least
    gameStates.delete(gameId);
    playerGameMap.delete(winner);
    if (loser?._id) playerGameMap.delete(loser._id);
    return;
  }

  const { User, Tournament, GameSession, Prize, AppVersion } = db;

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
  handleNearbyPlayers(winner, null, null, null, db);
  if (loser?._id) handleNearbyPlayers(loser._id, null, null, null, db);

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
          db // ✅ Pass models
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
        // ✅ Pass models to handleTournamentContinuation
        await handleTournamentContinuation(
          gameState,
          winnerUser,
          loserUser,
          tournamentData,
          gameType,
          db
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
    
    // ✅ Use injected GameSession model
    // deleteGameSession(gameId, GameSession);
    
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