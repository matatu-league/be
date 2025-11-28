// @ts-nocheck
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';

export type PublicPlayerData = Omit<PlayerData, 'ws'>;

interface BroadcastMessage {
  type: keyof typeof WebSocketMessageType;
  data: PublicPlayerData[];
}

// Helper function to clean up inactive connections
const cleanupInactiveConnections = (): string[] => {
  const inactiveUIDs: string[] = [];
  
  for (const [uid, clientData] of clients.entries()) {
    const { ws, isAI } = clientData;
    
    // Skip AI bots - they don't have real WebSocket connections
    if (isAI) {
      continue;
    }
    
    // Check if WebSocket is in a closed or closing state
    if (ws.readyState === ws.CLOSING || ws.readyState === ws.CLOSED) {
      console.log(`🧹 Cleaning up inactive client: ${uid}`);
      inactiveUIDs.push(uid);
    }
  }
  
  // Remove inactive clients
  inactiveUIDs.forEach(uid => clients.delete(uid));
  
  return inactiveUIDs;
};

// Check if WebSocket is truly ready to receive messages
const isWebSocketReady = (ws: WebSocket): boolean => {
  return ws.readyState === ws.OPEN;
};

// Implementation with better error handling and logging
export const broadcastOnlineUsers = (logContext?: string) => {
  const context = logContext ? `[${logContext}]` : '';
  console.log(`📡 ${context} Broadcasting online users...`);
  
  // Clean up inactive connections before broadcasting
  const removedUIDs = cleanupInactiveConnections();
  if (removedUIDs.length > 0) {
    console.log(`🧹 ${context} Removed ${removedUIDs.length} inactive clients`);
  }
  
  // Build online users list - includes both real users and AI bots
  const onlineUsers: PublicPlayerData[] = Array.from(clients.entries())
    .filter(([uid, clientData]) => {
      // Filter out invalid entries
      if (!uid || !clientData.ws) {
        console.warn(`⚠️ ${context} Skipping invalid entry: uid=${uid}`);
        return false;
      }
      
      // Include AI bots regardless of WebSocket state (they don't have real connections)
      if (clientData.isAI) {
        return true;
      }
      
      // Only include real users with OPEN connections
      if (clientData.ws.readyState !== clientData.ws.OPEN) {
        console.warn(`⚠️ ${context} Skipping non-open connection: ${uid} (state=${clientData.ws.readyState})`);
        return false;
      }
      
      return true;
    })
    .map(([uid, clientData]) => ({
      uid,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: clientData.stake,
      isAI: clientData.isAI || false,
    }));

  console.log(`📊 ${context} Total active users: ${onlineUsers.length} (AI bots: ${onlineUsers.filter(u => u.isAI).length}, Real users: ${onlineUsers.filter(u => !u.isAI).length})`);

  // Sort users: real users first, then AI users at the bottom
  const sortedUsers = onlineUsers.sort((a, b) => {
    if (a.isAI === b.isAI) return 0;
    if (a.isAI && !b.isAI) return 1;
    return -1;
  });

  // Remove the isAI flag from the data sent to clients
  const publicUsers = sortedUsers.map(({ uid, username, avatar, balance, stake }) => ({
    uid,
    username,
    avatar,
    balance,
    stake,
  }));

  const message: string = JSON.stringify({
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  } as BroadcastMessage);

  // Send to all connected clients with error handling
  let sentCount = 0;
  let failedCount = 0;
  
  for (const [uid, { ws, isAI }] of clients) {
    // Skip AI bots - they don't receive messages
    if (isAI) {
      continue;
    }
    
    if (!isWebSocketReady(ws)) {
      console.warn(`⚠️ ${context} Skipping non-ready WebSocket for ${uid}`);
      continue;
    }
    
    try {
      ws.send(message);
      sentCount++;
    } catch (error) {
      console.error(`❌ ${context} Failed to send to ${uid}:`, error);
      failedCount++;
      
      // Mark for cleanup on next broadcast
      if (ws.readyState === ws.CLOSING || ws.readyState === ws.CLOSED) {
        console.log(`🧹 ${context} Marking ${uid} for cleanup`);
        clients.delete(uid);
      }
    }
  }
  
  console.log(`✅ ${context} Broadcast complete: sent=${sentCount}, failed=${failedCount}, total_users=${publicUsers.length}`);
};

// NEW: Function to request online users (can be called when client connects)
export const sendOnlineUsersToClient = (uid: string) => {
  const clientData = clients.get(uid);
  
  if (!clientData) {
    console.warn(`⚠️ Client ${uid} not found in clients map`);
    return;
  }
  
  // AI bots don't receive messages
  if (clientData.isAI) {
    console.warn(`⚠️ Cannot send to AI bot ${uid}`);
    return;
  }
  
  if (!isWebSocketReady(clientData.ws)) {
    console.warn(`⚠️ WebSocket not ready for ${uid}`);
    return;
  }
  
  // Build users list (same logic as broadcast) - includes AI bots
  cleanupInactiveConnections();
  
  const onlineUsers: PublicPlayerData[] = Array.from(clients.entries())
    .filter(([id, data]) => {
      // Include AI bots regardless of connection state
      if (data.isAI) {
        return true;
      }
      // Only include real users with OPEN connections
      return id && data.ws.readyState === data.ws.OPEN;
    })
    .map(([id, data]) => ({
      uid: id,
      username: data.username,
      avatar: data.avatar,
      balance: data.balance,
      stake: data.stake,
      isAI: data.isAI || false,
    }));
  
  const sortedUsers = onlineUsers.sort((a, b) => {
    if (a.isAI === b.isAI) return 0;
    if (a.isAI && !b.isAI) return 1;
    return -1;
  });
  
  const publicUsers = sortedUsers.map(({ uid, username, avatar, balance, stake }) => ({
    uid,
    username,
    avatar,
    balance,
    stake,
  }));
  
  const message = JSON.stringify({
    type: WebSocketMessageType.ONLINE_USERS,
    data: publicUsers,
  });
  
  try {
    clientData.ws.send(message);
    console.log(`✅ Sent online users list to ${uid} (${publicUsers.length} users: ${publicUsers.filter((u: any) => onlineUsers.find(ou => ou.uid === u.uid)?.isAI).length} AI bots, ${publicUsers.length - publicUsers.filter((u: any) => onlineUsers.find(ou => ou.uid === u.uid)?.isAI).length} real users)`);
  } catch (error) {
    console.error(`❌ Failed to send online users to ${uid}:`, error);
  }
};