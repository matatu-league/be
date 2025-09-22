import User from '../../models/User';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, gameStates, missedGameResults, playerGameMap } from '../state';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';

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

// Implementation
export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {

  const gameState = gameStates.get(gameId);
  console.log('GAME_OVER 0000',gameStates.size, gameStates.keys());


  if (!gameState) return;

  gameState.actions = [];
  gameState.chosenSuit = ''
  gameState.activePenaltyCount = 0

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
      console.log(`Winner: ${winnerUser.username}, Used Life: ${winnerUsedLife}`);

      if (!isNoShowScenario) {
        // Normal game completion
        if (isSpecialStake) {
          winnerUser.points += points; // only points for special stakes
          winnerUser.balance += amount;
        } else {
          winnerUser.balance += amount - charge;
          winnerUser.points += points;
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
  gameStates.set(gameState.gameId, {
    ...gameState,
    status: 'GAME_OVER',
    gameOverState,
  })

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

      // Offline player → store in missedGameResults
      console.log('===Offline player → store in missedGameResults===')
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: 'GAME_OVER',
        gameOverState,
      });
    }
  });
};
