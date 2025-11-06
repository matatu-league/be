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

const AI_BOT_POINTS = 0.25; // Fixed points for AI bots per game

export interface PlayerInfo {
  uid: string;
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
      '_id uid username avatar balance points gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
    ),
  ];
  if (loser) {
    userPromises.push(
      User.findOne({ uid: loser.uid }).select(
        '_id uid username avatar balance points gamesPlayed gamesWon winRate lastPlayed tournamentProgress',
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

    const filtered = user.tournamentProgress.filter(
      (tp) => tp.tournamentId.toString() !== tournamentId.toString(),
    );
    
    // Clear the array and push filtered items back
    user.tournamentProgress = [] as any;
    filtered.forEach(item => user.tournamentProgress.push(item));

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

const isAIBot = (playerId: string, gameState: any): boolean => {
  const playerInfo = gameState.players?.[playerId];
  return playerInfo?.isAI === true;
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
  

  clearTournamentProgress('zy3OEw5wQNhGMLuxGZ3ekkYvY7X2', '68fd3b034d9042d898c0b224');

  let loserStake = null;
  const isNoShowScenario =
    reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeoutScenario = reason === 'TIMEOUT';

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

  // Check if this is a free game (0 amount)
  const isFreeGame = amount === 0;

  // Check if this is a tournament timeout - if so, end the entire tournament
  const isTournamentTimeout =
    gameType === GAME_TYPES.TOURNAMENT && isTimeoutScenario;

  // Check if winner or loser is AI bot
  const winnerIsAI = isAIBot(winner, gameState);
  const loserIsAI = loser?.uid ? isAIBot(loser.uid, gameState) : false;

  try {
    const { winnerUser, loserUser } = await updateUserBalances(
      gameState,
      winner,
      loser,
      reason,
      isNoShowScenario,
    );

    // ============================================
    // TOURNAMENT PROGRESS TRACKING
    // ============================================
    if (gameType === GAME_TYPES.TOURNAMENT && gameState.tournamentId) {
      const tournament = await Tournament.findById(gameState.tournamentId);
    
      if (isTournamentTimeout) {
        // Tournament timeout: Clear progress and mark as complete
        console.log(
          `⏱️ Tournament timeout detected. Ending tournament ${gameState.tournamentId}`,
        );
    
        await clearTournamentProgress(winner, gameState.tournamentId);
        if (loser?.uid) {
          await clearTournamentProgress(loser.uid, gameState.tournamentId);
        }
    
        tournamentCompleted = true;
        isMatchComplete = true;
        tournamentData = tournament;
    
        console.log(
          `Tournament ${gameState.tournamentId} ended due to timeout. Progress cleared for both players.`,
        );
      } else if (tournament && winnerUser && loserUser) {
        // Normal tournament flow (non-timeout)
        tournamentData = tournament;
        requiredWins = getRequiredWins(tournament.matchFormat);
    
        // Load winner's tournament progress
        const winnerTournamentProgressIndex =
          winnerUser.tournamentProgress.findIndex(
            (tp) => tp.tournamentId.toString() === gameState.tournamentId.toString(),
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
    
        // Update tournament progress
        const tournamentResult = await updateTournamentProgress(
          gameState,
          winnerUser,
          loserUser,
          tournament,
        );
    
        console.log('📊 Tournament Result:', willMatchBeComplete, tournamentResult);
    
        tournamentCompleted = !!tournamentResult.tournamentCompleted;
        grandPrizeAwarded = !!tournamentResult.grandPrizeAwarded;
        winnerNewLevel = tournamentResult.winnerNewLevel ?? null;
        loserResetToLevel = tournamentResult.loserResetToLevel ?? null;
        matchWinner = tournamentResult.matchWinner ?? null;
        isMatchComplete = !tournamentResult.matchInProgress || willMatchBeComplete;
    
        currentScores = {
          [winnerUser.uid]: newWinnerScore,
          [loserUser.uid]: newLoserScore,
        };
    
        // Clear progress only if tournament is fully completed
        if (tournamentCompleted) {
          console.log(
            `✅ Tournament ${gameState.tournamentId} completed. Clearing progress for players.`,
          );
          await clearTournamentProgress(winner, gameState.tournamentId);
          if (loser?.uid) {
            await clearTournamentProgress(loser.uid, gameState.tournamentId);
          }
        } else {
          console.log(
            `⏳ Tournament ${gameState.tournamentId} in progress. Preserving tournament progress for continuation.`,
          );
        }
      } else {
        console.warn(`⚠️ Tournament or users missing for id ${gameState.tournamentId}.`);
      }
    }

    // ============================================
    // WINNER REWARDS - AWARD ONLY
    // ============================================
    if (winnerUser) {
      if (winnerIsAI) {
        // AI Bot: Fixed points only
        winnerUser.points += AI_BOT_POINTS;
        console.log(`🤖 AI Bot ${winnerUser.uid} awarded ${AI_BOT_POINTS} points`);
      } else if (!isNoShowScenario && !isFreeGame) {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // TOURNAMENT GAME - AWARD ONLY
          // if (!isTournamentTimeout) {
            // Award points for each round/level won
            winnerUser.points += points;
            console.log(`🎯 Tournament level won by ${winnerUser.uid}. Points awarded: ${points}`);

            // GRAND PRIZE: Only awarded when ENTIRE tournament is COMPLETED
            if (tournamentCompleted && tournamentData?.grandPrize) {
              winnerUser.balance += tournamentData.grandPrize.value;
              grandPrizeAwarded = true;
              console.log(
                `🏆 TOURNAMENT COMPLETED! Winner ${winnerUser.uid} receives grand prize: ${tournamentData.grandPrize.value}`,
              );
              console.log(`💰 New balance for ${winnerUser.uid}: ${winnerUser.balance}`);
            } else if (!tournamentCompleted) {
              console.log(
                `🎮 Tournament level complete. Winner ${winnerUser.uid} awarded ${points} points. Tournament continues to next level.`,
              );
            }
          // } else {
          //   console.log(`⏱️ Tournament timeout - no rewards for ${winnerUser.uid}`);
          // }
        } else {
          // NORMAL/BATTLE GAME: Balance + Points
          winnerUser.balance += amount - charge;
          winnerUser.points += points;
          console.log(
            `💵 Normal game won. Balance change: +${amount - charge}, Points: +${points}`,
          );
        }

        // Update stats (except on timeout)
        if (!isTournamentTimeout) {
          winnerUser.gamesPlayed += 1;
          winnerUser.gamesWon += 1;
          winnerUser.winRate = Math.round(
            (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
          );
        }
      } else if (isFreeGame && !isNoShowScenario) {
        // FREE GAME: Stats only
        winnerUser.gamesPlayed += 1;
        winnerUser.gamesWon += 1;
        winnerUser.winRate = Math.round(
          (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100,
        );
        console.log(`🆓 Free game won. Stats updated for ${winnerUser.uid}`);
      }
      
      winnerUser.lastPlayed = new Date();
      await winnerUser.save();
    }

    // ============================================
    // LOSER HANDLING
    // ============================================
    if (loserUser) {
      if (loserIsAI) {
        // AI Bot: Fixed points only
        loserUser.points += AI_BOT_POINTS;
        console.log(`🤖 AI Bot ${loserUser.uid} awarded ${AI_BOT_POINTS} points`);
      } else if (isNoShowScenario) {
        // NO-SHOW: Deduct balance for paid games only (non-tournament)
        if (!isFreeGame && gameType !== GAME_TYPES.TOURNAMENT) {
          loserUser.balance -= amount + charge;
          console.log(
            `❌ No-show penalty for ${loserUser.uid}. Balance deducted: ${amount + charge}`,
          );
        }
      } else if (isFreeGame) {
        // FREE GAME: Stats only
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
        console.log(`🆓 Free game lost. Stats updated for ${loserUser.uid}`);
      } else {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // TOURNAMENT: No balance deductions (stakes handled at initialization)
          if (!isTournamentTimeout) {
            console.log(
              `🎮 Tournament level lost by ${loserUser.uid}. No balance deductions in endGame.`,
            );
          } else {
            console.log(`⏱️ Tournament timeout - no changes for ${loserUser.uid}`);
          }
        } else {
          // NORMAL/BATTLE: Deduct balance + charge
          loserUser.balance -= amount + charge;
          console.log(
            `💸 Normal game lost. Balance deducted: ${amount + charge} for ${loserUser.uid}`,
          );
        }
      }

      // Award points and update stats (except no-show, timeout, free games, or AI)
      if (
        !isNoShowScenario &&
        !isTournamentTimeout &&
        !isFreeGame &&
        !loserIsAI
      ) {
        loserUser.points += points;
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

      // Validate new stake for non-tournament games
      if (
        !isNoShowScenario &&
        gameType !== GAME_TYPES.TOURNAMENT &&
        !isFreeGame
      ) {
        loserStake = await validateNewStake({
          balance: loserUser.balance,
          gameStake: gameState.stake.amount,
          userStake: loser?.stake.amount,
        });
      }

      loserUser.lastPlayed = new Date();
      await loserUser.save();
    }

    // ============================================
    // TOURNAMENT CONTINUATION
    // ============================================
    const hasPendingRequest =
      pendingRequestId && pendingRequests.has(pendingRequestId);

    const shouldContinueTournament =
      !isMatchComplete &&
      !tournamentCompleted &&
      !isTournamentTimeout &&
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentData &&
      loser?.uid &&
      winnerUser &&
      loserUser &&
      !hasPendingRequest;

    if (shouldContinueTournament) {
      console.log('🔄 Continuing tournament to next round...');
      setTimeout(async() => {
        await handleTournamentContinuation(
          gameState,
          winnerUser,
          loserUser,
          tournamentData,
          gameType,
        );
      }, 1000);
    } else if (hasPendingRequest) {
      console.log(
        `📋 Processing pending request ${pendingRequestId} after game ${gameId} ended`,
      );
      setTimeout(async() => {
        await handleTournamentContinuation(
          { ...gameState, pendingRequestId },
          winnerUser,
          loserUser,
          tournamentData,
          gameType,
        );
      }, 1000);
    }
  } catch (err) {
    console.error('❌ Failed to update balances:', err);
  }

  // Force isMatchComplete to true if tournament timed out
  if (isTournamentTimeout) {
    isMatchComplete = true;
  }

  const isTournamentRoundComplete =
    gameType === GAME_TYPES.TOURNAMENT &&
    !isMatchComplete &&
    !isTournamentTimeout;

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