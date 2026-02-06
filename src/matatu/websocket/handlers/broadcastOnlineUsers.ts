// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

// ✅ UPDATE: Removed nesting. Each player is independent.
export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  inGameWith?: string; // We keep this ID so frontend knows who they are fighting
  gameId?: string;
  activeStake?: { amount: number; charge?: number; points?: number };
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder (Independent Players)
 * Builds, sanitizes, and sorts the user list.
 * * NO NESTING: Every player is their own entry.
 * * AI PLAYERS: Always included.
 * * REAL PLAYERS: Only included if online (WebSocket OPEN).
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const realUsers: PublicPlayerData[] = [];
  const aiUsers: PublicPlayerData[] = [];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    // Common data structure for both AI and Real players
    // We intentionally removed 'opponentData' to stop nesting
    const publicProfile: PublicPlayerData = {
      _id,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: clientData.isAI ? { amount: 0 } : clientData.stake, // Force 0 for AI
      isAI: !!clientData.isAI,
      inGameWith: clientData.inGameWith, // Retain ID for reference, but don't nest object
      myBattle: clientData.myBattle,
      gameId: clientData.gameId,
      activeStake: clientData.activeStake,
    };

    // 1. AI Players: Always include
    if (clientData.isAI) {
      aiUsers.push(publicProfile);
      continue;
    }

    // 2. Real Players: Only include if websocket is OPEN
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      realUsers.push(publicProfile);
    }
  }

  const allUsers = realUsers.concat(aiUsers);

  // ------------------------------------------------------------------
  // SORTING LOGIC
  // Priority 1: Available Real Players (Not InGame, Stake > 0)
  // Priority 2: Available Free Players (Not InGame, Stake == 0)
  // Priority 3: InGame Players (Bottom of the list)
  // ------------------------------------------------------------------
  return allUsers.sort((a, b) => {
    // Helper to calculate Priority Score (Lower number = Higher position)
    const getPriority = (p: PublicPlayerData) => {
      // 3. Last: In Game Players (Check if inGameWith string exists/is truthy)
      if (p.inGameWith) return 3;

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
 */
export const broadcastOnlineUsers = () => {
  if (broadcastTimer) return;

  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    performBroadcast();
  }, 1000); // 1 second buffer
};

const performBroadcast = () => {
  const publicUsers = getOptimizedUserList();

  const message = {
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  };

  // Iterate over all connected clients and send the list
  for (const client of clients.values()) {
    if (client.isAI) continue;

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