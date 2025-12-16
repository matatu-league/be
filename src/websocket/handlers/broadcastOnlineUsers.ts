// @ts-nocheck
import WebSocket from 'ws'; // <--- FIX: Import this to access WebSocket.OPEN
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

export type PublicPlayerData = Omit<PlayerData, 'ws'>;

interface BroadcastMessage {
  type: keyof typeof WebSocketMessageType;
  data: PublicPlayerData[];
}

// ----------------------------------------------------------------------
// OPTIMIZED HELPERS
// ----------------------------------------------------------------------

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 * Builds, sanitizes, and sorts the user list in one go (O(N)).
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const realUsers: PublicPlayerData[] = [];
  const aiUsers: PublicPlayerData[] = [];

  for (const [uid, clientData] of clients) {
    if (!uid || !clientData) continue;

    // Now WebSocket.OPEN is defined because of the import
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;

    if (clientData.isAI || isReady) {
      const publicProfile: PublicPlayerData = {
        uid,
        username: clientData.username,
        avatar: clientData.avatar,
        balance: clientData.balance,
        stake: clientData.stake,
        isAI: clientData.isAI || false,
      };

      if (clientData.isAI) {
        aiUsers.push(publicProfile);
      } else {
        realUsers.push(publicProfile);
      }
    }
  }

  return realUsers.concat(aiUsers);
};

/**
 * 🧹 Maintenance Function
 * Run this on a setInterval (e.g., every 30s) separate from broadcast.
 */
export const cleanupInactiveConnections = (): number => {
  let removedCount = 0;

  for (const [uid, clientData] of clients.entries()) {
    if (clientData.isAI) continue;

    if (
      clientData.ws?.readyState === WebSocket.CLOSING ||
      clientData.ws?.readyState === WebSocket.CLOSED
    ) {
      clients.delete(uid);
      removedCount++;
    }
  }

  if (removedCount > 0) {
    console.log(`🧹 Routine Cleanup: Removed ${removedCount} inactive clients`);
  }
  return removedCount;
};

// ----------------------------------------------------------------------
// BROADCAST LOGIC
// ----------------------------------------------------------------------

export const broadcastOnlineUsers = (ws) => {
  // const context = logContext ? `[${logContext}]` : '';

  const publicUsers = getOptimizedUserList();

  // const messageString = JSON.stringify({
  //   type: WebSocketMessageType.ONLINE_USERS,
  //   data: publicUsers,
  // } as BroadcastMessage);

  let sentCount = 0;
  let failedCount = 0;

  sendToClient({
    ws,
    message: {
      type: WebSocketMessageType.ONLINE_USERS,
      data: publicUsers,
    },
  });

  for (const client of clients.values()) {
    // if (client.isAI) continue;

    if (client.ws?.readyState === WebSocket.OPEN) {
      try {
        console.log('=======client.ws=======', client.ws.uid);

        sendToClient({
          ws: client.ws,
          message: {
            type: WebSocketMessageType.ONLINE_USERS,
            data: publicUsers,
          },
        });
        sentCount++;
      } catch (error) {
        failedCount++;
        // console.error(`❌ ${context} Failed to send to ${client.uid}`, error);
      }
    }
  }
};
