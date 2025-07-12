import { log } from 'node:console';
import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, gameStates, playerGameMap } from '../state';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';

interface EndGameProps {
  gameId: string;
  winner: string;
  loser?: string;
  reason: string;
  additionalData?: Record<string, any>;
}

// Implementation
export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);
  console.log('GAME_OVER 0000');
  
  if (!gameState) return;
  
  // playerGameMap.delete(winner);
  if (loser) {
    // playerGameMap.delete(loser);
  }

  // Clear timeout if exists
  if (gameState.moveTimeout) {
    // clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  // Clear timeout if exists
  if (gameState.waitTimeout) {
    // clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};
  
  handleNearbyPlayers(winner);
  if (loser) {
    handleNearbyPlayers(loser);
  }

  let loserStake = null;

  // Check if this is a "no show" scenario - don't deduct money from anyone
  const isNoShowScenario = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';

  // Update balances
  try {
    const userPromises = [User.findOne({ uid: winner })];
    if (loser) {
      userPromises.push(User.findOne({ uid: loser }));
    }

    const [winnerUser, loserUser] = await Promise.all(userPromises);

    if (winnerUser) {
      // Check if winner used life from gameState meta
      const winnerUsedLife = gameState.players[winner]?.hasUsedLife || false;

      if (isNoShowScenario) {
        // No show scenario - don't deduct money, but handle life usage
        if (winnerUsedLife) {
          winnerUser.lives = Math.max(0, winnerUser.lives - 1);
        }
        // Don't change balance for no-show scenarios
      } else {
        // Normal game completion
        if (winnerUsedLife) {
          winnerUser.lives = Math.max(0, winnerUser.lives - 1);
          winnerUser.balance += amount + charge; // Reduced reward
        } else {
          winnerUser.balance += amount - charge;
        }
      }

      // Update game statistics (only if it's not a no-show)
      if (!isNoShowScenario) {
        winnerUser.points += points;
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
      // Check if loser used life from gameState meta
      const loserUsedLife = gameState.players[loser!]?.hasUsedLife || false;

      if (isNoShowScenario) {
        // No show scenario - don't deduct money, but handle life usage
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
        // Don't change balance for no-show scenarios
      } else {
        // Normal game completion
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        } else {
          loserUser.balance -= amount + charge;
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

      // Only validate new stake if balance was actually changed
      if (!isNoShowScenario) {
        loserStake = await validateNewStake(loserUser.balance, loserUsedLife);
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
    loser,
    reason,
    stake: gameState.stake,
    loserStake,
    isNoShowScenario, // Add this flag for frontend handling
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  allPlayers.forEach((playerId) => {
    let client = clients.get(playerId);
    if (client) {
      client.stake = gameState.stake;
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: { 
            gameState: { 
              ...gameState, 
              gameOverState 
            } 
          },
        }),
      );
    }
  });

  // Clean up game state
  setTimeout(() => {
    // gameStates.delete(gameId);
  }, 5000);
};