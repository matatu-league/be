// @ts-nocheck
import { WebSocket } from 'ws';
import { Model } from 'mongoose';
import { clients, gameStates, playerGameMap } from '../../state';
// ❌ REMOVED GLOBAL IMPORTS: User, Tournament
import { initializeDeck } from '../../utils/cardUtils';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { GAME_TYPES } from '../handlers/handleGameRequest';
import { GameStake } from '../types';
import { encryptJSON } from '../../utils';
import { createGameSession } from '@common/models/GameSession';

// ✅ Interface for injected models
interface GameModels {
  User: Model<any>;
  Tournament: Model<any>;
  GameSession: Model<any>;
}

interface AutoCreateTournamentGameProps {
  playerId: string;
  tournamentId: string;
  currentLevel: number;
  models: GameModels; // ✅ Added models to props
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
  models: any;
}

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

/**
 * Converts MongoDB User document to PlayerInfo interface
 */
const convertUserToPlayerInfo = (user: any, stake: GameStake): PlayerInfo => {
  const activeTheme = user.themes?.find((theme: any) => theme.active === true);

  return {
    _id: user._id.toString(), // Ensure string ID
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
 * Automatically creates and starts a new tournament game
 * ✅ UPDATED: Now requires 'models' to be passed
 */
export const autoCreateTournamentGame = async ({
  playerId,
  tournamentId,
  currentLevel,
  models, // ✅ Receive injected models
}: AutoCreateTournamentGameProps): Promise<boolean> => {
  const { User, Tournament, GameSession } = models;

  try {
    // Check if player is already in a game
    if (playerGameMap.has(playerId)) {
      console.log(
        `Player ${playerId} is already in a game, cannot auto-create tournament game`,
      );
      return false;
    }

    // ✅ Use injected models for queries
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
      (tp: any) => tp.tournamentId.toString() === tournamentId.toString(),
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
      (l: any) => l.level === currentLevel,
    );

    if (!currentLevelData || !currentLevelData.opponent.userId) {
      console.log(
        `Current level data or opponent not found: ${playerId}, level ${currentLevel}`,
      );
      return false;
    }

    const requiredWins = getRequiredWins(tournament.matchFormat);
    
    // Access Mongoose Map or Object safely
    const scores = currentLevelData.scores || {};
    const playerWins = scores[player._id.toString()] || 0;
    const opponentIdStr = currentLevelData.opponent.userId.toString();
    const opponentWins = scores[opponentIdStr] || 0;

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

    // ✅ Use injected User model
    const opponent = await User.findById(currentLevelData.opponent.userId);
    if (!opponent) {
      console.log(`Opponent not found: ${currentLevelData.opponent.userId}`);
      return false;
    }

    // Check if opponent is already in a game
    if (playerGameMap.has(opponent._id.toString())) {
      console.log(
        `Opponent ${opponent._id} is already in a game, cannot auto-create tournament game`,
      );
      return false;
    }

    // Check if both players are online
    const playerClient = clients.get(playerId);
    const opponentClient = clients.get(opponent._id.toString());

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
      amount: 0, 
      charge: 0,
      points: 10, 
    };

    const playerInfo = convertUserToPlayerInfo(player, tournamentStake);
    const opponentInfo = convertUserToPlayerInfo(opponent, tournamentStake);

    // Initialize the game
    const initParams: InitializeDeckParams = {
      user: playerInfo,
      opponent: opponentInfo,
      stake: tournamentStake,
      gameType: GAME_TYPES.TOURNAMENT,
      tournamentId: tournamentId,
      models: models, // ✅ Pass models to initializeDeck
    };

    const { gameState } = await initializeDeck(initParams);

    // Store game state
    playerGameMap.set(player._id.toString(), gameState.gameId);
    playerGameMap.set(opponent._id.toString(), gameState.gameId);
    gameStates.set(gameState.gameId, gameState);
    
    // ✅ Pass GameSession model
    createGameSession(gameState, GameSession);

    // Update current level status to "in_progress"
    if (currentLevelData.status === 'pending') {
      currentLevelData.status = 'in_progress';
      await player.save();

      // Update opponent's levels as well
      const opponentTournamentProgress = opponent.tournamentProgress.find(
        (tp: any) => tp.tournamentId.toString() === tournamentId.toString(),
      );

      if (opponentTournamentProgress) {
        const opponentCurrentLevelData = opponentTournamentProgress.levels.find(
          (l: any) => l.level === currentLevel,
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
      playerGameMap.delete(player._id.toString());
      playerGameMap.delete(opponent._id.toString());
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
    (l: any) => l.level === currentLevel,
  );

  if (!currentLevelData) return false;

  const userIdStr = tournamentProgress.userId?.toString() ?? '';
  const scores = currentLevelData.scores || {};
  const playerWins = scores[userIdStr] || 0;
  
  const opponentId = currentLevelData.opponent?.userId?.toString();
  const opponentWins = opponentId ? (scores[opponentId] || 0) : 0;

  return (
    playerWins + opponentWins > 0 &&
    playerWins < requiredWins &&
    opponentWins < requiredWins &&
    currentLevelData.status !== 'completed'
  );
};

/**
 * Attempts to auto-create tournament games for both players
 * ✅ UPDATED: Accepts models to inject into autoCreateTournamentGame
 */
export const attemptAutoCreateForBothPlayers = async (
  winnerId: string,
  loserId: string,
  tournamentId: string,
  tournament: any,
  models: GameModels // ✅ Receive injected models
): Promise<void> => {
  const requiredWins = getRequiredWins(tournament.matchFormat);
  const { User } = models;

  try {
    // ✅ Use injected User model
    const [winner, loser] = await Promise.all([
      User.findOne({ _id: winnerId }),
      User.findOne({ _id: loserId }),
    ]);

    if (!winner || !loser) return;

    const winnerProgress = winner.tournamentProgress.find(
      (tp: any) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    const loserProgress = loser.tournamentProgress.find(
      (tp: any) => tp.tournamentId.toString() === tournamentId.toString(),
    );

    // Attempt auto-creation for winner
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
        // ✅ Pass models
        await autoCreateTournamentGame({
          playerId: winnerId,
          tournamentId: tournamentId,
          currentLevel: winnerProgress.currentLevel,
          models: models,
        });
      }, 1000); 
    }

    // Attempt auto-creation for loser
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
        // ✅ Pass models
        await autoCreateTournamentGame({
          playerId: loserId,
          tournamentId: tournamentId,
          currentLevel: loserProgress.currentLevel,
          models: models,
        });
      }, 1500); 
    }
  } catch (error) {
    console.error('Error in attemptAutoCreateForBothPlayers:', error);
  }
};