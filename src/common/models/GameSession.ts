import mongoose, { Schema, Document, Model } from 'mongoose';
import { gameStates, playerGameMap } from '../../matatu/websocket/state';
import { GameState } from '../../matatu/websocket/types';

// Define the document interface
interface GameSessionDoc extends Document {
  gameId: string;
  gameState: string; 
  createdAt: Date;
  updatedAt: Date;
}

const GameSessionSchema = new Schema<GameSessionDoc>(
  {
    gameId: { type: String, unique: true, index: true, required: true },
    gameState: { type: String, required: true }, 
  },
  { timestamps: { createdAt: true, updatedAt: true } },
);

// ✅ EXPORT SCHEMA (Used by server.ts to register model on specific connections)
export { GameSessionSchema };

// ============================================
// CRUD FUNCTIONS (Dependency Injection Pattern)
// ============================================

const sanitizeGameState = (gameState: GameState): GameState => {
  const sanitized = { ...gameState };
  if (sanitized.ready instanceof Set) {
    sanitized.ready = Array.from(sanitized.ready) as any;
  }
  delete (sanitized as any).waitTimeout;
  return sanitized;
};

// Create a new game session
export const createGameSession = async (gameState: GameState, GameSessionModel: Model<GameSessionDoc>) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    const session = new GameSessionModel({
      gameId: gameState.gameId,
      gameState: JSON.stringify(sanitized),
    });
    await session.save();
    return session;
  } catch (err) {
    console.error('Failed to create GameSession:', err);
    // Don't throw, just log, so game flow isn't interrupted by stats saving failure
  }
};

// Update an existing game session
export const updateGameSession = async (gameState: GameState, GameSessionModel: Model<GameSessionDoc>) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    await GameSessionModel.findOneAndUpdate(
      { gameId: gameState.gameId },
      {
        $set: {
          gameState: JSON.stringify(sanitized),
        },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error('Failed to update GameSession:', err);
  }
};

// Get a game session by gameId
export const getGameSession = async (
  gameId: string,
  GameSessionModel: Model<GameSessionDoc>
): Promise<GameState | null> => {
  try {
    const session = await GameSessionModel.findOne({ gameId });
    if (!session) return null;

    return JSON.parse(session.gameState) as GameState;
  } catch (err) {
    console.error('Failed to get GameSession:', err);
    return null;
  }
};

// Delete a game session
export const deleteGameSession = async (gameId: string, GameSessionModel: Model<GameSessionDoc>) => {
  try {
    await GameSessionModel.findOneAndDelete({ gameId });
  } catch (err) {
    console.error('Failed to delete GameSession:', err);
  }
};

// Delete multiple game sessions
export const deleteGameSessions = async (
  filter: { gameId?: string; createdAt?: any; updatedAt?: any },
  GameSessionModel: Model<GameSessionDoc>
) => {
  try {
    const result = await GameSessionModel.deleteMany(filter);
    return result.deletedCount;
  } catch (err) {
    console.error('Failed to delete GameSessions:', err);
    return 0;
  }
};

// Get active game sessions
export const getActiveGameSessions = async (GameSessionModel: Model<GameSessionDoc>) => {
  try {
    const sessions = await GameSessionModel.find().sort({ createdAt: -1 });

    const activeStatuses = ['ACTIVE', 'PLAYING', 'STARTED', 'READY', 'WAITING'];

    return sessions
      .map((session) => {
        try {
          const gameState = JSON.parse(session.gameState) as GameState;
          return { session, gameState };
        } catch {
          return null;
        }
      })
      .filter(
        (item) =>
          item !== null && activeStatuses.includes(item.gameState.status),
      )
      .map((item) => ({
        gameId: item!.session.gameId,
        gameState: item!.gameState,
        createdAt: item!.session.createdAt,
        updatedAt: item!.session.updatedAt,
      }));
  } catch (err) {
    console.error('Failed to get active GameSessions:', err);
    return [];
  }
};

// Restore game states from DB into Memory
export const populateGameStatesFromDB = async (GameSessionModel: Model<GameSessionDoc>) => {
  try {
    const sessions = await getActiveGameSessions(GameSessionModel);

    const now = Date.now();
    const FIVE_MINUTES = 2 * 60 * 1000;
    const endedStatuses = ['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'];

    let populatedCount = 0;
    const expiredIds: string[] = [];

    for (const session of sessions) {
      const gameState: GameState = session.gameState;
      if (!gameState) {
        expiredIds.push(session.gameId);
        continue;
      }

      const isExpired =
        endedStatuses.includes(gameState.status) ||
        (gameState.turnExpiresAt &&
          gameState.turnExpiresAt < now - FIVE_MINUTES);

      if (isExpired) {
        console.log(`🗑️ Deleting expired game ${session.gameId}`);
        expiredIds.push(session.gameId);
        continue;
      }

      // Restore to Global State
      gameStates.set(session.gameId, gameState);

      if (gameState.players) {
        for (const playerId of Object.keys(gameState.players)) {
          playerGameMap.set(playerId, session.gameId);
        }
      }

      populatedCount++;
    }

    if (expiredIds.length > 0) {
      await GameSessionModel.deleteMany({ gameId: { $in: expiredIds } });
      console.log(`🧹 Deleted ${expiredIds.length} expired games from DB`);
    }

    console.log(`✅ Populated ${populatedCount} active game sessions from DB`);
    return { gameStates: populatedCount, players: playerGameMap.size };
  } catch (err) {
    console.error('❌ Failed to populate game states from DB:', err);
    return { gameStates: 0, players: 0 };
  }
};

// Cleanup old/ended games
export const cleanupOldGames = async (GameSessionModel: Model<GameSessionDoc>) => {
  try {
    const FIVE_MINUTES = 2 * 60 * 1000;
    const cutoffDate = new Date(Date.now() - FIVE_MINUTES);
    const turnExpireCutoff = Date.now() - FIVE_MINUTES;

    const endedStatuses = ['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'];

    const result = await GameSessionModel.deleteMany({
      $or: [
        {
          updatedAt: { $lt: cutoffDate },
          'gameState.status': { $in: endedStatuses },
        },
        {
          'gameState.turnExpiresAt': { $lt: turnExpireCutoff },
        },
      ],
    });

    if (result.deletedCount && result.deletedCount > 0) {
      console.log(`🧹 Cleaned ${result.deletedCount} stale game sessions (5-min rule)`);
    }

    return result.deletedCount;
  } catch (err) {
    console.error('❌ Failed to cleanup old games:', err);
    return 0;
  }
};