import User from '../../models/User';
import Tournament from '../../models/Tournament';
import { WebSocketMessageType } from '../../types/messageTypes';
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
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { clearAllTimeoutsForGame, validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
import { deleteGameSession } from '../../models/GameSession';

// ============================================
// CONSTANTS
// ============================================
const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
} as const;

const SPECIAL_GAME_AMOUNT = 50;
const AI_POINTS_REWARD = 1; // Points awarded to AI bots

// ============================================
// TYPES
// ============================================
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
}

enum TournamentPhase {
  ROUND_COMPLETE = 'ROUND_COMPLETE',
  LEVEL_COMPLETE = 'LEVEL_COMPLETE',
  TOURNAMENT_COMPLETE = 'TOURNAMENT_COMPLETE',
  TIMEOUT = 'TIMEOUT',
}

// ============================================
// HELPER FUNCTIONS
// ============================================
const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

const isAIUser = (_id: string): boolean => {
  return _id.includes('ai_bot');
};

// FIXED: Check for both zero stake and special free game
const isZeroStake = (amount: number): boolean => {
  return amount === 0;
};

const isFreeGame = (amount: number): boolean => {
  return amount === SPECIAL_GAME_AMOUNT;
};

const clearTournamentProgress = async (
  userId: string,
  tournamentId: string,
) => {
  try {
    const user = await User.findOne({ _id: userId });
    if (!user) return;

    const filtered = user.tournamentProgress.filter(
      (tp) => tp.tournamentId.toString() !== tournamentId.toString(),
    );

    user.tournamentProgress = [] as any;
    filtered.forEach((item) => user.tournamentProgress.push(item));
    await user.save();

    console.log(
      `Cleared tournament progress for user ${userId} in tournament ${tournamentId}`,
    );
  } catch (err) {
    console.error(
      `Failed to clear tournament progress for user ${userId}:`,
      err,
    );
  }
};

// ============================================
// TOURNAMENT LOGIC
// ============================================
const determineTournamentPhase = (
  isTournamentGame: boolean,
  isTimeout: boolean,
  tournamentResult: any,
  newWinnerScore: number,
  requiredWins: number,
): TournamentPhase | null => {
  if (!isTournamentGame) return null;

  if (isTimeout) {
    return TournamentPhase.TIMEOUT;
  }

  if (tournamentResult.tournamentCompleted) {
    return TournamentPhase.TOURNAMENT_COMPLETE;
  }

  if (newWinnerScore >= requiredWins) {
    return TournamentPhase.LEVEL_COMPLETE;
  }

  return TournamentPhase.ROUND_COMPLETE;
};

const processTournamentProgress = async (
  gameState: any,
  winnerUser: any,
  loserUser: any,
  tournament: any,
  isTimeout: boolean,
) => {
  if (isTimeout) {
    await clearTournamentProgress(winnerUser._id, tournament._id.toString());
    await clearTournamentProgress(loserUser._id, tournament._id.toString());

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

  // Get current scores
  const winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
    (tp) => tp.tournamentId.toString() === tournament._id.toString(),
  );

  let currentWinnerScore = 0;
  let currentLoserScore = 0;

  if (winnerTournamentProgressIndex !== -1) {
    const winnerTournamentProgress =
      winnerUser.tournamentProgress[winnerTournamentProgressIndex];
    const winnerLevelData = winnerTournamentProgress.levels.find(
      (l) => l.level === winnerTournamentProgress.currentLevel,
    );

    if (winnerLevelData?.scores) {
      currentWinnerScore = Number(winnerLevelData.scores[winnerUser._id]) || 0;
      currentLoserScore = Number(winnerLevelData.scores[loserUser._id]) || 0;
    }
  }

  const newWinnerScore = currentWinnerScore + 1;
  const currentRound = currentWinnerScore + currentLoserScore + 1;

  // Update tournament progress
  const tournamentResult = await updateTournamentProgress(
    gameState,
    winnerUser,
    loserUser,
    tournament,
  );

  const phase = determineTournamentPhase(
    true,
    false,
    tournamentResult,
    newWinnerScore,
    requiredWins,
  );

  const currentScores = {
    [winnerUser._id]: newWinnerScore,
    [loserUser._id]: currentLoserScore,
  };

  // Clear progress only when tournament is FULLY complete
  if (phase === TournamentPhase.TOURNAMENT_COMPLETE) {
    await clearTournamentProgress(winnerUser._id, tournament._id.toString());
    await clearTournamentProgress(loserUser._id, tournament._id.toString());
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

// ============================================
// REWARD CALCULATION
// ============================================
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

  // AI users: NO balance changes, ALWAYS get 0.2 points (winner or loser)
  if (isAIUser(user._id)) {
    pointsChange = AI_POINTS_REWARD;
    console.log(
      `🤖 AI User ${user._id} - awarded ${AI_POINTS_REWARD} points, no balance change`,
    );
    return {
      balanceChange,
      pointsChange,
      gamesPlayedInc,
      gamesWonInc,
      grandPrizeAwarded,
    };
  }

  // WINNER LOGIC
  if (isWinner) {
    // No-show scenarios
    if (isNoShow) {
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    // FIXED: Zero stake game won - NO balance changes, only points and stats
    if (zeroStake) {
      pointsChange = points;
      gamesPlayedInc = 1;
      gamesWonInc = 1;
      balanceChange = 0;
      console.log(
        `🎮 Zero stake game won. Points awarded: ${points}. Stats updated for ${user._id}`,
      );
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    // Free game (25) won: NO balance changes, but stats update + POINTS AWARDED
    if (freeGame) {
      pointsChange = points;
      gamesPlayedInc = 1;
      gamesWonInc = 1;
      console.log(
        `🆓 Free game won. Points awarded: ${points}. Stats updated for ${user._id}`,
      );
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    // Tournament games
    if (gameType === GAME_TYPES.TOURNAMENT && tournamentPhase) {
      switch (tournamentPhase) {
        case TournamentPhase.TIMEOUT:
          console.log(`⏱️ Tournament timeout - no rewards for ${user._id}`);
          break;

        case TournamentPhase.ROUND_COMPLETE:
          pointsChange = points;
          gamesPlayedInc = 1;
          gamesWonInc = 1;
          console.log(
            `🎯 Round complete. Winner ${user._id} awarded ${points} points`,
          );
          break;

        case TournamentPhase.LEVEL_COMPLETE:
          pointsChange = points;
          gamesPlayedInc = 1;
          gamesWonInc = 1;
          console.log(
            `🎊 Level complete. Winner ${user._id} awarded ${points} points`,
          );
          break;

        case TournamentPhase.TOURNAMENT_COMPLETE:
          pointsChange = points;
          gamesPlayedInc = 1;
          gamesWonInc = 1;

          if (tournamentData?.grandPrize?.value) {
            balanceChange = tournamentData.grandPrize.value;
            grandPrizeAwarded = true;
            console.log(
              `🏆 TOURNAMENT COMPLETE! Winner ${user._id} receives grand prize: ${tournamentData.grandPrize.value}`,
            );
          }
          break;
      }
    } else {
      // Normal/Battle games: full rewards
      balanceChange = amount - charge;
      pointsChange = points;
      gamesPlayedInc = 1;
      gamesWonInc = 1;
      console.log(
        `💵 Normal game won. Balance: +${balanceChange}, Points: +${points}`,
      );
    }
  }
  // LOSER LOGIC
  else {
    if (zeroStake) {
      pointsChange = points;
      gamesPlayedInc = 1;
      balanceChange = 0;
      console.log(
        `🎮 Zero stake game lost. Points awarded: ${points}. Stats updated for ${user._id}`,
      );
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    // No-show scenarios
    if (isNoShow) {
      if (gameType !== GAME_TYPES.TOURNAMENT) {
        balanceChange = -(amount + charge);
        console.log(
          `❌ No-show penalty for ${user._id}. Balance deducted: ${
            amount + charge
          }`,
        );
      }
      return {
        balanceChange,
        pointsChange,
        gamesPlayedInc,
        gamesWonInc,
        grandPrizeAwarded,
      };
    }

    // Tournament games - no deductions (stakes handled at start)
    if (gameType === GAME_TYPES.TOURNAMENT) {
      if (tournamentPhase !== TournamentPhase.TIMEOUT) {
        pointsChange = points;
        gamesPlayedInc = 1;
        console.log(
          `🎮 Tournament lost. Points awarded: ${points} for ${user._id}`,
        );
      }
    } else {
      // Normal/Battle games: deduct balance + charge
      balanceChange = -(amount + charge);
      pointsChange = points;
      gamesPlayedInc = 1;

      if (freeGame) {
        console.log(
          `🆓 Free game lost. Balance deducted: ${
            amount + charge
          }, Points awarded: ${points}, Stats updated for ${user._id}`,
        );
      } else {
        console.log(
          `💸 Normal game lost. Balance deducted: ${
            amount + charge
          }, Points awarded: ${points} for ${user._id}`,
        );
      }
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

// ============================================
// MAIN ENDGAME FUNCTION
// ============================================
export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  // Clean up game state
  const pendingRequestId = gameState.pendingRequestId;
  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?._id) playerGameMap.delete(loser._id);
  clearAllTimeoutsForGame(gameId);

  const { gameType, stake } = gameState;
  const isNoShow = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeout = reason === 'TIMEOUT';

  handleNearbyPlayers(winner);
  if (loser?._id) handleNearbyPlayers(loser._id);

  let loserStake = null;
  let tournamentData = null;
  let tournamentPhase: TournamentPhase | null = null;
  let tournamentInfo: any = {};

  try {
    // Fetch users
    const userPromises = [
      User.findOne({ _id: winner }).select(
        '_id _id username avatar balance points gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
      ),
    ];
    if (loser?._id) {
      userPromises.push(
        User.findOne({ _id: loser._id }).select(
          '_id _id username avatar balance points gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
        ),
      );
    }

    const [winnerUser, loserUser] = await Promise.all(userPromises);
    if (!winnerUser) throw new Error(`Winner user not found: ${winner}`);
    if (loser?._id && !loserUser)
      throw new Error(`Loser user not found: ${loser._id}`);

    // ============================================
    // TOURNAMENT PROCESSING
    // ============================================
    if (gameType === GAME_TYPES.TOURNAMENT && gameState.tournamentId) {
      const tournament = await Tournament.findById(gameState.tournamentId);

      if (tournament && winnerUser && loserUser) {
        tournamentData = tournament;
        const isTournamentTimeout = isTimeout;

        const progressResult = await processTournamentProgress(
          gameState,
          winnerUser,
          loserUser,
          tournament,
          isTournamentTimeout,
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

    // ============================================
    // WINNER REWARDS
    // ============================================
    const winnerRewards = calculatePlayerRewards(
      winnerUser,
      true, // isWinner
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

    if (winnerRewards.gamesPlayedInc > 0) {
      winnerUser.winRate = Math.round(
        (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
      );
    }

    winnerUser.lastPlayed = new Date();
    await winnerUser.save();

    // ============================================
    // LOSER PENALTIES
    // ============================================
    if (loserUser) {
      const loserRewards = calculatePlayerRewards(
        loserUser,
        false, // isWinner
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

      if (loserRewards.gamesPlayedInc > 0) {
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

      // Validate new stake for non-tournament games
      if (!isNoShow && gameType !== GAME_TYPES.TOURNAMENT) {
        loserStake = await validateNewStake({
          balance: loserUser.balance,
          gameStake: stake.amount,
          userStake: loser?.stake.amount,
        });
      }

      loserUser.lastPlayed = new Date();
      await loserUser.save();
    }

    // ============================================
    // TOURNAMENT CONTINUATION LOGIC
    // ============================================
    const shouldContinueTournament =
      tournamentPhase === TournamentPhase.ROUND_COMPLETE &&
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentData &&
      loser?._id &&
      winnerUser &&
      loserUser;

    if (shouldContinueTournament) {
      console.log('🔄 Continuing tournament to next round...');

      if (pendingRequestId) {
        console.log(
          `🧹 Cleaning up pendingRequestId: ${pendingRequestId} before continuation`,
        );
        pendingRequests.delete(pendingRequestId);
      }

      setTimeout(async () => {
        await handleTournamentContinuation(
          gameState,
          winnerUser,
          loserUser,
          tournamentData,
          gameType,
        );
      }, 1000);
    } else if (
      tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
      tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE ||
      tournamentPhase === TournamentPhase.TIMEOUT
    ) {
      if (pendingRequestId) {
        console.log(
          `🧹 Cleaning up pendingRequestId: ${pendingRequestId} on ${tournamentPhase}`,
        );
        pendingRequests.delete(pendingRequestId);
      }
    } else if (gameType !== GAME_TYPES.TOURNAMENT && pendingRequestId) {
      console.log(
        `🧹 Cleaning up pendingRequestId: ${pendingRequestId} for non-tournament game`,
      );
      pendingRequests.delete(pendingRequestId);
    }
  } catch (err) {
    console.error('❌ Failed to process endGame:', err);

    if (pendingRequestId) {
      console.log(
        `🧹 Emergency cleanup of pendingRequestId: ${pendingRequestId} due to error`,
      );
      pendingRequests.delete(pendingRequestId);
    }
  }

  // ============================================
  // SEND GAME OVER STATE
  // ============================================
  const gameOverState = {
    winner,
    loser: loser?._id,
    reason,
    stake: gameState.stake,
    loserStake,
    isNoShowScenario: isNoShow,
    gameType,
    tournamentData: tournamentData
      ? {
          id: tournamentData._id,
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

  if (pendingRequestId) {
    console.log(
      `🧹 Final cleanup of pendingRequestId: ${pendingRequestId} before gameState deletion`,
    );
    pendingRequests.delete(pendingRequestId);
  }

  gameStates.delete(gameId);

  console.log('======', gameOverState);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);

    const payload = {
      type: WebSocketMessageType.GAME_OVER,
      data: {
        gameState: {
          ...safeGameState,
          status: 'GAME_OVER',
          gameOverState,
        },
      },
    };

    deleteGameSession(gameId);

    if (client?.ws?.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch (err) {
        console.error(`Failed to send GAME_OVER to ${playerId}:`, err);
      }
    } else {
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: 'GAME_OVER',
        gameOverState,
      });
    }
  });
};
