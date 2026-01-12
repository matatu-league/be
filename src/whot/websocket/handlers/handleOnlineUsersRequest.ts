// @ts-nocheck
import { WebSocket } from 'ws'; // or from 'uWebSockets.js' or native, depending on your setup
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients } from '../state';
import { PlayerData } from '../types';

export type PublicPlayerData = Omit<PlayerData, 'ws'>;

interface OnlineUsersMessage {
  type: keyof typeof WebSocketMessageType;
  users: PublicPlayerData[];
}

export const handleOnlineUsersRequest = async (
  ws: WebSocket,
): Promise<void> => {
  const onlineUsers: PublicPlayerData[] = Array.from(clients.entries())
    .filter(([_id]) => !!_id)
    .map(([_id, { username, balance, avatar, stake }]) => ({
      _id,
      username,
      balance,
      avatar,
      stake,
    }));

  const message: OnlineUsersMessage = {
    type: 'ONLINE_USERS',
    data: onlineUsers,
  };

  ws.send(JSON.stringify(message));
};
