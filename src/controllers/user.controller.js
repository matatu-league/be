import User from '../models/User';
import AccountCounter from '../models/AccountCounter';
import Tournament from '../models/Tournament';

export const ensurePublicTournament = async () => {
  try {
    // First, check if there's any active public tournament
    let publicTournament = await Tournament.findOne({ 
      status: 'active',
      type: 'public'
    });

    console.log('=====publicTournament====', publicTournament);
    
    
    if (!publicTournament) {
      // If no active public tournament exists, create one
      publicTournament = await Tournament.create({
        name: 'Global Championship',
        type: 'public',
        status: 'active',
        levels: 7,
        grandPrize: {
          type: 'coins',
          value: 10000
        },
      });
      console.log('✅ Created public tournament:', publicTournament._id);
    } else {
      console.log('✅ Active public tournament found:', publicTournament._id);
    }
    
    return publicTournament;
  } catch (error) {
    console.error('❌ Error ensuring public tournament:', error);
    throw error;
  }
};

// Initialize public tournament on application start
export const initializeTournaments = async () => {
  try {
    await ensurePublicTournament();
    console.log('✅ Tournament initialization complete');
  } catch (error) {
    console.error('❌ Error initializing tournaments:', error);
  }
};

// Function to clean up invalid tournament progress entries
export const cleanupInvalidTournamentProgress = async (user) => {
  try {
    if (!user.tournamentProgress || user.tournamentProgress.length === 0) {
      return user;
    }

    const validProgressEntries = [];
    const invalidTournamentIds = [];

    // Check each tournament progress entry
    for (const progress of user.tournamentProgress) {
      if (progress.tournamentId) {
        // Check if tournament still exists
        const tournament = await Tournament.findById(progress.tournamentId);
        if (tournament) {
          validProgressEntries.push(progress);
        } else {
          invalidTournamentIds.push(progress.tournamentId);
          console.log(`🧹 Found invalid tournament reference: ${progress.tournamentId} for user: ${user.username}`);
        }
      }
    }

    // If we found invalid entries, update the user
    if (invalidTournamentIds.length > 0) {
      console.log(`🧹 Cleaning up ${invalidTournamentIds.length} invalid tournament entries for user: ${user.username}`);
      
      await User.findByIdAndUpdate(
        user._id,
        { $set: { tournamentProgress: validProgressEntries } }
      );

      // Return updated user object
      user.tournamentProgress = validProgressEntries;
    }

    return user;
  } catch (error) {
    console.error('❌ Error cleaning up tournament progress:', error);
    return user; // Return original user if cleanup fails
  }
};

// Updated ensureUserTournamentProgress function
export const ensureUserTournamentProgress = async (user) => {
  try {
    // First clean up any invalid tournament progress
    const cleanedUser = await cleanupInvalidTournamentProgress(user);
    
    const publicTournament = await ensurePublicTournament();
    
    // Check if user already has progress in the public tournament
    const existingProgress = cleanedUser.tournamentProgress?.find(
      progress => progress.tournamentId?.toString() === publicTournament._id.toString()
    );
    
    if (!existingProgress) {
      // Add public tournament progress to user
      const tournamentProgress = {
        tournamentId: publicTournament._id,
        currentLevel: 1,
        opponentsPlayed: [],
        status: 'active',
        lastUpdated: new Date()
      };
      
      // Update user with new tournament progress - include all fields
      const updatedUser = await User.findByIdAndUpdate(
        cleanedUser._id,
        { 
          $push: { tournamentProgress: tournamentProgress }
        },
        { new: true }
      ).populate('tournamentProgress.tournamentId', 'name type levels grandPrize status allowedUsers matchFormat entryFee');
      
      console.log(`✅ Added public tournament progress for user: ${cleanedUser.username}`);
      return updatedUser;
    }
    
    // User already has tournament progress, just populate the data with all fields
    return await User.findById(cleanedUser._id)
      .populate('tournamentProgress.tournamentId', 'name type levels grandPrize status allowedUsers matchFormat entryFee');
      
  } catch (error) {
    console.error('❌ Error ensuring user tournament progress:', error);
    throw error;
  }
};

// Updated function to get all user tournaments with all fields
export const getUserTournaments = async (user) => {
  try {
    // First clean up any invalid tournament progress
    const cleanedUser = await cleanupInvalidTournamentProgress(user);
    
    // Ensure user has tournament progress populated - include all tournament fields
    const userWithTournaments = await User.findById(cleanedUser._id)
      .populate('tournamentProgress.tournamentId', 'name type levels grandPrize status allowedUsers matchFormat entryFee');

    if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
      return [];
    }

    // Transform tournament progress into the desired format, filtering out null tournaments
    const tournaments = userWithTournaments.tournamentProgress
      .filter(progress => progress.tournamentId) // Filter out entries with null/undefined tournamentId
      .map(progress => {
        const tournament = progress.tournamentId;
        
        return {
          grandPrize: tournament.grandPrize,
          _id: tournament._id,
          name: tournament.name,
          type: tournament.type,
          allowedUsers: tournament.allowedUsers || [],
          levels: tournament.levels,
          matchFormat: tournament.matchFormat || 3, // Default to 3 if not set
          entryFee: tournament.entryFee || 100, // Default to 100 if not set
          status: tournament.status,
          currentLevel: progress.currentLevel,
          opponentsPlayed: progress.opponentsPlayed,
          userStatus: progress.status,
          lastUpdated: progress.lastUpdated,
          tournamentId: tournament._id.toString()
        };
      });

    return tournaments;
  } catch (error) {
    console.error('❌ Error getting user tournaments:', error);
    throw error;
  }
};

// New function to get all user tournaments in the desired format
// export const getUserTournaments = async (user) => {
//   try {
//     // First clean up any invalid tournament progress
//     const cleanedUser = await cleanupInvalidTournamentProgress(user);
    
//     // Ensure user has tournament progress populated
//     const userWithTournaments = await User.findById(cleanedUser._id)
//       .populate('tournamentProgress.tournamentId', 'name type levels grandPrize status');

//     if (!userWithTournaments || !userWithTournaments.tournamentProgress) {
//       return [];
//     }

//     // Transform tournament progress into the desired format, filtering out null tournaments
//     const tournaments = userWithTournaments.tournamentProgress
//       .filter(progress => progress.tournamentId) // Filter out entries with null/undefined tournamentId
//       .map(progress => {
//         const tournament = progress.tournamentId;
        
//         return {
//           grandPrize: tournament.grandPrize,
//           _id: tournament._id.toString(),
//           name: tournament.name,
//           type: tournament.type,
//           levels: tournament.levels,
//           status: tournament.status,
//           currentLevel: progress.currentLevel,
//           opponentsPlayed: progress.opponentsPlayed,
//           userStatus: progress.status,
//           lastUpdated: progress.lastUpdated,
//           tournamentId: tournament._id.toString()
//         };
//       });

//     return tournaments;
//   } catch (error) {
//     console.error('❌ Error getting user tournaments:', error);
//     throw error;
//   }
// };

const handleNearbyPlayers = async (uid) => {
  try {
    // Fetch user
    const user = await User.findOne({ uid });
    if (!user) {
      return { type: 'ERROR', message: 'User not found' };
    }

    // Clean up invalid tournament progress and ensure user has default tournament progress
    const userWithTournament = await ensureUserTournamentProgress(user);

    // Fetch top players sorted by points
    const users = await User.find()
      .sort({ points: -1 })
      .select('id uid username points') 
      .exec();

    const currentIndex = users.findIndex(
      (u) => u.id.toString() === userWithTournament.id.toString(),
    );

    if (currentIndex === -1) {
      return { type: 'ERROR', message: 'User not found in leaderboard' };
    }

    const position = currentIndex + 1;
    const nearby = [];

    // Special handling for first position player - show 2 extra players below
    if (position === 1) {
      nearby.push({
        userId: userWithTournament.id,
        username: userWithTournament.username,
        points: userWithTournament.points,
        position: 1,
        active: true,
      });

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
      if (currentIndex > 0) {
        const prev = users[currentIndex - 1];
        nearby.push({
          userId: prev.id,
          username: prev.username,
          points: prev.points,
          position: currentIndex,
          active: false,
        });
      }

      nearby.push({
        userId: userWithTournament.id,
        username: userWithTournament.username,
        points: userWithTournament.points,
        position: position,
        active: true,
      });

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

    // Get all tournaments for the user (this will be cleaned up)
    const tournaments = await getUserTournaments(userWithTournament);

    // Update user with rank and return with tournament data, excluding tournamentProgress
    const updated = await User.findOneAndUpdate(
      { uid: userWithTournament.uid },
      {
        $set: {
          rank: nearby,
          position,
        },
      },
      { new: true }
    )
    .select('-password -tournamentProgress'); // Exclude both password and tournamentProgress

    // Add tournaments to the response
    const userResponse = {
      ...updated.toObject(),
      tournaments: tournaments
    };

    return userResponse;
    
  } catch (error) {
    console.error('❌ Error in handleNearbyPlayersWithTournament:', error);
    throw error;
  }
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

// Function to add a user to a specific tournament
export const addUserToTournament = async (userId, tournamentId) => {
  try {
    const tournament = await Tournament.findById(tournamentId);
    if (!tournament) {
      throw new Error('Tournament not found');
    }

    const user = await User.findById(userId);
    if (!user) {
      throw new Error('User not found');
    }

    // Clean up invalid tournament progress first
    await cleanupInvalidTournamentProgress(user);

    // Check if user is already in this tournament
    const existingProgress = user.tournamentProgress?.find(
      progress => progress.tournamentId?.toString() === tournamentId.toString()
    );

    if (existingProgress) {
      throw new Error('User already in this tournament');
    }

    // Add tournament progress
    const tournamentProgress = {
      tournamentId: tournament._id,
      currentLevel: 1,
      opponentsPlayed: [],
      status: 'active',
      lastUpdated: new Date()
    };

    await User.findByIdAndUpdate(
      userId,
      { $push: { tournamentProgress: tournamentProgress } },
      { new: true }
    );

    console.log(`✅ Added user ${user.username} to tournament: ${tournament.name}`);
    return tournament;
  } catch (error) {
    console.error('❌ Error adding user to tournament:', error);
    throw error;
  }
};

// Function to get all active tournaments
export const getActiveTournaments = async () => {
  try {
    const tournaments = await Tournament.find({ 
      status: 'active' 
    }).sort({ type: 1, createdAt: -1 }); // Public tournaments first, then by creation date
    
    return tournaments;
  } catch (error) {
    console.error('❌ Error getting active tournaments:', error);
    throw error;
  }
};

// Fixed updateUser function - was missing export and function declaration
export const updateUser = async (req, res) => {
  const { uid } = req.params;
  const updateData = req.body;

  try {
    console.log('Updating user with data:', updateData);
    // If phone number is being updated, check for duplicates
    if (updateData.phoneNumber) {
      const existingUser = await User.findOne({
        phoneNumber: updateData.phoneNumber,
        uid: { $ne: uid }, // exclude the current user
      });
      
      if (existingUser) {
        console.log('Phone number already in use by another user');
        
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