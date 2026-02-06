// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

// ✅ UPDATE: Removed 'inGameWith' from the public interface entirely
export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  gameId?: string;
  activeStake?: { amount: number; charge?: number; points?: number };
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 * 1. Builds list (temporarily keeping inGameWith for sorting).
 * 2. Sorts the list based on status.
 * 3. Removes internal flags before returning.
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  // We use an intermediate type that INCLUDES inGameWith strictly for sorting purposes
  type SortablePlayer = PublicPlayerData & { inGameWith?: string };
  
  const tempUsers: SortablePlayer[] = [];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    // Construct the object with the internal flag
    const tempProfile: SortablePlayer = {
      _id,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: clientData.isAI ? { amount: 0 } : clientData.stake,
      isAI: !!clientData.isAI,
      inGameWith: clientData.inGameWith, // ⚠️ Included TEMPORARILY for sorting
      myBattle: clientData.myBattle,
      gameId: clientData.gameId,
      activeStake: clientData.activeStake,
    };

    // 1. AI Players: Always include
    if (clientData.isAI) {
      tempUsers.push(tempProfile);
      continue;
    }

    // 2. Real Players: Only include if websocket is OPEN
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      tempUsers.push(tempProfile);
    }
  }

  // ------------------------------------------------------------------
  // SORTING LOGIC
  // We use the temporary 'inGameWith' property here
  // ------------------------------------------------------------------
  tempUsers.sort((a, b) => {
    // Helper to calculate Priority Score (Lower number = Higher position)
    const getPriority = (p: SortablePlayer) => {
      // 3. Last: In Game Players
      if (p.inGameWith) return 3;

      // 2. Middle: Free/AI Players (Stake is 0)
      if ((p.stake?.amount || 0) === 0) return 2;

      // 1. Top: Available Real Money Players
      return 1;
    };

    const rankA = getPriority(a);
    const rankB = getPriority(b);

    if (rankA !== rankB) return rankA - rankB;

    // Secondary Sort: Real Players above AI
    if (a.isAI && !b.isAI) return 1;
    if (!a.isAI && b.isAI) return -1;

    return 0; 
  });

  // ✅ FINAL STEP: Sanitize (Remove inGameWith)
  // We map over the sorted array and destructure 'inGameWith' out of the result
  return tempUsers.map(user => {
    const { inGameWith, ...publicSafeUser } = user;
    return publicSafeUser;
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