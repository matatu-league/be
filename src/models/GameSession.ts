import mongoose, { Schema, Document } from 'mongoose';
// import { GameState } from '../types';
import { gameStates, playerGameMap } from '../websocket/state';
import { GameState } from '../websocket/types';

// Define the document interface
interface GameSessionDoc extends Document {
  gameId: string;
  gameState: string; // Store entire game state as JSON string
  createdAt: Date;
  updatedAt: Date;
}

const GameSessionSchema = new Schema<GameSessionDoc>(
  {
    gameId: { type: String, unique: true, index: true, required: true },
    gameState: { type: String, required: true }, // JSON string of entire GameState
  },
  { timestamps: { createdAt: true, updatedAt: true } },
);

// Create the model
const GameSession = mongoose.model<GameSessionDoc>(
  'GameSession',
  GameSessionSchema,
);

// ============================================
// CRUD FUNCTIONS
// ============================================

const sanitizeGameState = (gameState: GameState): GameState => {
  const sanitized = { ...gameState };

  // Convert Set to Array
  if (sanitized.ready instanceof Set) {
    sanitized.ready = Array.from(sanitized.ready) as any;
  }

  // Remove non-serializable properties
  delete (sanitized as any).waitTimeout;

  return sanitized;
};

// Create a new game session
export const createGameSession = async (gameState: GameState) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    const session = new GameSession({
      gameId: gameState.gameId,
      gameState: JSON.stringify(sanitized),
    });
    await session.save();
    return session;
  } catch (err) {
    console.error('Failed to create GameSession:', err);
    throw err;
  }
};

// Update an existing game session
export const updateGameSession = async (gameState: GameState) => {
  try {
    const sanitized = sanitizeGameState(gameState);
    await GameSession.findOneAndUpdate(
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

// Get a game session by gameId and parse the JSON
export const getGameSession = async (
  gameId: string,
): Promise<GameState | null> => {
  try {
    const session = await GameSession.findOne({ gameId });
    if (!session) return null;

    return JSON.parse(session.gameState) as GameState;
  } catch (err) {
    console.error('Failed to get GameSession:', err);
    return null;
  }
};

// Delete a game session
export const deleteGameSession = async (gameId: string) => {
  try {
    await GameSession.findOneAndDelete({ gameId });
  } catch (err) {
    console.error('Failed to delete GameSession:', err);
  }
};

// Delete multiple game sessions (e.g., by status or age)
export const deleteGameSessions = async (filter: {
  gameId?: string;
  createdAt?: any;
  updatedAt?: any;
}) => {
  try {
    const result = await GameSession.deleteMany(filter);
    return result.deletedCount;
  } catch (err) {
    console.error('Failed to delete GameSessions:', err);
    return 0;
  }
};

// Get all game sessions (you can filter by parsing if needed)
export const getAllGameSessions = async () => {
  try {
    const sessions = await GameSession.find().sort({ createdAt: -1 });
    return sessions.map((session) => ({
      gameId: session.gameId,
      gameState: JSON.parse(session.gameState) as GameState,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
    }));
  } catch (err) {
    console.error('Failed to get GameSessions:', err);
    return [];
  }
};

// Get active game sessions only (filter by parsing status from JSON)
export const getActiveGameSessions = async () => {
  try {
    const sessions = await GameSession.find().sort({ createdAt: -1 });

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

export const populateGameStatesFromDB = async () => {
  try {
    const sessions = await getActiveGameSessions();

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

      // ✅ Populate active game
      gameStates.set(session.gameId, gameState);

      if (gameState.players) {
        for (const playerId of Object.keys(gameState.players)) {
          playerGameMap.set(playerId, session.gameId);
        }
      }

      populatedCount++;
    }

    // 🧹 Delete skipped/expired games from DB
    if (expiredIds.length > 0) {
      await GameSession.deleteMany({ gameId: { $in: expiredIds } });
      console.log(`🧹 Deleted ${expiredIds.length} expired games from DB`);
    }

    console.log(`✅ Populated ${populatedCount} active game sessions from DB`);
    console.log(`🎯 Total players mapped: ${playerGameMap.size}`);

    return { gameStates: populatedCount, players: playerGameMap.size };
  } catch (err) {
    console.error('❌ Failed to populate game states from DB:', err);
    return { gameStates: 0, players: 0 };
  }
};

// Cleanup old/ended games (e.g., older than 24 hours)
export const cleanupOldGames = async () => {
  try {
    const FIVE_MINUTES = 2 * 60 * 1000;
    const cutoffDate = new Date(Date.now() - FIVE_MINUTES);
    const turnExpireCutoff = Date.now() - FIVE_MINUTES;

    const endedStatuses = ['GAME_OVER', 'ENDED', 'TIMEOUT', 'DISCONNECTED'];

    const result = await GameSession.deleteMany({
      $or: [
        // 1️⃣ Old ended games
        {
          updatedAt: { $lt: cutoffDate },
          'gameState.status': { $in: endedStatuses },
        },
        // 2️⃣ Games where last turn expired over 5 min ago
        {
          'gameState.turnExpiresAt': { $lt: turnExpireCutoff },
        },
      ],
    });

    console.log(
      `🧹 Cleaned ${result.deletedCount} stale game sessions (5-min rule)`,
    );

    return result.deletedCount;
  } catch (err) {
    console.error('❌ Failed to cleanup old games:', err);
    return 0;
  }
};

export default GameSession;
