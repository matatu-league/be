//@ts-nocheck
import mongoose from 'mongoose';
import { clients, pendingRequests } from '../../state';
import { handleAIGameRequest } from '../../aiPlayer';
import { GameRequest, GameStake, PlayerInfo } from '../../types';
import { generateId } from '../../wsUtil';
import { handleGameRequestAccepted } from '../handleGameRequestAccepted';
import { WebSocket } from 'ws';

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

const userToPlayerInfo = (user: any, gameStake: GameStake): PlayerInfo => {
  return {
    _id: String(user._id), // Explicit string conversion
    username: user.username,
    avatar: user.avatar,
    balance: user.balance,
    stake: gameStake,
    isAI: user.isAI,
  };
};

const getStageNameForLevel = (level: number, totalLevels: number): string => {
  const levelNameOptions = [
    'Stage 1', 'Stage 2', 'Round of 32', 'Round 16',
    'Quarter Finals', 'Semi Finals', 'Finals',
  ];
  
  // ✅ FIX: Handle edge cases for level indexing
  if (level < 1 || level > totalLevels) {
    console.warn(`⚠️ Invalid level ${level} for tournament with ${totalLevels} levels`);
    return `Stage ${level}`;
  }
  
  return levelNameOptions[level - 1] || `Stage ${level}`;
};

const getOrCreateLevelData = (
  tournamentProgress,
  level,
  opponent,
  tournament,
  currentPlayerUid,
) => {
  let levelData = tournamentProgress.levels.find((l) => l.level === level);
  const currentPlayerIdStr = String(currentPlayerUid);
  const opponentIdStr = String(opponent._id);

  if (!levelData) {
    // ✅ Fix: Robust check for tournament levels (Array vs Number)
    const totalLevels = Array.isArray(tournament.levels) 
      ? tournament.levels.length 
      : (tournament.levels || 1);
      
    const stageName = getStageNameForLevel(level, totalLevels);
    const scoresObject = {};
    scoresObject[currentPlayerIdStr] = 0;
    scoresObject[opponentIdStr] = 0;

    levelData = {
      level: level,
      stageName: stageName,
      opponent: {
        userId: opponent._id, // Keep as ObjectId for Mongoose ref
        username: opponent.username,
        avatar: opponent.avatar,
      },
      scores: scoresObject,
      status: 'pending',
    };

    tournamentProgress.levels.push(levelData);
    
    // Check using string comparison
    if (!tournamentProgress.opponentsPlayed.some((id) => String(id) === opponentIdStr)) {
      tournamentProgress.opponentsPlayed.push(opponent._id);
    }
  } else {
    // Sanitize scores object (Handle Mongoose Map conversion)
    if (!levelData.scores || typeof levelData.scores !== 'object') {
      levelData.scores = {};
    } else if (levelData.scores instanceof Map || (levelData.scores as any).get) {
      // ✅ Fix: Explicitly handle Mongoose Map to Object conversion
      const plainScores = {};
      if (levelData.scores instanceof Map) {
         levelData.scores.forEach((value, key) => (plainScores[key] = value));
      } else {
         // Fallback if it behaves like a Map but isn't instance of global Map
         try {
           plainScores[currentPlayerIdStr] = levelData.scores.get(currentPlayerIdStr) || 0;
           plainScores[opponentIdStr] = levelData.scores.get(opponentIdStr) || 0;
         } catch (e) {
           console.warn('Failed to convert scores Map', e);
         }
      }
      levelData.scores = plainScores;
    }

    // Initialize using string keys if undefined
    if (typeof levelData.scores[currentPlayerIdStr] === 'undefined') {
      levelData.scores[currentPlayerIdStr] = 0;
    }
    if (typeof levelData.scores[opponentIdStr] === 'undefined') {
      levelData.scores[opponentIdStr] = 0;
    }
  }

  return levelData;
};

const createTournamentProgress = (tournamentId: string, level: number = 1) => {
  return {
    tournamentId: new mongoose.Types.ObjectId(tournamentId),
    currentLevel: level,
    levels: [],
    opponentsPlayed: [],
    status: 'active',
    lastUpdated: new Date(),
  };
};

export const updateTournamentProgress = async (
  gameState,
  winnerUser,
  loserUser,
  tournament,
  models?, 
) => {
  // ✅ FIX: Validate input parameters
  if (!gameState || !winnerUser || !loserUser || !tournament) {
    console.error('❌ Invalid parameters passed to updateTournamentProgress');
    return {
      tournamentCompleted: false,
      grandPrizeAwarded: false,
      winnerNewLevel: null,
      loserResetToLevel: null,
      matchWinner: null,
      matchInProgress: true,
      currentScore: {},
      requiredWins: 0,
      tournamentProgressRemoved: { winner: false, loser: false },
    };
  }

  // Convert IDs to strings explicitly for reliable usage
  const winnerIdStr = String(winnerUser._id);
  const loserIdStr = String(loserUser._id);
  const tournamentIdStr = String(gameState.tournamentId || tournament._id);

  // ✅ FIX: Initialize tournamentProgress array if it doesn't exist
  if (!Array.isArray(winnerUser.tournamentProgress)) {
    winnerUser.tournamentProgress = [];
  }
  if (!Array.isArray(loserUser.tournamentProgress)) {
    loserUser.tournamentProgress = [];
  }

  // Find index using string comparison
  let winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
    (tp) => String(tp.tournamentId) === tournamentIdStr,
  );
  let loserTournamentProgressIndex = loserUser.tournamentProgress.findIndex(
    (tp) => String(tp.tournamentId) === tournamentIdStr,
  );

  if (winnerTournamentProgressIndex === -1) {
    winnerUser.tournamentProgress.push(createTournamentProgress(tournamentIdStr));
    winnerTournamentProgressIndex = winnerUser.tournamentProgress.length - 1;
  }
  if (loserTournamentProgressIndex === -1) {
    loserUser.tournamentProgress.push(createTournamentProgress(tournamentIdStr));
    loserTournamentProgressIndex = loserUser.tournamentProgress.length - 1;
  }

  const winnerTournamentProgress = winnerUser.tournamentProgress[winnerTournamentProgressIndex];
  const loserTournamentProgress = loserUser.tournamentProgress[loserTournamentProgressIndex];

  // ✅ FIX: Validate currentLevel is within bounds
  const totalLevels = Array.isArray(tournament.levels) 
    ? tournament.levels.length 
    : (tournament.levels || 1);

  if (winnerTournamentProgress.currentLevel < 1) {
    winnerTournamentProgress.currentLevel = 1;
  }
  if (winnerTournamentProgress.currentLevel > totalLevels) {
    console.warn(`⚠️ Winner's current level ${winnerTournamentProgress.currentLevel} exceeds total levels ${totalLevels}`);
    winnerTournamentProgress.currentLevel = totalLevels;
  }

  if (loserTournamentProgress.currentLevel < 1) {
    loserTournamentProgress.currentLevel = 1;
  }
  if (loserTournamentProgress.currentLevel > totalLevels) {
    console.warn(`⚠️ Loser's current level ${loserTournamentProgress.currentLevel} exceeds total levels ${totalLevels}`);
    loserTournamentProgress.currentLevel = totalLevels;
  }

  const winnerLevelData = getOrCreateLevelData(
    winnerTournamentProgress, 
    winnerTournamentProgress.currentLevel, 
    loserUser, 
    tournament, 
    winnerUser._id
  );
  const loserLevelData = getOrCreateLevelData(
    loserTournamentProgress, 
    loserTournamentProgress.currentLevel, 
    winnerUser, 
    tournament, 
    loserUser._id
  );

  // Increment scores using string keys
  // Note: getOrCreateLevelData ensures .scores is a plain object now
  winnerLevelData.scores[winnerIdStr] = Number(winnerLevelData.scores[winnerIdStr]) + 1;
  loserLevelData.scores[winnerIdStr] = Number(loserLevelData.scores[winnerIdStr]) + 1; // Update winner's score in loser's data

  // ✅ FIX: Also update loser's score in both players' data for consistency
  winnerLevelData.scores[loserIdStr] = Number(winnerLevelData.scores[loserIdStr]) || Number(loserLevelData.scores[loserIdStr]) || 0;
  loserLevelData.scores[loserIdStr] = Number(loserLevelData.scores[loserIdStr]) || 0;

  winnerUser.markModified('tournamentProgress');
  loserUser.markModified('tournamentProgress');

  // Match Format Logic (Best of X)
  const requiredWins = getRequiredWins(tournament.matchFormat);
  const winnerScore = Number(winnerLevelData.scores[winnerIdStr]) || 0;
  const loserScore = Number(winnerLevelData.scores[loserIdStr]) || 0;

  console.log(`[TournamentProgress] Winner: ${winnerIdStr}, Loser: ${loserIdStr}, Scores: ${winnerScore}-${loserScore}, Required: ${requiredWins}`);

  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;
  let winnerWonMatch = false;
  let loserWonMatch = false;
  let removeWinnerTournamentProgress = false;
  let removeLoserTournamentProgress = false;

  // Determine Match Winner
  if (winnerScore >= requiredWins) {
    winnerWonMatch = true;
  } else if (loserScore >= requiredWins) {
    loserWonMatch = true;
  }

  if (winnerWonMatch || loserWonMatch) {
    winnerLevelData.status = 'completed';
    loserLevelData.status = 'completed';

    if (winnerWonMatch) {
      console.log(`[TournamentProgress] ✅ Winner won the match at level ${winnerTournamentProgress.currentLevel}`);
      
      if (winnerTournamentProgress.currentLevel >= totalLevels) {
        console.log(`[TournamentProgress] 🏆 Winner completed all levels! Tournament complete.`);
        winnerTournamentProgress.status = 'completed';
        tournamentCompleted = true;
        grandPrizeAwarded = true;
        removeWinnerTournamentProgress = true;
      } else {
        console.log(`[TournamentProgress] ⬆️ Winner advancing to level ${winnerTournamentProgress.currentLevel + 1}`);
        winnerTournamentProgress.currentLevel += 1;
        winnerNewLevel = winnerTournamentProgress.currentLevel;
      }
      
      // ✅ FIX: Loser reset logic - clear all progress
      console.log(`[TournamentProgress] ⬇️ Loser reset to level 1`);
      loserTournamentProgress.currentLevel = 1;
      loserTournamentProgress.levels = [];
      loserTournamentProgress.opponentsPlayed = [];
      loserResetToLevel = 1;
      
    } else if (loserWonMatch) {
      console.log(`[TournamentProgress] ✅ Loser won the match at level ${loserTournamentProgress.currentLevel}`);
      
      if (loserTournamentProgress.currentLevel >= totalLevels) {
        console.log(`[TournamentProgress] 🏆 Loser completed all levels! Tournament complete.`);
        loserTournamentProgress.status = 'completed';
        grandPrizeAwarded = true;
        tournamentCompleted = true;
        removeLoserTournamentProgress = true;
      } else {
        console.log(`[TournamentProgress] ⬆️ Loser advancing to level ${loserTournamentProgress.currentLevel + 1}`);
        loserTournamentProgress.currentLevel += 1;
      }
      
      // ✅ FIX: Winner reset logic - clear all progress
      console.log(`[TournamentProgress] ⬇️ Winner reset to level 1`);
      winnerTournamentProgress.currentLevel = 1;
      winnerTournamentProgress.levels = [];
      winnerTournamentProgress.opponentsPlayed = [];
      loserResetToLevel = 1; // The "loser" of this match is the winner
    }
  } else {
    console.log(`[TournamentProgress] 🎮 Match continues - current scores: ${winnerScore}-${loserScore}`);
    winnerLevelData.status = 'pending';
    loserLevelData.status = 'pending';
  }

  winnerTournamentProgress.lastUpdated = new Date();
  loserTournamentProgress.lastUpdated = new Date();

  // ✅ FIX: Check if tournament is Global Championship before removing progress
  const isGlobalChampionship = tournament.name === 'Global Championship';
  
  if (removeWinnerTournamentProgress && !isGlobalChampionship) {
    console.log(`[TournamentProgress] 🗑️ Removing winner's tournament progress (tournament completed)`);
    winnerUser.tournamentProgress.splice(winnerTournamentProgressIndex, 1);
    winnerUser.markModified('tournamentProgress');
  }
  
  if (removeLoserTournamentProgress && !isGlobalChampionship) {
    console.log(`[TournamentProgress] 🗑️ Removing loser's tournament progress (tournament completed)`);
    loserUser.tournamentProgress.splice(loserTournamentProgressIndex, 1);
    loserUser.markModified('tournamentProgress');
  }

  // ✅ FIX: Save users immediately after modifying tournament progress
  try {
    await Promise.all([
      winnerUser.save(),
      loserUser.save(),
    ]);
    console.log(`[TournamentProgress] ✅ Saved tournament progress for both players`);
  } catch (saveError) {
    console.error(`[TournamentProgress] ❌ Failed to save tournament progress:`, saveError);
    // ✅ Attempt retry with fresh copies
    try {
      if (models?.User) {
        const freshWinner = await models.User.findById(winnerUser._id);
        const freshLoser = await models.User.findById(loserUser._id);
        
        if (freshWinner && freshLoser) {
          // Re-apply changes to fresh copies
          let freshWinnerProgressIndex = freshWinner.tournamentProgress.findIndex(
            (tp) => String(tp.tournamentId) === tournamentIdStr,
          );
          let freshLoserProgressIndex = freshLoser.tournamentProgress.findIndex(
            (tp) => String(tp.tournamentId) === tournamentIdStr,
          );

          if (freshWinnerProgressIndex !== -1) {
            freshWinner.tournamentProgress[freshWinnerProgressIndex] = winnerTournamentProgress;
            freshWinner.markModified('tournamentProgress');
          }
          if (freshLoserProgressIndex !== -1) {
            freshLoser.tournamentProgress[freshLoserProgressIndex] = loserTournamentProgress;
            freshLoser.markModified('tournamentProgress');
          }

          await Promise.all([freshWinner.save(), freshLoser.save()]);
          console.log(`[TournamentProgress] ✅ Saved tournament progress on retry`);
        }
      }
    } catch (retryError) {
      console.error(`[TournamentProgress] ❌ Failed to save on retry:`, retryError);
    }
  }

  return {
    tournamentCompleted,
    grandPrizeAwarded,
    winnerNewLevel,
    loserResetToLevel,
    matchWinner: winnerWonMatch ? winnerIdStr : (loserWonMatch ? loserIdStr : null),
    matchInProgress: !winnerWonMatch && !loserWonMatch,
    currentScore: { [winnerIdStr]: winnerScore, [loserIdStr]: loserScore },
    requiredWins,
    tournamentProgressRemoved: {
      winner: removeWinnerTournamentProgress && !isGlobalChampionship,
      loser: removeLoserTournamentProgress && !isGlobalChampionship,
    },
  };
};

export const handleTournamentContinuation = async (
  gameState,
  winnerUser,
  loserUser,
  tournamentData,
  gameType,
  rules,
  db
) => {
  // ✅ FIX: Validate input parameters
  if (!gameState || !winnerUser || !loserUser || !tournamentData) {
    console.error('❌ Invalid parameters for tournament continuation');
    return;
  }

  // ✅ FIX: Check if both players are still online and available
  const winnerIdStr = String(winnerUser._id);
  const loserIdStr = String(loserUser._id);
  
  const winnerClient = clients.get(winnerIdStr);
  const loserClient = clients.get(loserIdStr);

  // ✅ FIX: Validate both players are connected (unless one is AI)
  const isLoserAI = loserUser.isAI;
  const isWinnerAI = winnerUser.isAI;

  if (!isWinnerAI && (!winnerClient || winnerClient.ws?.readyState !== WebSocket.OPEN)) {
    console.warn(`⚠️ Winner ${winnerIdStr} not connected for tournament continuation. Aborting.`);
    // ✅ Clean up loser's busy state if they're still connected
    if (loserClient) {
      loserClient.inGameWith = undefined;
      loserClient.gameId = undefined;
      loserClient.activeStake = undefined;
    }
    return;
  }

  if (!isLoserAI && (!loserClient || loserClient.ws?.readyState !== WebSocket.OPEN)) {
    console.warn(`⚠️ Loser ${loserIdStr} not connected for tournament continuation. Aborting.`);
    // ✅ Clean up winner's busy state if they're still connected
    if (winnerClient) {
      winnerClient.inGameWith = undefined;
      winnerClient.gameId = undefined;
      winnerClient.activeStake = undefined;
    }
    return;
  }

  const requestId = generateId();
  const expiryTimeout = setTimeout(() => {
    const request = pendingRequests.get(requestId);
    if (request) {
      console.warn(`⚠️ Tournament continuation request ${requestId} expired`);
      pendingRequests.delete(requestId);
      
      // ✅ Clean up both players if request expires
      const wClient = clients.get(winnerIdStr);
      if (wClient) {
        wClient.inGameWith = undefined;
        wClient.gameId = undefined;
        wClient.activeStake = undefined;
      }
      const lClient = clients.get(loserIdStr);
      if (lClient) {
        lClient.inGameWith = undefined;
        lClient.gameId = undefined;
        lClient.activeStake = undefined;
      }
    }
  }, 15000); // ✅ Increased timeout to 15 seconds for continuation

  const winnerPlayerInfo: PlayerInfo = userToPlayerInfo(
    winnerUser,
    gameState.stake,
  );
  const loserPlayerInfo: PlayerInfo = userToPlayerInfo(
    loserUser,
    gameState.stake,
  );

  const gameRequest: GameRequest = {
    user: winnerPlayerInfo,
    opponent: loserPlayerInfo,
    stake: gameState.stake,
    tournamentId: String(tournamentData._id),
    gameType: gameType as 'NORMAL' | 'TOURNAMENT',
    timestamp: Date.now(),
    timeout: expiryTimeout,
    isContinuation: true,
    skipBalanceCheck: true,
    rules: rules,
  };

  pendingRequests.set(requestId, gameRequest);

  console.log(`🔄 Auto-initializing next round for ${winnerIdStr} vs ${loserIdStr}. Request ID: ${requestId}`);

  if (isLoserAI || isWinnerAI) {
    let humanPlayerClient: any;
    let humanPlayerInfo: PlayerInfo;
    let aiPlayerInfo: PlayerInfo;

    if (isWinnerAI && !isLoserAI) {
      humanPlayerClient = clients.get(loserIdStr);
      humanPlayerInfo = loserPlayerInfo;
      aiPlayerInfo = winnerPlayerInfo;
    } else if (isLoserAI && !isWinnerAI) {
      humanPlayerClient = clients.get(winnerIdStr);
      humanPlayerInfo = winnerPlayerInfo;
      aiPlayerInfo = loserPlayerInfo;
    } else {
      // ✅ FIX: Both are AI - this shouldn't happen, but handle it gracefully
      console.error(`❌ Both players are AI in tournament continuation. Aborting.`);
      pendingRequests.delete(requestId);
      clearTimeout(expiryTimeout);
      return;
    }

    if (humanPlayerClient && humanPlayerClient.ws) {
      try {
        await handleAIGameRequest({
          ws: humanPlayerClient.ws,
          data: {
            user: humanPlayerInfo,
            opponent: aiPlayerInfo,
            stake: gameState.stake,
            tournamentId: String(tournamentData._id),
            gameType: gameType as 'NORMAL' | 'TOURNAMENT',
            skipBalanceCheck: true,
            rules: rules,
          },
        });
        console.log(`✅ AI game request sent for tournament continuation`);
      } catch (aiError) {
        console.error(`❌ Failed to handle AI game request:`, aiError);
        pendingRequests.delete(requestId);
        clearTimeout(expiryTimeout);
        // ✅ Clean up human player
        if (humanPlayerClient) {
          humanPlayerClient.inGameWith = undefined;
          humanPlayerClient.gameId = undefined;
          humanPlayerClient.activeStake = undefined;
        }
      }
    } else {
      console.error(`❌ Human player client not available for AI continuation`);
      pendingRequests.delete(requestId);
      clearTimeout(expiryTimeout);
    }
  } else {
    // Human vs Human: Auto-Accept Both Sides
    let acceptedCount = 0;
    const targetAcceptCount = 2;

    // ✅ FIX: Add error handling for auto-acceptance
    try {
      if (winnerClient && winnerClient.ws && winnerClient.ws.readyState === WebSocket.OPEN) {
        await handleGameRequestAccepted({
          ws: winnerClient.ws,
          data: { requestId: requestId },
        });
        acceptedCount++;
        console.log(`✅ Winner ${winnerIdStr} auto-accepted continuation`);
      } else {
        console.warn(`⚠️ Winner ${winnerIdStr} not connected for continuation.`);
      }
    } catch (winnerError) {
      console.error(`❌ Failed to auto-accept for winner ${winnerIdStr}:`, winnerError);
    }

    try {
      if (loserClient && loserClient.ws && loserClient.ws.readyState === WebSocket.OPEN) {
        await handleGameRequestAccepted({
          ws: loserClient.ws,
          data: { requestId: requestId },
        });
        acceptedCount++;
        console.log(`✅ Loser ${loserIdStr} auto-accepted continuation`);
      } else {
        console.warn(`⚠️ Loser ${loserIdStr} not connected for continuation.`);
      }
    } catch (loserError) {
      console.error(`❌ Failed to auto-accept for loser ${loserIdStr}:`, loserError);
    }

    // ✅ FIX: Clean up if both didn't accept
    if (acceptedCount < targetAcceptCount) {
      console.warn(`⚠️ Tournament continuation failed - only ${acceptedCount}/${targetAcceptCount} players accepted`);
      pendingRequests.delete(requestId);
      clearTimeout(expiryTimeout);
      
      // ✅ Clean up both players
      if (winnerClient) {
        winnerClient.inGameWith = undefined;
        winnerClient.gameId = undefined;
        winnerClient.activeStake = undefined;
      }
      if (loserClient) {
        loserClient.inGameWith = undefined;
        loserClient.gameId = undefined;
        loserClient.activeStake = undefined;
      }
    }
  }
};