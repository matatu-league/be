import { clients } from '../state';
import { HandleIdentifyProps } from '../types';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';

export const handleUpdateStake = ({ ws, data }: HandleIdentifyProps) => {
  const { _id, stake } = data;

  console.log('Updating stake for user:', _id, 'to:', stake);
  

  const client = clients.get(_id);
  if (client) {
    client.stake = stake;
    console.log(`Updated stake for user ${_id} to ${stake}`);
    broadcastOnlineUsers(ws); // notify all clients
  } else {
    console.warn(`User ${_id} not found when trying to update stake.`);
    ws.send(
      JSON.stringify({
        type: 'ERROR',
        message: 'User not connected',
      }),
    );
  }
};
