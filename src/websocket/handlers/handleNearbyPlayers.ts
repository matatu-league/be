import User from '../../models/User';

// Type Definitions
interface NearbyPlayer {
  userId: string;
  username: string;
  points: number;
  position: number;
  active: boolean;
}

interface ErrorResponse {
  type: 'ERROR';
  message: string;
}

type NearbyPlayersResponse = NearbyPlayer[] | ErrorResponse;

// Implementation
export const handleNearbyPlayers = async (uid: string): Promise<NearbyPlayersResponse> => {
  const user = await User.findOne({ uid }).exec();
  if (!user) {
    return { type: 'ERROR', message: 'User not found' };
  }

  // Get top players sorted by points
  const users = await User.find()
    .sort({ points: -1 })
    .select('id username points') // Only fetch required fields
    .lean()
    .exec();

  const currentIndex = users.findIndex(
    (u) => u._id.toString() === user._id.toString(),
  );

  if (currentIndex === -1) {
    return { type: 'ERROR', message: 'User not found in leaderboard' };
  }

  const rank = {
    position: currentIndex + 1,
  };

  // Build nearby list - always show 3 records
  const nearby: NearbyPlayer[] = [];

  if (currentIndex === 0) {
    // User is in first place - show top 3
    for (let i = 0; i < Math.min(3, users.length); i++) {
      nearby.push({
        userId: users[i]._id.toString(),
        username: users[i].username,
        points: users[i].points,
        position: i + 1,
        active: i === currentIndex
      });
    }
  } else {
    // User is not in first place - show previous, current, and next (if available)
    
    // Add previous player
    if (currentIndex > 0) {
      nearby.push({
        userId: users[currentIndex - 1]._id.toString(),
        username: users[currentIndex - 1].username,
        points: users[currentIndex - 1].points,
        position: currentIndex, // 1-based index
        active: false
      });
    }

    // Add current player
    nearby.push({
      userId: user._id.toString(),
      username: user.username,
      points: user.points,
      position: currentIndex + 1,
      active: true
    });

    // Add next player
    if (currentIndex < users.length - 1) {
      nearby.push({
        userId: users[currentIndex + 1]._id.toString(),
        username: users[currentIndex + 1].username,
        points: users[currentIndex + 1].points,
        position: currentIndex + 2,
        active: false
      });
    }

    // If we still need more records to reach 3, add additional ones
    while (nearby.length < 3 && nearby.length < users.length) {
      const nextIndex = currentIndex + nearby.length;
      if (nextIndex < users.length) {
        nearby.push({
          userId: users[nextIndex]._id.toString(),
          username: users[nextIndex].username,
          points: users[nextIndex].points,
          position: nextIndex + 1,
          active: false
        });
      } else {
        break;
      }
    }
  }

  await User.updateOne(
    { uid },
    {
      $set: {
        rank: nearby,
        position: rank.position,
      },
    }
  ).exec();

  return nearby;
};