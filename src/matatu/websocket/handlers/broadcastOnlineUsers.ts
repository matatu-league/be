// @ts-nocheck
import WebSocket from 'ws';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';
import { sendToClient } from '../wsUtil';

// ✅ UPDATE: Interface now includes opponentData for paired players
export interface PublicPlayerData extends Omit<PlayerData, 'ws'> {
  inGameWith?: string;
  opponentData?: {
    _id: string;
    username: string;
    avatar: string;
    stake?: { amount: number; charge?: number; points?: number };
  };
  gameId?: string; // ✅ NEW: Game ID for active games
  activeStake?: { amount: number; charge?: number; points?: number }; // ✅ NEW: Stake being played
}

/**
 * ⚡️ OPTIMIZATION: Single-pass List Builder with Pairing Logic
 * Builds, sanitizes, and sorts the user list in one go.
 * Pairs players who are in game together into a single entry.
 * * AI PLAYERS: Always included with stake set to 0
 * * REAL PLAYERS: Only included if online (WebSocket OPEN)
 * * PAIRED PLAYERS: Combined into one entry with opponentData
 */
const getOptimizedUserList = (): PublicPlayerData[] => {
  const realUsers: PublicPlayerData[] = [];
  const aiUsers: PublicPlayerData[] = [];
  const pairedPlayers = new Set<string>(); // Track already processed player pairs

  for (const [_id, clientData] of clients) {
    if (!_id || !clientData) continue;

    // Skip if already processed as part of a pair
    if (pairedPlayers.has(_id)) continue;

    // AI Players: Always include, force stake to 0
    if (clientData.isAI) {
      // Check if AI is paired with a real player
      if (clientData.inGameWith) {
        const opponentId = clientData.inGameWith;
        const opponent = clients.get(opponentId);
        
        // If opponent exists and is also in game with this AI (mutual pair)
        if (opponent && opponent.inGameWith === _id) {
          const publicProfile: PublicPlayerData = {
            _id,
            username: clientData.username,
            avatar: clientData.avatar,
            balance: clientData.balance,
            stake: { amount: 0 }, // AI always has 0 stake
            isAI: true,
            inGameWith: clientData.inGameWith,
            myBattle: clientData.myBattle,
            gameId: clientData.gameId, // ✅ Include game ID if in active game
            activeStake: clientData.activeStake, // ✅ Include active stake
            // ✅ Include opponent data with their stake
            opponentData: {
              _id: opponent._id,
              username: opponent.username,
              avatar: opponent.avatar,
              stake: opponent.stake,
            }
          };
          
          aiUsers.push(publicProfile);
          pairedPlayers.add(_id);
          pairedPlayers.add(opponentId); // Mark both as processed
          continue;
        }
      }
      
      // Not paired or opponent not found - send AI as single player
      const publicProfile: PublicPlayerData = {
        _id,
        username: clientData.username,
        avatar: clientData.avatar,
        balance: clientData.balance,
        stake: { amount: 0 },
        isAI: true,
        inGameWith: clientData.inGameWith,
        myBattle: clientData.myBattle,
        gameId: clientData.gameId, // ✅ Include even for unpaired
        activeStake: clientData.activeStake,
      };
      aiUsers.push(publicProfile);
      continue;
    }

    // Real Players: Only include if websocket is OPEN
    const isReady = clientData.ws?.readyState === WebSocket.OPEN;
    if (isReady) {
      // Check if this player is paired with someone
      if (clientData.inGameWith) {
        const opponentId = clientData.inGameWith;
        const opponent = clients.get(opponentId);
        
        // If opponent exists and is also in game with this player (mutual pair)
        if (opponent && opponent.inGameWith === _id) {
          const publicProfile: PublicPlayerData = {
            _id,
            username: clientData.username,
            avatar: clientData.avatar,
            balance: clientData.balance,
            stake: clientData.stake,
            isAI: false,
            inGameWith: clientData.inGameWith,
            myBattle: clientData.myBattle,
            gameId: clientData.gameId, // ✅ Include game ID
            activeStake: clientData.activeStake, // ✅ Include active stake
            // ✅ Include opponent data with their stake
            opponentData: {
              _id: opponent._id,
              username: opponent.username,
              avatar: opponent.avatar,
              stake: opponent.stake,
            }
          };
          
          realUsers.push(publicProfile);
          pairedPlayers.add(_id);
          pairedPlayers.add(opponentId); // Mark both as processed
          continue;
        }
      }
      
      // Not paired or opponent not found - send as single player
      const publicProfile: PublicPlayerData = {
        _id,
        username: clientData.username,
        avatar: clientData.avatar,
        balance: clientData.balance,
        stake: clientData.stake,
        isAI: false,
        inGameWith: clientData.inGameWith,
        myBattle: clientData.myBattle,
        gameId: clientData.gameId, // ✅ Include even for unpaired
        activeStake: clientData.activeStake,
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
  // console.log(`[BROADCAST] Sending ${publicUsers.length} users`);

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
