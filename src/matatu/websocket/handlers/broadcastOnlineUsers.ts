// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

// ✅ UPDATE: Added 'inGameWith' back to the response interface
export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  inGameWith?: string; 
  gameId?: string;
  activeStake?: { amount: number; charge?: number; points?: number };
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 * 1. Builds list including inGameWith.
 * 2. Sorts the list based on status (Real Money -> Free -> Busy).
 * 3. Returns list directly (inGameWith is INCLUDED).
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const users: PublicPlayerData[] = [];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    // Construct the object
    const publicProfile: PublicPlayerData = {
      _id,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: clientData.isAI ? { amount: 0 } : clientData.stake,
      isAI: !!clientData.isAI,
      inGameWith: clientData.inGameWith, // ✅ Included in response
      myBattle: clientData.myBattle,
      gameId: clientData.gameId,
      activeStake: clientData.activeStake,
    };

    // 1. AI Players: Always include
    if (clientData.isAI) {
      users.push(publicProfile);
      continue;
    }

    // 2. Real Players: Only include if websocket is OPEN
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      users.push(publicProfile);
    }
  }

  // ------------------------------------------------------------------
  // SORTING LOGIC
  // Priority 1: Available Real Money Players
  // Priority 2: Available Free/AI Players
  // Priority 3: In Game Players (Busy)
  // ------------------------------------------------------------------
  return users.sort((a, b) => {
    // Helper to calculate Priority Score (Lower number = Higher position)
    const getPriority = (p: PublicPlayerData) => {
      // 3. Last: In Game Players
      // ✅ FIX: Check BOTH inGameWith AND gameId to ensure they sink to bottom
      if (p.inGameWith || p.gameId) return 3;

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

    // Secondary Sort: Real Players above AI (Optional polish)
    if (a.isAI && !b.isAI) return 1;
    if (!a.isAI && b.isAI) return -1;

    return 0; 
  });
};

// ----------------------------------------------------------------------
// BROADCAST LOGIC
// ----------------------------------------------------------------------

let broadcastTimer: NodeJS.Timeout | null = null;

export const broadcastOnlineUsers = () => {
  if (broadcastTimer) return;

  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    performBroadcast();
  }, 1000); 
};

const performBroadcast = () => {
  const publicUsers = getOptimizedUserList();

  console.log('Broadcasting online users:', JSON.stringify(publicUsers, null, 2));
  

  const message = {
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  };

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