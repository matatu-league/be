// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

// 1. Add gameType to your PublicPlayerData
export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  inGameWith?: string; 
  gameId?: string;
  activeStake?: { amount: number; charge?: number; points?: number };
  gameType: 'WHOT' | 'KADI' | 'MATATU'; 
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const users: PublicPlayerData[] = [];

  const validStakes = [
    { amount: 0, charge: 0, points: 0, name: 'LOSER_PAY' },
    { amount: 50, charge: 0, points: 3, name: 'LOSER_PAY' },
    { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
  ];

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    let displayStake = clientData.stake;
    let displayActiveStake = clientData.activeStake;

    // ✅ FORCE correct stake object for Cipher
    if (clientData.username === 'Cipher') {
      displayStake = { amount: 50, charge: 0, points: 5, name: 'LOSER_PAY' };
      displayActiveStake = { amount: 50, charge: 0, points: 5, name: 'LOSER_PAY' };
    } else {
      // ✅ HEAL TOURNAMENT STAKES: If out of a game, ensure points reset to standard levels
      if (!clientData.inGameWith && !clientData.gameId) {
        const isValidStandard = validStakes.some(vs => 
          vs.amount === displayStake?.amount && 
          vs.points === displayStake?.points && 
          vs.charge === displayStake?.charge
        );
        
        if (!isValidStandard && displayStake) {
          let fallbackAmount = displayStake.amount || 0;
          if (fallbackAmount > 1000) fallbackAmount = 1000;
          
          let matched = validStakes.find(vs => vs.amount === fallbackAmount);
          if (!matched) {
            matched = validStakes.find(vs => vs.amount === 200) || validStakes[0]; // fallback
          }
          
          displayStake = matched;
          displayActiveStake = matched;
          
          // Actively correct memory so it doesn't linger
          clientData.stake = matched;
          clientData.activeStake = matched;
        }
      } else {
        if (displayStake && displayStake.amount > 1000) {
          displayStake = { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' };
        }
        if (displayActiveStake && displayActiveStake.amount > 1000) {
          displayActiveStake = { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' };
        }
      }
    }

    // 2. Safely extract gameType and default to MATATU
    const safeGameType = (clientData.gameType || 'MATATU') as 'WHOT' | 'KADI' | 'MATATU';

    const publicProfile: PublicPlayerData = {
      _id,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: displayStake,
      isAI: !!clientData.isAI,
      inGameWith: clientData.inGameWith, 
      myBattle: clientData.myBattle,
      gameId: clientData.gameId,
      activeStake: displayActiveStake,
      gameType: safeGameType, 
    };

    if (clientData.isAI) {
      users.push(publicProfile);
      continue;
    }

    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      users.push(publicProfile);
    }
  }

  // ------------------------------------------------------------------
  // SORTING LOGIC
  // ------------------------------------------------------------------
  return users.sort((a, b) => {
    const getPriority = (p: PublicPlayerData) => {
      if (p.inGameWith || p.gameId) return 3;
      if ((p.stake?.amount || 0) === 0) return 2;
      return 1;
    };

    const rankA = getPriority(a);
    const rankB = getPriority(b);

    if (rankA !== rankB) {
      return rankA - rankB;
    }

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
  
  // 3. ⚡️ OPTIMIZATION: Pre-group users by game type so we don't run .filter() for every single client
  const usersByGameType: Record<'WHOT' | 'KADI' | 'MATATU', PublicPlayerData[]> = {
    WHOT: [],
    KADI: [],
    MATATU: []
  };

  for (const user of allPublicUsers) {
    if (user.isAI) {
      // ✅ Inject AIs into all game types
      usersByGameType.WHOT.push(user);
      usersByGameType.KADI.push(user);
      usersByGameType.MATATU.push(user);
    } else if (usersByGameType[user.gameType]) {
      // ✅ Regular users go to their specific lobby
      usersByGameType[user.gameType].push(user);
    }
  }

  // ✅ LOG 1: See counts for each game lobby
  console.log(`[BROADCAST] 📡 Grouped Users - MATATU: ${usersByGameType.MATATU.length}, KADI: ${usersByGameType.KADI.length}, WHOT: ${usersByGameType.WHOT.length}`);

  for (const client of clients.values()) {
    if (client.isAI) continue;

    if (client.ws?.readyState === WebSocket.OPEN) {
      try {
        const gamesPlayedCount = client.gamesPlayed ?? client.gamePlayed ?? 0;
        
        // 4. Identify recipient's game type (Default to MATATU)
        const recipientGameType = (client.gameType || 'MATATU') as 'WHOT' | 'KADI' | 'MATATU';
        
        // 5. Fetch the specific pool of users for this client
        const targetUserPool = usersByGameType[recipientGameType];

        // ✅ Create a personalized list: Show Cipher ONLY if gamesPlayed === 0
        const personalizedUserList = targetUserPool.filter((user) => {
          if (user.username === 'Cipher') {
            return gamesPlayedCount === 0;
          }
          return true; // Keep everyone else
        });

        // ✅ LOG 2: Debugging log to track exactly what is sent to each user
        console.log(`[BROADCAST] ➡️ Sending ${personalizedUserList.length} users to ${client.username || client._id} (Lobby: ${recipientGameType}, GamesPlayed: ${gamesPlayedCount})`);

        const message = {
          type: WebSocketMessageType.ONLINE_USERS,
          data: personalizedUserList,
        };

        sendToClient({
          ws: client.ws,
          message: message,
        });
      } catch (error) {
        console.error(`❌ Failed to send to ${client._id}`, error);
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
      console.log(`[BROADCAST] 🧹 Removing inactive client: ${clientData.username || _id}`);
      clients.delete(_id);
      removedCount++;
    }
  }
  
  if (removedCount > 0) {
    console.log(`[BROADCAST] ✨ Cleanup complete. Removed ${removedCount} inactive connection(s).`);
  }
  
  return removedCount;
};