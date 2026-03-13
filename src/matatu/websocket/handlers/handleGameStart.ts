//@ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { encryptJSON } from '../../utils';
import { gameStates } from '../state';
import { WsProps } from '../types';
import { broadcastToGame } from '../wsUtil';
import { createGameSession } from '@common/models/GameSession';
import { isGcsTfliteModelOptions } from 'firebase-admin/lib/machine-learning/machine-learning-api-client';

// 1. Import your createGameSession helper (adjust the path as needed)
// import { createGameSession } from '../../db/gameSessions'; 

// 2. Import your compiled Mongoose Model 
// (If you inject models via WsProps context instead, you can extract it from there)

export const handleGameStart = async ({ ws, data }: WsProps): Promise<void> => {
  const { gameId } = data;
  const gameState = gameStates.get(gameId);
  const { GameSession } = ws.db;

  if (!gameState) {
    ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
    return;
  }

  // Update in-memory state
  gameState.status = 'PLAYING';
  gameStates.set(gameId, gameState);

  // ✅ Persist the new session to the database
  // Passing the gameState and the injected GameSession Mongoose Model
  await createGameSession(gameState, GameSession);

  // Broadcast the start event to all players
  broadcastToGame({
    gameId,
    message: {
      type: WebSocketMessageType.START,
      gameState: encryptJSON(gameState),
    },
  });
};