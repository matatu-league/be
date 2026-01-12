// @ts-nocheck

import { WebSocket } from 'ws';
import { clients, gameStates, playerGameMap } from '../websocket/state';
import Tournament from '@common/models/Tournament';
import User from '@common/models/User';
import { initializeDeck } from './cardUtils';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { GAME_TYPES } from '../websocket/handlers/handleGameRequest';
import { GameStake } from '../websocket/types';
import { encryptJSON } from '.';
import { createGameSession } from '@common/models/GameSession';

interface AutoCreateTournamentGameProps {
  playerId: string;
  tournamentId: string;
  currentLevel: number;
}

export interface PlayerInfo {
  _id: string;
  username: string;
  avatar?: number;
  balance?: number;
  stake?: GameStake;
  isAI?: boolean;
  activeTheme: {
    id: string;
    price: number;
  };
}

export interface InitializeDeckParams {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  gameType: string | 'NORMAL' | 'TOURNAMENT';
  tournamentId?: string;
}

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

/**
 * Converts MongoDB User document to PlayerInfo interface
 */
const convertUserToPlayerInfo = (user: any, stake: GameStake): PlayerInfo => {
  // Find the active theme from the themes array
  const activeTheme = user.themes?.find((theme: any) => theme.active === true);

  return {
    _id: user._id,
    username: user.username || `Player${user.accountId}`,
    avatar: user.avatar || 1,
    balance: user.balance || 0,
    stake: stake,
    isAI: user.isAI || false,
    activeTheme: {
      id: activeTheme?.id || 'default',
      price: activeTheme?.price || 0,
    },
  };
};
/**
 * Automatically creates and starts a new tournament game if:
 * 1. Player has already played at least one game in current level
 * 2. The level is not yet complete (neither player has reached required wins)
 * 3. Both players are available and not in another game
 */
export const autoCreateTournamentGame = async ({
  playerId,
  tournamentId,
  currentLevel,
}: AutoCreateTournamentGameProps): Promise<boolean> => {
  try {
    // Check if player is already in a game
    if (playerGameMap.has(playerId)) {
      console.log(
        `Player ${playerId} is already in a game, cannot auto-create tournament game`,
      );
      return false;
    }

    // Get player and tournament data
    const [player, tournament] = await Promise.all([
      User.findOne({ _id: playerId }),
      Tournament.findById(tournamentId),
    ]);

    if (!player || !tournament) {
      console.log(
        `Player or tournament not found for auto-create: ${playerId}, ${tournamentId}`,
      );
      return false;
    }

    // Find player's tournament progress
    const playerTournamentProgress = player.tournamentProgress.find(
      (tp) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    if (
      !playerTournamentProgress ||
      playerTournamentProgress.currentLevel !== currentLevel
    ) {
      console.log(
        `Player tournament progress not found or level mismatch: ${playerId}`,
      );
      return false;
    }

    // Find current level data in levels
    const currentLevelData = playerTournamentProgress.levels.find(
      (l) => l.level === currentLevel,
    );

    if (!currentLevelData || !currentLevelData.opponent.userId) {
      console.log(
        `Current level data or opponent not found: ${playerId}, level ${currentLevel}`,
      );
      return false;
    }

    const requiredWins = getRequiredWins(tournament.matchFormat);
    // Fixed: Use object property access instead of Map.get()
    const playerWins = currentLevelData.scores[player._id] || 0;
    const opponentWins =
      currentLevelData.scores[currentLevelData.opponent.userId.toString()] || 0;

    // Check if level is already complete
    if (playerWins >= requiredWins || opponentWins >= requiredWins) {
      console.log(
        `Level ${currentLevel} already complete for player ${playerId}`,
      );
      return false;
    }

    // Check if at least one game has been played
    if (playerWins === 0 && opponentWins === 0) {
      console.log(
        `No games played yet in level ${currentLevel} for player ${playerId}`,
      );
      return false;
    }

    // Get opponent data
    const opponent = await User.findById(currentLevelData.opponent.userId);
    if (!opponent) {
      console.log(`Opponent not found: ${currentLevelData.opponent.userId}`);
      return false;
    }

    // Check if opponent is already in a game
    if (playerGameMap.has(opponent._id)) {
      console.log(
        `Opponent ${opponent._id} is already in a game, cannot auto-create tournament game`,
      );
      return false;
    }

    // Check if both players are online
    const playerClient = clients.get(playerId);
    const opponentClient = clients.get(opponent._id);

    if (
      !playerClient ||
      !opponentClient ||
      playerClient.ws.readyState !== WebSocket.OPEN ||
      opponentClient.ws.readyState !== WebSocket.OPEN
    ) {
      console.log(
        `One or both players are not online for auto-create: ${playerId}, ${opponent._id}`,
      );
      return false;
    }

    // Create tournament stake (no actual money exchange for tournaments)
    const tournamentStake: GameStake = {
      amount: 0, // No money exchange in tournaments
      charge: 0,
      points: 10, // Standard tournament points
    };

    // Convert MongoDB users to PlayerInfo objects
    const playerInfo = convertUserToPlayerInfo(player, tournamentStake);
    const opponentInfo = convertUserToPlayerInfo(opponent, tournamentStake);

    // Initialize the game with correct parameters
    const initParams: InitializeDeckParams = {
      user: playerInfo,
      opponent: opponentInfo,
      stake: tournamentStake,
      gameType: GAME_TYPES.TOURNAMENT,
      tournamentId: tournamentId,
    };

    const { gameState } = await initializeDeck(initParams);

    // Store game state
    playerGameMap.set(player._id, gameState.gameId);
    playerGameMap.set(opponent._id, gameState.gameId);
    gameStates.set(gameState.gameId, gameState);
    createGameSession(gameState);

    // Update current level status to "in_progress" if it was "pending"
    if (currentLevelData.status === 'pending') {
      currentLevelData.status = 'in_progress';
      await player.save();

      // Update opponent's levels as well
      const opponentTournamentProgress = opponent.tournamentProgress.find(
        (tp) => tp.tournamentId.toString() === tournamentId.toString(),
      );

      if (opponentTournamentProgress) {
        const opponentCurrentLevelData = opponentTournamentProgress.levels.find(
          (l) => l.level === currentLevel,
        );
        if (
          opponentCurrentLevelData &&
          opponentCurrentLevelData.status === 'pending'
        ) {
          opponentCurrentLevelData.status = 'in_progress';
          await opponent.save();
        }
      }
    }

    // Send game start message to both players
    const gameStartMessage = {
      type: WebSocketMessageType.START,
      data: {
        gameState: encryptJSON(gameState),
        message: `New tournament game automatically created! Level ${currentLevel} - Current score: ${playerWins}-${opponentWins}`,
        tournamentInfo: {
          name: tournament.name,
          level: currentLevel,
          currentScore: {
            player: playerWins,
            opponent: opponentWins,
          },
          requiredWins: requiredWins,
        },
      },
    };

    try {
      playerClient.ws.send(JSON.stringify(gameStartMessage));
      opponentClient.ws.send(JSON.stringify(gameStartMessage));
    } catch (error) {
      console.error('Failed to send auto-created game message:', error);

      // Clean up if message sending fails
      playerGameMap.delete(player._id);
      playerGameMap.delete(opponent._id);
      gameStates.delete(gameState.gameId);

      return false;
    }

    console.log(
      `🎮 Tournament game auto-created: ${gameState.gameId} for level ${currentLevel} (Score: ${playerWins}-${opponentWins})`,
    );
    return true;
  } catch (error) {
    console.error('Error in autoCreateTournamentGame:', error);
    return false;
  }
};

/**
 * Helper function to check if auto-game creation should be attempted for a player
 */
export const shouldAutoCreateTournamentGame = (
  tournamentProgress: any,
  currentLevel: number,
  requiredWins: number,
): boolean => {
  const currentLevelData = tournamentProgress.levels.find(
    (l) => l.level === currentLevel,
  );

  if (!currentLevelData) return false;

  // Fixed: Use object property access instead of Map.get()
  const playerWins =
    currentLevelData.scores[tournamentProgress.userId?.toString() ?? ''] || 0;
  const opponentId = currentLevelData.opponent?.userId?.toString();
  const opponentWins = opponentId
    ? currentLevelData.scores[opponentId] || 0
    : 0;

  // Should auto-create if:
  // 1. At least one game has been played (total wins > 0)
  // 2. Level is not yet complete (neither player has reached required wins)
  // 3. Status is not already completed
  return (
    playerWins + opponentWins > 0 &&
    playerWins < requiredWins &&
    opponentWins < requiredWins &&
    currentLevelData.status !== 'completed'
  );
};

/**
 * Attempts to auto-create tournament games for both players if conditions are met
 * This should be called after a tournament game ends
 */
export const attemptAutoCreateForBothPlayers = async (
  winnerId: string,
  loserId: string,
  tournamentId: string,
  tournament: any,
): Promise<void> => {
  const requiredWins = getRequiredWins(tournament.matchFormat);

  try {
    // Get both players' data
    const [winner, loser] = await Promise.all([
      User.findOne({ _id: winnerId }),
      User.findOne({ _id: loserId }),
    ]);

    if (!winner || !loser) return;

    // Check winner's tournament progress
    const winnerProgress = winner.tournamentProgress.find(
      (tp) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    // Check loser's tournament progress
    const loserProgress = loser.tournamentProgress.find(
      (tp) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    // Attempt auto-creation for winner (if they haven't advanced/completed)
    if (
      winnerProgress &&
      shouldAutoCreateTournamentGame(
        winnerProgress,
        winnerProgress.currentLevel,
        requiredWins,
      )
    ) {
      console.log(`Attempting auto-create for winner: ${winnerId}`);
      setTimeout(async () => {
        await autoCreateTournamentGame({
          playerId: winnerId,
          tournamentId: tournamentId,
          currentLevel: winnerProgress.currentLevel,
        });
      }, 1000); // Delay for winner
    }

    // Attempt auto-creation for loser (if they haven't been reset/eliminated)
    if (
      loserProgress &&
      shouldAutoCreateTournamentGame(
        loserProgress,
        loserProgress.currentLevel,
        requiredWins,
      )
    ) {
      console.log(`Attempting auto-create for loser: ${loserId}`);
      setTimeout(async () => {
        await autoCreateTournamentGame({
          playerId: loserId,
          tournamentId: tournamentId,
          currentLevel: loserProgress.currentLevel,
        });
      }, 1500); // Slightly longer delay for loser
    }
  } catch (error) {
    console.error('Error in attemptAutoCreateForBothPlayers:', error);
  }
};
