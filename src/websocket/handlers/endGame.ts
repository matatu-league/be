import User from '../../models/User';
import Tournament from '../../models/Tournament';
import { WebSocketMessageType } from '../../types/messageTypes';
import {
  clients,
  gameStates,
  missedGameResults,
  playerGameMap,
} from '../state';
import {
  updateTournamentProgress,
  handleTournamentContinuation,
} from './tournaments/updateTournamentProgress';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';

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

interface HandleGameRequestAcceptedProps {
  ws: any;
  data: {
    requestId: string;
  };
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

export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);

  if (!gameState) return;

  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?.uid) {
    playerGameMap.delete(loser.uid);
  }

  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};
  const { gameType } = gameState;

  handleNearbyPlayers(winner);
  if (loser?.uid) {
    handleNearbyPlayers(loser.uid);
  }

  let loserStake = null;
  const isNoShowScenario =
    reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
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
      if (tournament && winnerUser && loserUser) {
        tournamentData = tournament;
        requiredWins = getRequiredWins(tournament.matchFormat);

        console.log(
          '===========requiredWins============',
          loserUser,
          requiredWins,
          tournamentData,
        );

        // Get tournament progress to check current scores BEFORE update
        const winnerTournamentProgressIndex =
          winnerUser.tournamentProgress.findIndex(
            (tp) =>
              tp.tournamentId.toString() === gameState.tournamentId.toString(),
          );

        let currentWinnerScore = 0;
        let currentLoserScore = 0;
        console.log('=======PROGRESS==========', winnerTournamentProgressIndex);
        if (winnerTournamentProgressIndex !== -1) {
          const winnerTournamentProgress =
            winnerUser.tournamentProgress[winnerTournamentProgressIndex];
          const winnerLevelData = winnerTournamentProgress.levels.find(
            (l) => l.level === winnerTournamentProgress.currentLevel,
          );

          if (winnerLevelData && winnerLevelData.scores) {
            // Get scores before update
            currentWinnerScore =
              Number(winnerLevelData.scores[winnerUser.uid]) || 0;
            currentLoserScore =
              Number(winnerLevelData.scores[loserUser.uid]) || 0;

            currentRound = currentWinnerScore + currentLoserScore + 1; // Current round being played
          }
        }

        // Calculate what the scores WILL BE after this game
        const newWinnerScore = currentWinnerScore + 1;
        const newLoserScore = currentLoserScore;

        // Check if THIS game will complete the match (either player reaches required wins)
        const willMatchBeComplete =
          newWinnerScore >= requiredWins || newLoserScore >= requiredWins;

        // Now update the tournament progress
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

        // Set the match complete flag
        isMatchComplete = willMatchBeComplete;

        // Set current scores to the NEW scores (after update)
        currentScores = {
          [winnerUser.uid]: newWinnerScore,
          [loserUser.uid]: newLoserScore,
        };

        // Award grand prize if tournament is completed
        if (tournamentCompleted && grandPrizeAwarded && tournament.grandPrize) {
          winnerUser.balance += tournament.grandPrize.value;
          console.log(`Grand prize of ${tournament.grandPrize} awarded to ${winnerUser.uid}`);
        }
      }
    }

    if (winnerUser) {
      if (!isNoShowScenario) {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // Tournament: Only award points, no balance changes (except grand prize handled above)
          winnerUser.points += points;
        } else {
          // Normal/Battle: Award stake amount minus charge, plus points
          winnerUser.balance += amount - charge;
          winnerUser.points += points;
        }

        winnerUser.gamesPlayed += 1;
        winnerUser.gamesWon += 1;
        winnerUser.winRate = Math.round(
          (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
        );
      }
      winnerUser.lastPlayed = new Date();
      await winnerUser.save();
    }

    if (loserUser) {
      if (isNoShowScenario) {
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
      } else {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // Tournament: Only deduct life if used
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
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

      if (!isNoShowScenario) {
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

    console.log('=============CONTINUATION CHECK===============', {
      isMatchComplete,
      tournamentCompleted,
      gameType,
      hasTournamentData: !!tournamentData,
      hasLoser: !!loser?.uid,
      hasWinnerUser: !!winnerUser,
      hasLoserUser: !!loserUser,
      currentScores,
      requiredWins,
    });

    // Modified condition: Continue if match is NOT complete AND tournament is not complete
    // This handles both single-level tournaments with multiple rounds and multi-level tournaments
    const shouldContinueTournament =
      !isMatchComplete &&
      !tournamentCompleted &&
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentData &&
      loser?.uid &&
      winnerUser &&
      loserUser;

    if (shouldContinueTournament) {
      console.log('=============TRIGGERING CONTINUATION===============', {
        isMatchComplete,
        tournamentCompleted,
        gameType,
        tournamentLevels:
          tournamentData?.levels || tournamentData?.tournamentCount,
        matchFormat: tournamentData?.matchFormat,
        currentScores,
      });

      await handleTournamentContinuation(
        gameState,
        winnerUser,
        loserUser,
        tournamentData,
        gameType,
      );
    } else {
      console.log('=============NO CONTINUATION NEEDED===============', {
        reason: isMatchComplete
          ? 'Match Complete'
          : tournamentCompleted
          ? 'Tournament Complete'
          : 'Other',
        isMatchComplete,
        tournamentCompleted,
      });
    }
  } catch (err) {
    console.error('Failed to update balances:', err);
  }

  // Build roundCompleteState for tournament games that aren't the last game
  const isTournamentRoundComplete =
    gameType === GAME_TYPES.TOURNAMENT && !isMatchComplete;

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

  // Always build gameOverState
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
    tournamentCompleted,
    grandPrizeAwarded,
    winnerNewLevel,
    loserResetToLevel,
    ...(gameType === GAME_TYPES.TOURNAMENT && currentScores
      ? {
          currentScores,
          currentRound,
          isMatchComplete,
          matchWinner,
        }
      : {}),
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { moveTimeout, waitTimeout, ...safeGameState } = gameState;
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