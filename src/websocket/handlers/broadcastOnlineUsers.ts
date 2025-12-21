// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

export type PublicPlayerData = Omit<PlayerData, 'ws'>;

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 * Builds, sanitizes, and sorts the user list in one go.
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const realUsers: PublicPlayerData[] = [];
  const aiUsers: PublicPlayerData[] = [];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    const isReady = clientData.ws?.readyState === WebSocket.OPEN;

    if (clientData.isAI || isReady) {
      const publicProfile: PublicPlayerData = {
        _id,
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

// ----------------------------------------------------------------------
// BROADCAST LOGIC
// ----------------------------------------------------------------------

// Debounce timer variable
let broadcastTimer: NodeJS.Timeout | null = null;

/**
 * Sends the list of online users to EVERY connected client.
 * * SUGGESTION: By default, this runs immediately. 
 * If you have high traffic, uncomment the debounce logic below
 * to update max once per second.
 */
export const broadcastOnlineUsers = () => {
  
  // --- OPTIONAL: DEBOUNCE LOGIC (Uncomment to enable) ---
  /*
  if (broadcastTimer) return; // A broadcast is already scheduled
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    performBroadcast();
  }, 1000); 
  */
  // -------------------------------------------------------

  // For now, run immediately to fix your issue
  performBroadcast();
};

const performBroadcast = () => {
  const publicUsers = getOptimizedUserList();
  
  // Log for debugging
  // console.log(`📢 Broadcasting ${publicUsers.length} users to all clients.`);


  const message = {
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  };

  // Iterate over all connected clients and send the list
  for (const client of clients.values()) {
    // Skip AI bots as they don't have websockets
    if (client.isAI) continue;

    // Only send to OPEN sockets
    if (client.ws?.readyState === WebSocket.OPEN) {

      try {
        sendToClient({
          ws: client.ws,
          message: message,
        });
      } catch (error) {
        // console.error(`❌ Failed to send to ${client._id}`, error);
      }
    }
  }
};

export const cleanupInactiveConnections = (): number => {
  let removedCount = 0;
  for (const [_id, clientData] of clients.entries()) {
    if (clientData.isAI) continue;
    if (
      clientData.ws?.readyState === WebSocket.CLOSING ||
      clientData.ws?.readyState === WebSocket.CLOSED
    ) {
      clients.delete(_id);
      removedCount++;
    }
  }
  return removedCount;
};