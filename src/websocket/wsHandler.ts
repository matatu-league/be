import { log } from 'console';
import { WebSocketMessageType } from '../types/messageTypes';
// import { handleAIGameRequest } from './ai/aiIntegration';
import { handleAIGameRequest, manageAIMove } from './aiPlayer';
import { handleGameRequest } from './handlers/handleGameRequest';
import { handleGameRequestAccepted } from './handlers/handleGameRequestAccepted';
import { handleGameRequestDeclined } from './handlers/handleGameRequestDeclined';
import { handleGameStart } from './handlers/handleGameStart';
import { handleIdentify } from './handlers/handleIdentify';
import { handleOnlineUsersRequest } from './handlers/handleOnlineUsersRequest';
import { handlePlayerReady } from './handlers/handlePlayerReady';
import { handleUpdateStake } from './handlers/handleUpdateStake';
import { handleMove } from './handlers/moves';
import { handleDisconnect } from './wsUtil';
import { WebSocket } from 'ws';

export const handleWebSocketConnection = (ws: WebSocket) => {
  console.log('New client connected');

  ws.on('message', async (message: string) => {
    try {
      const payload = JSON.parse(message);
      const data = payload.data;

      switch (payload.type) {
        case WebSocketMessageType.IDENTIFY:
          await handleIdentify({ ws, data });
          break;

        case WebSocketMessageType.UPDATE_STAKE:
          await handleUpdateStake({ ws, data });
          break;

        case WebSocketMessageType.START:
          await handleGameStart({ ws, data });
          break;

        case WebSocketMessageType.MOVE:
          // Use enhanced move handler that processes AI turns
          console.log('============data========================', data);

          await handleMove({ ws, data });

          if (data.to.match('ai_bot')) {
            await manageAIMove({ ws, data });
            return
          }

          // await handleMove({ ws, data });

          break;

        case WebSocketMessageType.PING:
          ws.send(JSON.stringify({ type: 'PONG' }));
          break;

        case WebSocketMessageType.GAME_REQUEST:
          // Handle AI game requests
          if (data.opponent.uid.match('ai_bot')) {
            await handleAIGameRequest({ ws, data });
            return;
          }
          // await handleAIGameRequest({ ws, data });
          await handleGameRequest({ ws, data });
          break;

        case WebSocketMessageType.PLAYER_READY:
          await handlePlayerReady({ ws, data });
          break;

        case WebSocketMessageType.GAME_REQUEST_ACCEPTED:
          // handleGameRequest
          await handleGameRequestAccepted({ ws, data });
          break;

        case WebSocketMessageType.GAME_REQUEST_DECLINED:
          await handleGameRequestDeclined({ ws, data });
          break;

        case WebSocketMessageType.ONLINE_USERS:
          await handleOnlineUsersRequest(ws);
          break;

        default:
          console.warn(`Unknown message type: ${payload.type}`);
          ws.send(
            JSON.stringify({
              type: 'ERROR',
              message: 'Unknown message type',
            }),
          );
      }
    } catch (error) {
      console.error('Error handling message:', error);

      if (error instanceof Error) {
        ws.send(JSON.stringify({ type: 'ERROR', message: error.message }));
      } else {
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'An unknown error occurred.',
          }),
        );
      }
    }
  });

  ws.on('close', () => {
    handleDisconnect(ws as any);
  });
};
