import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, gameStates, playerGameMap } from '../state';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';
import { GameStake } from '../types';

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
const SPECIAL_STAKE_AMOUNTS = [25, 50, 500];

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

  playerGameMap.delete(winner);
  if (loser?.uid) {
    playerGameMap.delete(loser.uid);
  }

  // Clear timeout if exists
  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  // Clear timeout if exists
  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};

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

  // Update balances
  try {
    const userPromises = [User.findOne({ uid: winner })];
    if (loser) {
      userPromises.push(User.findOne({ uid: loser.uid }));
    }

    const [winnerUser, loserUser] = await Promise.all(userPromises);

    if (winnerUser) {
      console.log(
        `Winner: ${winnerUser.username}, Used Life: ${winnerUsedLife}`,
      );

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

          if (isSpecialStake) {
            // Special stake: don't add any money, but still award points
            // Keep balance the same (no monetary reward for special stakes)
            winnerUser.points += points;
          } else {
            // Regular stake: add reduced reward plus points
            winnerUser.balance += amount + charge;
            winnerUser.points += points;
          }
        } else {
          if (isSpecialStake) {
            // Special stake: don't add any money, but still award points
            // Keep balance the same (no monetary reward for special stakes)
            winnerUser.points += points;
          } else {
            // Regular stake: add normal reward plus points
            winnerUser.balance += amount - charge;
            winnerUser.points += points;
          }
        }
      }

      // Update game statistics (only if it's not a no-show)
      if (!isNoShowScenario) {
        // Points are already added above in the balance section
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
      console.log(`Loser: Used Life: ${loserUsedLife}`);

      if (isNoShowScenario) {
        // No show scenario - don't deduct money, but handle life usage
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
        // Don't change balance for no-show scenarios
      } else {
        // Normal game completion - always deduct amount regardless of stake type
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        } else {
          // Deduct amount for both special and regular stakes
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
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  allPlayers.forEach((playerId) => {
    let client = clients.get(playerId);
    if (client) {
      client.stake = gameState.stake;

      // Create a shallow clone of gameState without circular Timeout properties
      const { moveTimeout, waitTimeout, ...safeGameState } = gameState;

      console.log(`Sending GAME_OVER`, {
        ...safeGameState,
        // status: 'GAME_OVER',
        gameOverState,
      });

      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_OVER,
          data: {
            gameState: {
              ...safeGameState,
              status: 'GAME_OVER',
              gameOverState,
            },
          },
        }),
      );
    }
  });

  // Clean up game state
  setTimeout(() => {
    gameStates.delete(gameId);
  }, 5000);
};
