import { WebSocketMessageType } from '../../types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';

export type PublicPlayerData = Omit<PlayerData, 'ws'>;

interface BroadcastMessage {
  type: keyof typeof WebSocketMessageType;
  data: PublicPlayerData[];
}

// Helper function to clean up inactive connections
const cleanupInactiveConnections = () => {
  const inactiveUIDs: string[] = [];
  
  for (const [uid, clientData] of clients.entries()) {
    const { ws } = clientData;
    
    // Check if WebSocket is in a closed or closing state
    if (ws.readyState === ws.CLOSING || ws.readyState === ws.CLOSED) {
      inactiveUIDs.push(uid);
    }
  }
  
  // Remove inactive clients
  inactiveUIDs.forEach(uid => {
    console.log(`Removing inactive client: ${uid}`);
    clients.delete(uid);
  });
  
  return inactiveUIDs.length > 0;
};

// Implementation
export const broadcastOnlineUsers = () => {
  // Clean up inactive connections before broadcasting
  cleanupInactiveConnections();
  
  const onlineUsers: PublicPlayerData[] = Array.from(clients.entries())
    .filter(([uid]) => uid) // Only include entries with valid UIDs
    .map(([uid, clientData]) => ({
      uid,
      username: clientData.username,
      avatar: clientData.avatar,
      balance: clientData.balance,
      stake: clientData.stake,
      isAI: clientData.isAI || false, // Include isAI flag
    }));

  // Sort users: real users first, then AI users at the bottom
  const sortedUsers = onlineUsers.sort((a, b) => {
    // If both are AI or both are not AI, maintain their current order
    if (a.isAI === b.isAI) return 0;
    // If a is AI and b is not, a goes after b (bottom)
    if (a.isAI && !b.isAI) return 1;
    // If a is not AI and b is, a goes before b (top)
    return -1;
  });

  // Remove the isAI flag from the data sent to clients (if you don't want to expose it)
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

  // Send to all connected clients (only those with OPEN connections)
  for (const [uid, { ws }] of clients) {
    if (ws.readyState === ws.OPEN) {
      ws.send(message);
    } else if (ws.readyState === ws.CLOSING || ws.readyState === ws.CLOSED) {
      // Extra safety: remove if we find any during broadcast
      console.log(`Removing stale client during broadcast: ${uid}`);
      clients.delete(uid);
    }
  }
};