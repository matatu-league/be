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
import { clearAllTimeoutsForGame, validateNewStake } from '../wsUtil';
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
  winner,
  loser,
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
  const winnerUsedLife = gameState.players[winner]?.hasUsedLife || false;
  const loserUsedLife = loser?.uid
    ? gameState.players[loser.uid]?.hasUsedLife || false
    : false;

  let tournamentData = null;
  let tournamentCompleted = false;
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

        tournamentCompleted = tournamentResult.tournamentCompleted;
        winnerNewLevel = tournamentResult.winnerNewLevel;
        loserResetToLevel = tournamentResult.loserResetToLevel;
        matchWinner = tournamentResult.matchWinner;

        isMatchComplete = willMatchBeComplete;

        currentScores = {
          [winnerUser.uid]: newWinnerScore,
          [loserUser.uid]: newLoserScore,
        };
      }
    }

    // ========================================
    // CENTRALIZED BALANCE UPDATE LOGIC
    // ========================================

    if (!isNoShowScenario) {
      // BOTH players pay charge (fee) regardless of outcome
      winnerUser.balance -= charge;
      if (loserUser) {
        loserUser.balance -= charge;
      }

      // BOTH players receive points regardless of outcome
      winnerUser.points += points;
      if (loserUser) {
        loserUser.points += points;
      }

      if (gameType === GAME_TYPES.TOURNAMENT) {
        // TOURNAMENT GAME
        
        // Winner gets stake amount only if they won the match
        if (isMatchComplete && matchWinner === winnerUser.uid) {
          if (winnerUsedLife) {
            // Winner used life: Only stake amount, no additional balance
            // (Charge already deducted above)
          } else {
            // Winner didn't use life: Add stake amount
            winnerUser.balance += amount;
          }

          // Check if tournament is completed (reached final level)
          if (tournamentCompleted) {
            // Winner gets additional stake amount as grand prize
            if (winnerUsedLife) {
              // Even with life used, they get the grand prize stake
              winnerUser.balance += amount;
            } else {
              // Without life, they already got one stake, add another
              winnerUser.balance += amount;
            }
          }
        }

        // Loser loses stake amount only if they lost the match
        if (isMatchComplete && matchWinner === winnerUser.uid) {
          if (loserUser) {
            if (loserUsedLife) {
              // Loser used life: Deduct life instead of stake
              loserUser.lives = Math.max(0, loserUser.lives - 1);
            } else {
              // Loser didn't use life: Deduct stake amount
              loserUser.balance -= amount;
            }
          }
        }

      } else {
        // NORMAL or BATTLE GAME
        
        // Winner
        if (winnerUsedLife) {
          // Winner used life: Only gets points (no balance change except charge already deducted)
        } else {
          // Winner didn't use life: Add stake amount (charge already deducted)
          winnerUser.balance += amount;
        }

        // Loser
        if (loserUser) {
          if (loserUsedLife) {
            // Loser used life: Deduct life (balance only has charge deducted)
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          } else {
            // Loser didn't use life: Deduct stake amount (charge already deducted)
            loserUser.balance -= amount;
          }
        }
      }

      // Update game statistics
      winnerUser.gamesPlayed += 1;
      winnerUser.gamesWon += 1;
      winnerUser.winRate = Math.round(
        (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
      );

      if (loserUser) {
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

    } else {
      // NO-SHOW SCENARIO
      // Only deduct life if player used one
      if (loserUser && loserUsedLife) {
        loserUser.lives = Math.max(0, loserUser.lives - 1);
      }
    }

    // Update last played timestamp
    winnerUser.lastPlayed = new Date();
    if (loserUser) {
      loserUser.lastPlayed = new Date();
    }

    // Save all changes to database
    await winnerUser.save();
    if (loserUser) {
      await loserUser.save();
    }

    // Calculate new stake for loser (for non-tournament games)
    if (!isNoShowScenario && gameType !== GAME_TYPES.TOURNAMENT && loserUser) {
      loserStake = await validateNewStake({
        balance: loserUser.balance,
        gameStake: gameState.stake.amount,
        userStake: loser?.stake.amount,
        hasUsedLife: loserUsedLife,
      });
    }

    // Handle tournament continuation if needed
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
    }

  } catch (err) {
    console.error('Failed to update balances:', err);
  }

  // Prepare game over state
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
        }
      : null,
    tournamentCompleted,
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
  const { waitTimeout, ...safeGameState } = gameState;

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