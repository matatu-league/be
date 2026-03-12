import mongoose, { Schema, Document, Model } from 'mongoose';
import { gameStates, playerGameMap } from '../../matatu/websocket/state';
import { GameState } from '../../matatu/websocket/types';

// 1. Define the document interface
// Changed gameState to 'any' (Mixed) so MongoDB can query its inner properties
export interface GameSessionDoc extends Document {
  gameId: string;
  gameState: any; 
  createdAt: Date;
  updatedAt: Date;
}

// 2. Define the Schema
const GameSessionSchema = new Schema<GameSessionDoc>(
  {
    gameId: { type: String, unique: true, required: true },
    // Changed to Mixed so we can query gameState.status and gameState.turnExpiresAt in DB
    gameState: { type: Schema.Types.Mixed, required: true }, 
  },
  { timestamps: { createdAt: true, updatedAt: true } },
);

// 3. ✨ THE FIX: Register the model globally right here ✨
// This prevents the "MissingSchemaError" by ensuring it's always registered when imported.
export const GameSession = mongoose.models.GameSession || mongoose.model<GameSessionDoc>('GameSession', GameSessionSchema);

// Keep exporting the schema just in case you still need it elsewhere
export { GameSessionSchema };

// ============================================
// CRUD FUNCTIONS
// ============================================

const sanitizeGameState = (gameState: GameState): any => {
  const sanitized = { ...gameState };
  if (sanitized.ready instanceof Set) {
    sanitized.ready = Array.from(sanitized.ready) as any;
  }
  delete (sanitized as any).waitTimeout;
  return sanitized; // No longer stringifying!
};

// Notice we default GameSessionModel to the GameSession we registered above.
// This preserves your Dependency Injection if you need it, but stops it from crashing if you don't.
export const createGameSession = async (gameState: GameState, GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    const session = new GameSessionModel({
      gameId: gameState.gameId,
      gameState: sanitized, // Save directly as an object
    });
    await session.save();
    return session;
  } catch (err) {
    console.error('Failed to create GameSession:', err);
  }
};

export const updateGameSession = async (gameState: GameState, GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    await GameSessionModel.findOneAndUpdate(
      { gameId: gameState.gameId },
      {
        $set: {
          gameState: sanitized, // Save directly as an object
        },
      },
      { upsert: true },
    );
  } catch (err) {
    console.error('Failed to update GameSession:', err);
  }
};

export const getGameSession = async (
  gameId: string,
  GameSessionModel: Model<GameSessionDoc> = GameSession
): Promise<GameState | null> => {
  try {
    const session = await GameSessionModel.findOne({ gameId });
    if (!session) return null;

    return session.gameState as GameState; // No longer parsing!
  } catch (err) {
    console.error('Failed to get GameSession:', err);
    return null;
  }
};

export const deleteGameSession = async (gameId: string, GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    await GameSessionModel.findOneAndDelete({ gameId });
  } catch (err) {
    console.error('Failed to delete GameSession:', err);
  }
};

export const deleteGameSessions = async (
  filter: { gameId?: string; createdAt?: any; updatedAt?: any },
  GameSessionModel: Model<GameSessionDoc> = GameSession
) => {
  try {
    const result = await GameSessionModel.deleteMany(filter);
    return result.deletedCount;
  } catch (err) {
    console.error('Failed to delete GameSessions:', err);
    return 0;
  }
};

export const getActiveGameSessions = async (GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    const activeStatuses = ['ACTIVE', 'PLAYING', 'STARTED', 'READY', 'WAITING'];
    
    // Now we can actually query the database directly instead of mapping in memory!
    const sessions = await GameSessionModel.find({
      'gameState.status': { $in: activeStatuses }
    }).sort({ createdAt: -1 });

    return sessions.map((session) => ({
      gameId: session.gameId,
      gameState: session.gameState as GameState,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }));
  } catch (err) {
    console.error('Failed to get active GameSessions:', err);
    return [];
  }
};

export const populateGameStatesFromDB = async (GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    const sessions = await getActiveGameSessions(GameSessionModel);

    const now = Date.now();
    const FIVE_MINUTES = 2 * 60 * 1000;
    const endedStatuses = ['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'];

    let populatedCount = 0;
    const expiredIds: string[] = [];

    for (const session of sessions) {
      const gameState = session.gameState;
      if (!gameState) {
        expiredIds.push(session.gameId);
        continue;
      }

      const isExpired =
        endedStatuses.includes(gameState.status) ||
        (gameState.turnExpiresAt && gameState.turnExpiresAt < now - FIVE_MINUTES);

      if (isExpired) {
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
    }

    return { gameStates: populatedCount, players: playerGameMap.size };
  } catch (err) {
    console.error('❌ Failed to populate game states from DB:', err);
    return { gameStates: 0, players: 0 };
  }
};

export const cleanupOldGames = async (GameSessionModel: Model<GameSessionDoc> = GameSession) => {
  try {
    const FIVE_MINUTES = 2 * 60 * 1000;
    const cutoffDate = new Date(Date.now() - FIVE_MINUTES);
    const turnExpireCutoff = Date.now() - FIVE_MINUTES;

    const endedStatuses = ['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'];

    // This query will now actually work because gameState is a Mixed object, not a string!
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

    return result.deletedCount;
  } catch (err) {
    console.error('❌ Failed to cleanup old games:', err);
    return 0;
  }
};