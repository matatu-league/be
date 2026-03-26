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

    // ✅ FIX: Restrict Max Stake to 1000 in broadcast
    let displayStake = clientData.stake;
    if (displayStake && displayStake.amount > 1000) {
      displayStake = { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' };
    }

    let displayActiveStake = clientData.activeStake;
    if (displayActiveStake && displayActiveStake.amount > 1000) {
      displayActiveStake = { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' };
    }

    // Construct the object
    const publicProfile: PublicPlayerData = {
      _id,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      // ✅ FIX: Use capped stakes
      stake: displayStake,
      isAI: !!clientData.isAI,
      inGameWith: clientData.inGameWith, // ✅ Included in response
      myBattle: clientData.myBattle,
      gameId: clientData.gameId,
      activeStake: displayActiveStake,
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

      // 2. Middle: Free Players (Stake is 0) - This will naturally capture Nova
      if ((p.stake?.amount || 0) === 0) return 2;

      // 1. Top: Available Real Money Players - This will naturally capture Cipher (500)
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
  const allPublicUsers = getOptimizedUserList();

  for (const client of clients.values()) {
    if (client.isAI) continue;

    if (client.ws?.readyState === WebSocket.OPEN) {
      try {
        // ✅ 1. Determine how many games the RECEIVING client has played
        // Checking both 'gamesPlayed' and 'gamePlayed' for safety
        // console.log('Client data:', client);
        
        const gamesPlayedCount = client.gamesPlayed ?? client.gamePlayed ?? 0;

        // ✅ 2. Create a personalized list: Show Cipher ONLY if gamesPlayed === 0
        const personalizedUserList = allPublicUsers.filter((user) => {
          if (user.username === 'Cipher') {
            return gamesPlayedCount === 0;
          }
          return true;
        });

        const message = {
          type: WebSocketMessageType.ONLINE_USERS,
          data: personalizedUserList,
        };

        // console.log('======', personalizedUserList);
        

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