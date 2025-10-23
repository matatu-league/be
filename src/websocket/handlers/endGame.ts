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

const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE',
};

export interface PlayerInfo {
  uid: string;
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  lives: number;
  isAI: boolean;
  hasUsedLife?: boolean;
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
    uid: string;
    stake: GameStake;
  };
  reason: string;
  additionalData?: Record<string, any>;
}

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

const updateUserBalances = async (
  gameState,
  winner,
  loser,
  reason,
  isNoShowScenario,
) => {
  const userPromises = [
    User.findOne({ uid: winner }).select(
      '_id uid username avatar balance points lives gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
    ),
  ];
  if (loser) {
    userPromises.push(
      User.findOne({ uid: loser.uid }).select(
        '_id uid username avatar balance points lives gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
      ),
    );
  }

  const [winnerUser, loserUser] = await Promise.all(userPromises);

  if (!winnerUser) {
    throw new Error(`Winner user not found: ${winner}`);
  }
  if (loser && !loserUser) {
    throw new Error(`Loser user not found: ${loser.uid}`);
  }

  return { winnerUser, loserUser };
};

const clearTournamentProgress = async (
  userId: string,
  tournamentId: string,
) => {
  try {
    const user = await User.findOne({ uid: userId });
    if (!user) return;

    user.tournamentProgress = user.tournamentProgress.filter(
      (tp) => tp.tournamentId.toString() !== tournamentId.toString(),
    );

    await user.save();
    console.log(`Cleared tournament progress for user ${userId} in tournament ${tournamentId}`);
  } catch (err) {
    console.error(`Failed to clear tournament progress for user ${userId}:`, err);
  }
};

export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);

  if (!gameState) return;

  // Store pending request ID before cleaning up game state
  const pendingRequestId = gameState.pendingRequestId;

  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?.uid) {
    playerGameMap.delete(loser.uid);
  }

  clearAllTimeoutsForGame(gameId);

  const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};
  const { gameType } = gameState;

  handleNearbyPlayers(winner);
  if (loser?.uid) {
    handleNearbyPlayers(loser.uid);
  }

  let loserStake = null;
  const isNoShowScenario =
    reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeoutScenario = reason === 'TIMEOUT';
  const winnerUsedLife = gameState.players[winner]?.hasUsedLife || false;
  const loserUsedLife = loser?.uid
    ? gameState.players[loser.uid]?.hasUsedLife || false
    : false;

  let tournamentData = null;
  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;
  let isMatchComplete = false;
  let currentScores = null;
  let currentRound = 0;
  let requiredWins = 0;
  let matchWinner = null;

  // Check if this is a tournament timeout - if so, end the entire tournament
  const isTournamentTimeout = gameType === GAME_TYPES.TOURNAMENT && isTimeoutScenario;

  try {
    const { winnerUser, loserUser } = await updateUserBalances(
      gameState,
      winner,
      loser,
      reason,
      isNoShowScenario,
    );

    if (gameType === GAME_TYPES.TOURNAMENT && gameState.tournamentId) {
      const tournament = await Tournament.findById(gameState.tournamentId);
      
      // If it's a timeout, clear tournament progress for both players
      if (isTournamentTimeout) {
        console.log(`Tournament timeout detected. Ending tournament ${gameState.tournamentId}`);
        
        await clearTournamentProgress(winner, gameState.tournamentId);
        if (loser?.uid) {
          await clearTournamentProgress(loser.uid, gameState.tournamentId);
        }

        // Mark tournament as completed due to timeout
        tournamentCompleted = true;
        isMatchComplete = true;
        tournamentData = tournament;
        
        console.log(`Tournament ${gameState.tournamentId} ended due to timeout. Progress cleared for all players.`);
      } else if (tournament && winnerUser && loserUser) {
        // Normal tournament flow (non-timeout)
        tournamentData = tournament;
        requiredWins = getRequiredWins(tournament.matchFormat);

        const winnerTournamentProgressIndex =
          winnerUser.tournamentProgress.findIndex(
            (tp) =>
              tp.tournamentId.toString() === gameState.tournamentId.toString(),
          );

        let currentWinnerScore = 0;
        let currentLoserScore = 0;

        if (winnerTournamentProgressIndex !== -1) {
          const winnerTournamentProgress =
            winnerUser.tournamentProgress[winnerTournamentProgressIndex];
          const winnerLevelData = winnerTournamentProgress.levels.find(
            (l) => l.level === winnerTournamentProgress.currentLevel,
          );

          if (winnerLevelData && winnerLevelData.scores) {
            currentWinnerScore =
              Number(winnerLevelData.scores[winnerUser.uid]) || 0;
            currentLoserScore =
              Number(winnerLevelData.scores[loserUser.uid]) || 0;

            currentRound = currentWinnerScore + currentLoserScore + 1;
          }
        }

        const newWinnerScore = currentWinnerScore + 1;
        const newLoserScore = currentLoserScore;

        const willMatchBeComplete =
          newWinnerScore >= requiredWins || newLoserScore >= requiredWins;

        const tournamentResult = await updateTournamentProgress(
          gameState,
          winnerUser,
          loserUser,
          tournament,
        );

        console.log(
          '======tournamentResult======',
          willMatchBeComplete,
          tournamentResult,
        );

        tournamentCompleted = tournamentResult.tournamentCompleted;
        grandPrizeAwarded = tournamentResult.grandPrizeAwarded;
        winnerNewLevel = tournamentResult.winnerNewLevel;
        loserResetToLevel = tournamentResult.loserResetToLevel;
        matchWinner = tournamentResult.matchWinner;

        isMatchComplete = willMatchBeComplete;

        currentScores = {
          [winnerUser.uid]: newWinnerScore,
          [loserUser.uid]: newLoserScore,
        };
      }

      // Clear tournament progress when any tournament game ends
      console.log(`Clearing tournament progress for both players after game end`);
      await clearTournamentProgress(winner, gameState.tournamentId);
      if (loser?.uid) {
        await clearTournamentProgress(loser.uid, gameState.tournamentId);
      }
    }

    // WINNER LOGIC
    if (winnerUser) {
      if (!isNoShowScenario) {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // If timeout, no points or balance changes
          if (!isTournamentTimeout) {
            // Tournament: Only award points during normal rounds
            winnerUser.points += points;

            // If tournament is complete, winner gets stake amount minus charge
            if (tournamentCompleted) {
              const netWinnings = amount - charge;
              winnerUser.balance += netWinnings;
              console.log(
                `Tournament completed! Winner ${winnerUser.uid} receives stake amount (${amount}) minus charge (${charge}). Net: ${netWinnings}`,
              );
            }
          }
        } else {
          // Normal/Battle games
          if (winnerUsedLife) {
            // Winner used life: ONLY get points, NO balance/coins added
            winnerUser.points += points;
          } else {
            // Winner didn't use life: Get balance + points
            winnerUser.balance += amount - charge;
            winnerUser.points += points;
          }
        }

        if (!isTournamentTimeout) {
          winnerUser.gamesPlayed += 1;
          winnerUser.gamesWon += 1;
          winnerUser.winRate = Math.round(
            (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
          );
        }
      }
      winnerUser.lastPlayed = new Date();
      await winnerUser.save();
    }

    // LOSER LOGIC
    if (loserUser) {
      if (isNoShowScenario) {
        // No-show: Only deduct life if they used one
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
      } else {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // If timeout, no changes
          if (!isTournamentTimeout) {
            // Tournament: Only deduct life if used during normal rounds
            if (loserUsedLife) {
              loserUser.lives = Math.max(0, loserUser.lives - 1);
            }

            // If tournament is complete, deduct stake amount and charge from loser
            if (tournamentCompleted) {
              const totalDeduction = amount + charge;
              loserUser.balance -= totalDeduction;
              console.log(
                `Tournament completed! Deducted stake amount (${amount}) and charge (${charge}) from loser ${loserUser.uid}. Total: ${totalDeduction}`,
              );
            }
          }
        } else {
          // Normal/Battle: Deduct life if used, otherwise deduct balance + charge
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          } else {
            loserUser.balance -= amount + charge;
          }
        }
      }

      if (!isNoShowScenario && !isTournamentTimeout) {
        // Loser always gets points (whether they used life or not)
        loserUser.points += points;
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

      if (!isNoShowScenario && gameType !== GAME_TYPES.TOURNAMENT) {
        loserStake = await validateNewStake({
          balance: loserUser.balance,
          gameStake: gameState.stake.amount,
          userStake: loser?.stake.amount,
          hasUsedLife: loserUsedLife,
        });
      }

      loserUser.lastPlayed = new Date();
      await loserUser.save();
    }

    // Check if there's a pending request to process
    const hasPendingRequest = pendingRequestId && pendingRequests.has(pendingRequestId);

    // Determine if we should continue with normal tournament continuation or pending request
    const shouldContinueTournament =
      !isMatchComplete &&
      !tournamentCompleted &&
      !isTournamentTimeout &&
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentData &&
      loser?.uid &&
      winnerUser &&
      loserUser &&
      !hasPendingRequest; // Don't continue normal tournament if there's a pending request

    if (shouldContinueTournament) {
      await handleTournamentContinuation(
        gameState,
        winnerUser,
        loserUser,
        tournamentData,
        gameType,
      );
    } else if (hasPendingRequest) {
      // Process pending request instead of normal continuation
      console.log(`Processing pending request ${pendingRequestId} after game ${gameId} ended`);
      
      // Pass the pending request to continuation handler
      // The continuation handler will check for pendingRequestId and process it
      await handleTournamentContinuation(
        { ...gameState, pendingRequestId },
        winnerUser,
        loserUser,
        tournamentData,
        gameType,
      );
    }
  } catch (err) {
    console.error('Failed to update balances:', err);
  }

  // Force isMatchComplete to true if tournament timed out
  if (isTournamentTimeout) {
    isMatchComplete = true;
  }

  const isTournamentRoundComplete =
    gameType === GAME_TYPES.TOURNAMENT && !isMatchComplete && !isTournamentTimeout;

  let roundCompleteState = null;

  if (isTournamentRoundComplete) {
    const nextRoundNumber = currentRound + 1;
    const prevRoundWinner = winner;

    roundCompleteState = {
      winner,
      loser: loser?.uid,
      reason,
      stake: gameState.stake,
      isNoShowScenario,
      winnerUsedLife,
      loserUsedLife,
      gameType,
      tournamentData: tournamentData
        ? {
            id: tournamentData._id,
            name: tournamentData.name,
            levels: tournamentData.levels,
            grandPrize: tournamentData.grandPrize,
            matchFormat: tournamentData.matchFormat,
            requiredWins,
          }
        : null,
      currentScores,
      currentRound,
      nextRound: nextRoundNumber,
      prevRoundWinner,
      isMatchComplete: false,
      ...additionalData,
    };
  }

  const gameOverState = {
    winner,
    loser: loser?.uid,
    reason,
    stake: gameState.stake,
    loserStake,
    isNoShowScenario,
    winnerUsedLife,
    loserUsedLife,
    gameType,
    tournamentData: tournamentData
      ? {
          id: tournamentData._id,
          name: tournamentData.name,
          levels: tournamentData.levels,
          grandPrize: tournamentData.grandPrize,
        }
      : null,
    tournamentCompleted: isTournamentTimeout ? true : tournamentCompleted,
    tournamentEndedByTimeout: isTournamentTimeout,
    grandPrizeAwarded,
    winnerNewLevel,
    loserResetToLevel,
    ...(gameType === GAME_TYPES.TOURNAMENT && currentScores
      ? {
          currentScores,
          currentRound,
          isMatchComplete: isTournamentTimeout ? true : isMatchComplete,
          matchWinner,
        }
      : {}),
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { waitTimeout, pendingRequestId: _, ...safeGameState } = gameState;

  gameStates.delete(gameId);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);

    const messageType = WebSocketMessageType.GAME_OVER;

    const statusType = 'GAME_OVER';

    const payload = {
      type: messageType,
      data: {
        gameState: {
          ...safeGameState,
          status: statusType,
          gameOverState,
        },
      },
    };

    deleteGameSession(gameId);

    if (client && client.ws && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch (err) {
        console.error(`Failed to send ${statusType} to ${playerId}:`, err);
      }
    } else {
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: statusType,
        gameOverState,
        ...(roundCompleteState ? { roundCompleteState } : {}),
      });
    }
  });
};