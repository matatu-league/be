import { WebSocket } from 'ws'; // Add this import
import { WebSocketMessageType } from '../types/messageTypes';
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
import { ExtendedWebSocket } from './types';
import {
  handleUserDisconnection,
  handlePongResponse,
} from './heartbeatCleanup';
import { clients } from './state';

export const handleWebSocketConnection = (ws: ExtendedWebSocket) => {
  // Initialize heartbeat properties
  ws.isAlive = true;

  // Handle connection close with proper cleanup
  ws.on('close', () => {
    // Clear pong timeout if it exists
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }

    if (ws.uid) {
      handleUserDisconnection(ws.uid);
    }
  });

  // Handle connection errors
  ws.on('error', (error) => {
    console.error(`❌ WebSocket error for user ${ws.uid || 'unknown'}:`, error);

    // Clear pong timeout if it exists
    if (ws.pongTimeout) {
      clearTimeout(ws.pongTimeout);
      ws.pongTimeout = undefined;
    }

    if (ws.uid) {
      handleUserDisconnection(ws.uid);
    }
  });

  // Handle incoming messages
  ws.on('message', async (message: string) => {
    try {
      const payload = JSON.parse(message);
      const data = payload.data;

      // Mark connection as alive when we receive any message
      ws.isAlive = true;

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
          await handleMove({ ws, data });
          break;

        case WebSocketMessageType.PING:
          console.log(`🏓 Received PING from user ${ws.uid || 'unknown'}`, WebSocket.OPEN);

          // Mark connection as alive when we receive a ping
          ws.isAlive = true;

          // Clear any existing pong timeout for this connection
          if (ws.pongTimeout) {
            clearTimeout(ws.pongTimeout);
            ws.pongTimeout = undefined;
          }

          // Always respond to PING, even if user isn't fully identified
          if (ws.readyState === WebSocket.OPEN) {
            try {
              const pongPayload = JSON.stringify({
                type: WebSocketMessageType.PONG,
                data: {
                  timestamp: Date.now(),
                  originalTimestamp: data?.timestamp,
                }
              });

              ws.send(pongPayload);
              console.log(`🏓 Sent PONG to user ${ws.uid || 'unknown'}`);

            } catch (error) {
              console.error(`❌ Failed to send PONG to user ${ws.uid || 'unknown'}:`, error);

              // If we can't send PONG, the connection might be broken
              ws.isAlive = false;

              // Consider closing the connection if PONG fails
              try {
                ws.close(1011, 'Failed to send pong response');
              } catch (closeError) {
                console.error('Failed to close broken connection:', closeError);
              }
            }
          } else {
            console.warn(`⚠️ Cannot send PONG - WebSocket not open for user ${ws.uid || 'unknown'} (state: ${ws.readyState})`);
            ws.isAlive = false;
          }
          break;

        case WebSocketMessageType.PONG:
          console.log(`🏓 Received PONG from user ${ws.uid || 'unknown'}`);

          // Mark connection as alive
          ws.isAlive = true;

          // Clear pong timeout if it exists
          if (ws.pongTimeout) {
            clearTimeout(ws.pongTimeout);
            ws.pongTimeout = undefined;
          }

          if (ws.uid) {
            handlePongResponse(ws.uid);
          }
          break;
        // case WebSocketMessageType.PONG:
        //   // Handle pong response from client (if server also pings clients)
        //   console.log('==pong',ws.uid);

        //   if (ws.uid) {
        //     handlePongResponse(ws.uid);
        //   }
        //   break;

        case WebSocketMessageType.GAME_REQUEST:
          // Handle AI game requests
          if (data.opponent.uid.match('ai_bot')) {
            await handleAIGameRequest({ ws, data });
            return;
          }
          await handleGameRequest({ ws, data });
          break;

        case WebSocketMessageType.PLAYER_READY:
          await handlePlayerReady({ ws, data });
          break;

        case WebSocketMessageType.GAME_REQUEST_ACCEPTED:
          await handleGameRequestAccepted({ ws, data });
          break;

        case WebSocketMessageType.GAME_REQUEST_DECLINED:
          await handleGameRequestDeclined({ ws, data });
          break;

        case WebSocketMessageType.ONLINE_USERS:
          await handleOnlineUsersRequest(ws);
          break;

        case WebSocketMessageType.EMOJI_MESSAGE:
          console.log('EMOJI_MESSAGE data=======', data);

          const client = clients.get(data.to!);
          if (client?.ws.readyState === client.ws.OPEN) {
            client.ws.send(
              JSON.stringify({
                type: WebSocketMessageType.EMOJI_MESSAGE,
                data,
              }),
            );
          }

          // await handleOnlineUsersRequest(ws);
          break;

        // Keep existing heartbeat handling for backward compatibility
        case 'HEARTBEAT':
          ws.isAlive = true;
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'HEARTBEAT_ACK' }));
          }
          break;

        case 'RECONNECTION_ATTEMPT':
          // Handle explicit reconnection attempts
          console.log(`🔄 Reconnection attempt from user ${data.uid}`);
          await handleIdentify({ ws, data });
          break;

        default:
          console.warn(
            `⚠️ Unknown message type: ${payload.type} from user ${ws.uid || 'unknown'
            }`,
          );
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: WebSocketMessageType.ERROR,
                data: {
                  message: 'Unknown message type',
                  receivedType: payload.type,
                },
              }),
            );
          }
          break;
      }
    } catch (error) {
      console.error(
        `❌ Error handling message from user ${ws.uid || 'unknown'}:`,
        error,
      );

      if (ws.readyState === WebSocket.OPEN) {
        if (error instanceof Error) {
          console.log('error.message=======', error.message);
          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.ERROR,
              data: { message: error.message },
            }),
          );
        } else {
          ws.send(
            JSON.stringify({
              type: WebSocketMessageType.ERROR,
              data: { message: 'An unknown error occurred.' },
            }),
          );
        }
      }
    }
  });
};
