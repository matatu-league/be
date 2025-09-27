import User from '../../models/User';
import Tournament from '../../models/Tournament';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, gameStates, missedGameResults, playerGameMap } from '../state';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
import { attemptAutoCreateForBothPlayers } from '../../utils/autoCreateTournamentGame';


// Game type constants
const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE'
};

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

// Special stake amounts that don't add money when winning
const SPECIAL_STAKE_AMOUNTS = [25, 50, 100];

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

// Implementation
export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  // if (loser.uid.match('ai_bot') || winner.match('ai_bot')) {
  //   return;
  // }

  const gameState = gameStates.get(gameId);
  console.log('GAME_OVER 0000', reason, gameStates.size, gameStates.keys());

  if (!gameState) return;

  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?.uid) {
    playerGameMap.delete(loser.uid);
  }

  // Clear timeouts if they exist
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

  // Check if this is a special stake amount
  const isSpecialStake = SPECIAL_STAKE_AMOUNTS.includes(amount);

  handleNearbyPlayers(winner);
  if (loser?.uid) {
    handleNearbyPlayers(loser.uid);
  }

  let loserStake = null;

  // Check if this is a "no show" scenario - don't deduct money from anyone
  const isNoShowScenario =
    reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';

  // Extract life usage information before processing
  const winnerUsedLife = gameState.players[winner]?.hasUsedLife || false;
  const loserUsedLife = loser?.uid
    ? gameState.players[loser.uid]?.hasUsedLife || false
    : false;

  // Tournament-specific variables
  let tournamentData = null;
  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;

  // Update balances
  try {
    const userPromises = [User.findOne({ uid: winner })];
    if (loser) {
      userPromises.push(User.findOne({ uid: loser.uid }));
    }

    const [winnerUser, loserUser] = await Promise.all(userPromises);

    // Handle tournament logic
    if (gameType === GAME_TYPES.TOURNAMENT && gameState.tournamentId) {
      const tournament = await Tournament.findById(gameState.tournamentId);
      if (tournament) {
        tournamentData = tournament;
    
        const requiredWins = getRequiredWins(tournament.matchFormat);
    
        // Update winner's tournamentProgress scores
        if (winnerUser) {
          const winnerTournamentProgress = winnerUser.tournamentProgress.find(
            tp => tp.tournamentId.toString() === gameState.tournamentId.toString()
          );
    
          if (winnerTournamentProgress) {
            const currentLevelData = winnerTournamentProgress.timeline.find(
              l => l.level === winnerTournamentProgress.currentLevel
            );
    
            if (currentLevelData) {
              if (currentLevelData.opponent.userId?.toString() === loserUser?._id.toString()) {
                currentLevelData.scores.player += 1;
              } else {
                currentLevelData.scores.opponent += 1;
              }
    
              // Check if someone has won enough games
              const playerWins = currentLevelData.scores.player;
              const opponentWins = currentLevelData.scores.opponent;
    
              if (playerWins >= requiredWins || opponentWins >= requiredWins) {
                // Match is complete
                currentLevelData.status = "completed";

                if (playerWins > opponentWins) {
                  // ✅ Winner advances
                  if (winnerTournamentProgress.currentLevel >= tournament.levels) {
                    winnerTournamentProgress.status = "completed";
                    tournamentCompleted = true;
                    grandPrizeAwarded = true;
                    // Award grand prize
                    if (tournament.grandPrize.type === 'coins') {
                      winnerUser.balance += tournament.grandPrize.value;
                    } else if (tournament.grandPrize.type === 'points') {
                      winnerUser.points += tournament.grandPrize.value;
                    }
                  } else {
                    winnerTournamentProgress.currentLevel += 1;
                    winnerNewLevel = winnerTournamentProgress.currentLevel;
                  }
                } else {
                  // ❌ Winner actually lost the match - reset them
                  winnerTournamentProgress.currentLevel = 1;
                  winnerTournamentProgress.opponentsPlayed = [];
                  loserResetToLevel = 1;
                }
              } else {
                // Match still in progress → don't reset/advance levels yet
                console.log(`Tournament match ongoing. Score: ${playerWins}-${opponentWins}`);
              }
            }
            winnerTournamentProgress.lastUpdated = new Date();
          }
        }

        // Update loser's tournament progress if they exist
        if (loserUser) {
          const loserTournamentProgress = loserUser.tournamentProgress.find(
            tp => tp.tournamentId.toString() === gameState.tournamentId.toString()
          );

          if (loserTournamentProgress) {
            const currentLevelData = loserTournamentProgress.timeline.find(
              l => l.level === loserTournamentProgress.currentLevel
            );

            if (currentLevelData) {
              // Update loser's score (from their perspective)
              if (currentLevelData.opponent.userId?.toString() === winnerUser?._id.toString()) {
                currentLevelData.scores.opponent += 1;
              } else {
                currentLevelData.scores.player += 1;
              }

              // Check if match is complete for loser's perspective
              const playerWins = currentLevelData.scores.player;
              const opponentWins = currentLevelData.scores.opponent;

              if (playerWins >= requiredWins || opponentWins >= requiredWins) {
                currentLevelData.status = "completed";
                if (opponentWins > playerWins) {
                  // Loser lost the match - reset to level 1
                  loserTournamentProgress.currentLevel = 1;
                  loserTournamentProgress.opponentsPlayed = [];
                  loserResetToLevel = 1;
                } else {
                  // Loser actually won the match - advance
                  if (loserTournamentProgress.currentLevel >= tournament.levels) {
                    loserTournamentProgress.status = "completed";
                    // Award grand prize to the actual winner
                    if (tournament.grandPrize.type === 'coins') {
                      loserUser.balance += tournament.grandPrize.value;
                    } else if (tournament.grandPrize.type === 'points') {
                      loserUser.points += tournament.grandPrize.value;
                    }
                    grandPrizeAwarded = true;
                    tournamentCompleted = true;
                  } else {
                    loserTournamentProgress.currentLevel += 1;
                  }
                }
              }
            }
            loserTournamentProgress.lastUpdated = new Date();
          }
        }
      }
    }

    // Handle regular balance updates
    if (winnerUser) {
      if (!isNoShowScenario) {
        // For tournaments, don't add the stake amount to balance (only grand prize)
        if (gameType === GAME_TYPES.TOURNAMENT) {
          winnerUser.points += points; // Always add points
          // Grand prize already handled above if applicable
        } else {
          // Normal/Battle game completion
          if (isSpecialStake) {
            winnerUser.points += points; // only points for special stakes
            winnerUser.balance += amount;
          } else {
            winnerUser.balance += amount - charge;
            winnerUser.points += points;
          }
        }

        // Update game stats
        winnerUser.gamesPlayed += 1;
        winnerUser.gamesWon += 1;
        winnerUser.winRate = Math.round(
          (winnerUser.gamesWon / winnerUser.gamesPlayed) * 100
        );
      }
      winnerUser.lastPlayed = new Date();
      await winnerUser.save();
    }

    if (loserUser) {
      console.log(`Loser: Used Life: ${loserUsedLife}`);

      if (isNoShowScenario) {
        // No show scenario - don't deduct money, but handle life usage
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
        // Don't change balance for no-show scenarios
      } else {
        // For tournaments, don't deduct balance (tournament entry is separate)
        if (gameType === GAME_TYPES.TOURNAMENT) {
          // Only handle life usage for tournaments
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          }
        } else {
          // Normal/Battle game completion - deduct amount
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          } else {
            loserUser.balance -= amount + charge;
          }
        }
      }

      // Update game statistics (only if it's not a no-show)
      if (!isNoShowScenario) {
        loserUser.points += points;
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round(
          (loserUser.gamesWon / loserUser.gamesPlayed) * 100,
        );
      }

      // Only validate new stake if balance was actually changed (not for tournaments)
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
  } catch (err) {
    console.error('Failed to update balances:', err);
  }

  // Notify players
  const gameOverState = {
    winner,
    loser: loser?.uid,
    reason,
    stake: gameState.stake,
    loserStake,
    isNoShowScenario, // Add this flag for frontend handling
    isSpecialStake, // Add this flag to indicate special stake behavior
    winnerUsedLife, // Add winner life usage information
    loserUsedLife, // Add loser life usage information
    gameType, // Add game type
    // Tournament-specific data
    tournamentData: tournamentData ? {
      id: tournamentData._id,
      name: tournamentData.name,
      levels: tournamentData.levels,
      grandPrize: tournamentData.grandPrize
    } : null,
    tournamentCompleted,
    grandPrizeAwarded,
    winnerNewLevel, // New level for winner (null for non-tournament)
    loserResetToLevel, // Level loser was reset to (null for non-tournament)
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);

  const { moveTimeout, waitTimeout, ...safeGameState } = gameState;
  gameStates.delete(gameId);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);
  
    const gameOverPayload = {
      type: WebSocketMessageType.GAME_OVER,
      data: {
        gameState: {
          ...safeGameState,
          status: 'GAME_OVER',
          gameOverState,
        },
      },
    };
  
    if (client && client.ws && client.ws.readyState === WebSocket.OPEN) {
      // Online player → send directly
      try {
        client.ws.send(JSON.stringify(gameOverPayload));
      } catch (err) {
        console.error(`Failed to send GAME_OVER to ${playerId}:`, err);
      }
    } else {
      // Offline player → store for later retrieval
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: 'GAME_OVER',
        gameOverState,
      });
    }
  });

  // Log tournament completion and attempt auto-game creation
  if (tournamentCompleted) {
    console.log(`🏆 Tournament completed by ${winner}! Grand prize awarded: ${tournamentData.grandPrize.type} - ${tournamentData.grandPrize.value}`);
  } else if (gameType === GAME_TYPES.TOURNAMENT && tournamentData && loser?.uid) {
    // Tournament game ended but tournament not complete
    // Attempt to auto-create new games for both players if conditions are met
    setTimeout(async () => {
      await attemptAutoCreateForBothPlayers(
        winner,
        loser.uid,
        gameState.tournamentId,
        tournamentData
      );
    }, 2000); // Small delay to ensure game state is fully cleaned up
  }

  console.log(`Game ended: ${gameType} - Winner: ${winner}, Reason: ${reason}`);
};