// @ts-nocheck
import { initializeDeck } from './cardUtils';

const mockUser = {
  id: '681d943b59acf0da1ab70f15',
  uid: 't2MhZVmRGKeGa10aEYFi4P9aDCi1',
  username: '1swaib',
  avatar: 1,
  balance: 1000,
  hand: [],
  ready: false,
  stake: 200,
  status: 'WAITING',
};

const mockOpponent = {
  id: 'iHMzzte0vLZG4QTbWbQS8wYdve22',
  uid: 'iHMzzte0vLZG4QTbWbQS8wYdve22',
  username: 'TestOpponent',
  avatar: 1,
  balance: 1500,
  hand: [],
  ready: false,
  stake: 200,
  status: 'WAITING',
};

(async () => {
  try {
    const { gameState } = await initializeDeck({
      user: mockUser,
      opponent: mockOpponent,
    });
  } catch (error) {
    console.error('Error initializing game state:', error);
  }
})();
