import User from '../models/User';
import AccountCounter from '../models/AccountCounter';

const handleNearbyPlayers = async (uid) => {
  // Fetch top players sorted by points
  const user = await User.findOne({ uid });

  const users = await User.find()
    .sort({ points: -1 })
    .select('id uid username points') // Add `uid` for update
    .exec();

  const currentIndex = users.findIndex(
    (u) => u.id.toString() === user.id.toString(),
  );

  if (currentIndex === -1) {
    return { type: 'ERROR', message: 'User not found in leaderboard' };
  }

  const position = currentIndex + 1;
  const nearby = [];

  // Special handling for first position player - show 2 extra players below
  if (position === 1) {
    // Add the first position player (current user)
    nearby.push({
      userId: user.id,
      username: user.username,
      points: user.points,
      position: 1,
      active: true, // Mark current user as active
    });

    // Add the next 2 players below first position
    for (let i = 1; i <= 2 && currentIndex + i < users.length; i++) {
      const nextPlayer = users[currentIndex + i];
      nearby.push({
        userId: nextPlayer.id,
        username: nextPlayer.username,
        points: nextPlayer.points,
        position: currentIndex + i + 1,
        active: false,
      });
    }
  } else {
    // Standard nearby logic for non-first position players

    // Add player before current (if exists)
    if (currentIndex > 0) {
      const prev = users[currentIndex - 1];
      nearby.push({
        userId: prev.id,
        username: prev.username,
        points: prev.points,
        position: currentIndex, // This should be currentIndex (previous player's position)
        active: false,
      });
    }

    // Add current user with active flag
    nearby.push({
      userId: user.id,
      username: user.username,
      points: user.points,
      position: position,
      active: true, // Mark current user as active
    });

    // Add player after current (if exists)
    if (currentIndex < users.length - 1) {
      const next = users[currentIndex + 1];
      nearby.push({
        userId: next.id,
        username: next.username,
        points: next.points,
        position: currentIndex + 2,
        active: false,
      });
    }
  }

  const updated = await User.findOneAndUpdate(
    { uid: user.uid },
    {
      $set: {
        rank: nearby,
        position,
      },
    },
    { new: true }, // Return updated document
  ).select('-password'); // Optional: exclude sensitive fields

  return updated;
};

export const createUser = async (req, res) => {
  const { uid, username, email, photoURL } = req.body;
  try {
    const existing = await User.findOne({ uid });
    if (existing) return res.status(200).json(existing);

    let counter = await AccountCounter.findOne();
    if (!counter) {
      counter = await AccountCounter.create({ lastAccountId: 2000 });
    }

    const accountId = counter.lastAccountId + 1;
    counter.lastAccountId = accountId;
    await counter.save();

    const newUser = await User.create({
      uid,
      lives: 4,
      balance: 200,
      accountId,
      username,
      email,
      photoURL,
    });

    res.status(201).json(newUser);
  } catch (err) {
    return res
      .status(500)
      .json({ message: 'Error creating user', error: err.message });
  }
};

export const getUser = async (req, res) => {
  const { uid } = req.params;

  try {
    const user = await handleNearbyPlayers(uid);
    if (!user) return res.status(404).json({ message: 'User not found' });

    res.json(user);
  } catch (err) {
    console.log('===============user=====================', err.message);
    return res
      .status(500)
      .json({ message: 'Error fetching user', error: err.message });
  }
};

export const deleteUser = async (req, res) => {
  const { email } = req.params;

  try {
    const user = await User.findOneAndDelete({ email });
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    } else {
      return res.json({ success: true, message: 'User account deleted' });
    }
  } catch (err) {
    return res
      .status(500)
      .json({ message: 'Error deleting user', error: err.message });
  }
};

export const updateUser = async (req, res) => {
  const { uid } = req.params;
  const updateData = req.body;

  try {
    console.log('Phone number already in use by another user====', updateData);
    // If phone number is being updated, check for duplicates
    if (updateData.phoneNumber) {
      const existingUser = await User.findOne({
        phoneNumber: updateData.phoneNumber,
        uid: { $ne: uid }, // exclude the current user
      });
      

      if (existingUser) {
        console.log('Phone number already in use by another user====');
        
        return res
          .status(400)
          .json({ message: 'Phone number already in use by another user' });
      }
    }

    // Update user after validation
    const user = await User.findOneAndUpdate({ uid }, updateData, {
      new: true,
    });

    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    res.json({ success: true, user });
  } catch (err) {
    res
      .status(500)
      .json({ message: 'Error updating user', error: err.message });
  }
};
