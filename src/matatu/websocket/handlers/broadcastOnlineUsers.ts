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
 * * AI PLAYERS: Always included with stake set to 0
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

  // ------------------------------------------------------------------
  // SORTING LOGIC UPDATE
  // Priority 1: Available Real Players (Not InGame, Stake > 0)
  // Priority 2: Available Free Players (Not InGame, Stake == 0)
  // Priority 3: InGame Players (Bottom of the list)
  // ------------------------------------------------------------------
  return allUsers.sort((a, b) => {
    // Helper to calculate Priority Score (Lower number = Higher position)
    const getPriority = (p: PublicPlayerData) => {
      // 3. Last: In Game Players
      if (p.inGame) return 3;

      // 2. Middle: Free/AI Players (Stake is 0)
      if ((p.stake?.amount || 0) === 0) return 2;

      // 1. Top: Available Real Money Players
      return 1;
    };

    const rankA = getPriority(a);
    const rankB = getPriority(b);

    // Primary Sort: By Rank
    if (rankA !== rankB) {
      return rankA - rankB;
    }

    // Secondary Sort: If ranks are equal, put Real Players above AI (Optional polish)
    if (a.isAI && !b.isAI) return 1;
    if (!a.isAI && b.isAI) return -1;

    return 0; 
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
    console.log(`➡️ Sending ONLINE_USERS to ${client._id}`, message.data);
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