// @ts-nocheck

import { log } from 'console';
import { clients } from '../state';
import { HandleIdentifyProps } from '../types';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';

export const handleUpdateStake = ({ ws, data }: HandleIdentifyProps) => {
  const { _id, stake } = data;

  // ✅ 1. CAP AMOUNT AT 1000
  let requestedAmount = stake?.amount;
  if (typeof requestedAmount === 'number' && requestedAmount > 1000) {
    requestedAmount = 1000;
  }

  const validStakes = [
    { amount: 0, charge: 0, points: 0, name: 'LOSER_PAY' },
    { amount: 50, charge: 0, points: 3, name: 'LOSER_PAY' },
    { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
    { amount: 1000, charge: 50, points: 2, name: 'ALL_PAY' },
  ];

  // ✅ 2. Use requestedAmount (which is now capped) to find the stake
  const matchedStake = validStakes.find((s) => s.amount === requestedAmount);

  const client = clients.get(_id);

  if (client) {
    if (matchedStake) {
      // Use the full matched object from our server-side source of truth
      client.stake = matchedStake;
      broadcastOnlineUsers(ws); // notify all clients
    } else {
      console.warn(`Invalid stake amount received from user ${_id}:`, stake);
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: 'Invalid stake amount provided',
        }),
      );
    }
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