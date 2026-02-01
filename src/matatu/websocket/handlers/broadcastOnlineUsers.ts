// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  inGame?: boolean;
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 * Builds, sanitizes, and sorts the user list in one go.
 * 
 * AI PLAYERS: Always included with stake set to 0
 * REAL PLAYERS: Only included if online (WebSocket OPEN)
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const realUsers: PublicPlayerData[] = [];
  const aiUsers: PublicPlayerData[] = [];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    // AI Players: Always include, force stake to 0
    if (clientData.isAI) {
      const publicProfile: PublicPlayerData = {
        _id,
        username: clientData.username,
        avatar: clientData.avatar,
        balance: clientData.balance,
        stake: { amount: 0 }, // Force zero stake for AI players
        isAI: true,
        inGame: clientData.inGame || false,
        myBattle: clientData.myBattle,
      };
      aiUsers.push(publicProfile);
      continue;
    }

    // Real Players: Only include if websocket is OPEN
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      const publicProfile: PublicPlayerData = {
        _id,
        username: clientData.username,
        avatar: clientData.avatar,
        balance: clientData.balance,
        stake: clientData.stake,
        isAI: false,
        inGame: clientData.inGame || false,
        myBattle: clientData.myBattle,
      };
      realUsers.push(publicProfile);
    }
  }

  const allUsers = realUsers.concat(aiUsers);

  // Sorting Logic:
  // 1. Available Users (Not Free, Not InGame) - TOP
  // 2. InGame Users (Not Free) - MIDDLE
  // 3. Free Users (Bottom) - AI players will always be here since stake is 0
  return allUsers.sort((a, b) => {
    // Helper to determine if "Free" (Stake amount is 0)
    const isAFree = (a.stake?.amount || 0) === 0;
    const isBFree = (b.stake?.amount || 0) === 0;

    // 1. Free users at the very bottom
    if (isAFree && !isBFree) return 1;
    if (!isAFree && isBFree) return -1;

    // 2. InGame users below available users (within their tier)
    if (a.inGame && !b.inGame) return 1;
    if (!a.inGame && b.inGame) return -1;

    // 3. AI users after real users (within same tier)
    if (a.isAI && !b.isAI) return 1;
    if (!a.isAI && b.isAI) return -1;

    return 0; // Keep original order if status matches
  });
};

// ----------------------------------------------------------------------
// BROADCAST LOGIC
// ----------------------------------------------------------------------

// Debounce timer variable
let broadcastTimer: NodeJS.Timeout | null = null;

/**
 * Sends the list of online users to EVERY connected client.
 * ⚡️ PERFORMANCE FIX: Debouncing enabled.
 * This collects all requests (game starts/ends) and sends only ONE update
 * every 1000ms to prevent flooding the network.
 */
export const broadcastOnlineUsers = () => {
  // If a broadcast is already scheduled, do nothing.
  // The scheduled one will pick up the latest state when it runs.
  if (broadcastTimer) return;

  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    performBroadcast();
  }, 1000); // 1 second buffer
};

const performBroadcast = () => {
  const publicUsers = getOptimizedUserList();

  // Log for debugging (disable in production)

  const message = {
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  };

  // Iterate over all connected clients and send the list
  for (const client of clients.values()) {
    console.log(`➡️ Sending ONLINE_USERS to ${client._id}`,message.data);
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