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
  // Convert IDs to strings explicitly for reliable usage
  const winnerIdStr = String(winnerUser._id);
  const loserIdStr = String(loserUser._id);
  const tournamentIdStr = String(gameState.tournamentId || tournament._id);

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

  const winnerLevelData = getOrCreateLevelData(winnerTournamentProgress, winnerTournamentProgress.currentLevel, loserUser, tournament, winnerUser._id);
  const loserLevelData = getOrCreateLevelData(loserTournamentProgress, loserTournamentProgress.currentLevel, winnerUser, tournament, loserUser._id);

  // Increment scores using string keys
  // Note: getOrCreateLevelData ensures .scores is a plain object now
  winnerLevelData.scores[winnerIdStr] = Number(winnerLevelData.scores[winnerIdStr]) + 1;
  loserLevelData.scores[winnerIdStr] = Number(loserLevelData.scores[winnerIdStr]) + 1; // Update winner's score in loser's data

  winnerUser.markModified('tournamentProgress');
  loserUser.markModified('tournamentProgress');

  // Match Format Logic (Best of X)
  const requiredWins = getRequiredWins(tournament.matchFormat);
  const winnerScore = Number(winnerLevelData.scores[winnerIdStr]) || 0;
  const loserScore = Number(winnerLevelData.scores[loserIdStr]) || 0;

  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;
  let winnerWonMatch = false;
  let loserWonMatch = false;
  let removeWinnerTournamentProgress = false;
  let removeLoserTournamentProgress = false;

  // Determine Match Winner
  if (winnerScore >= requiredWins) winnerWonMatch = true;
  else if (loserScore >= requiredWins) loserWonMatch = true;

  if (winnerWonMatch || loserWonMatch) {
    winnerLevelData.status = 'completed';
    loserLevelData.status = 'completed';

    // ✅ Fix: Handle both Array of Levels or Number of Levels
    const totalLevels = Array.isArray(tournament.levels) 
      ? tournament.levels.length 
      : (tournament.levels || 1);

    if (winnerWonMatch) {
      if (winnerTournamentProgress.currentLevel >= totalLevels) {
        winnerTournamentProgress.status = 'completed';
        tournamentCompleted = true;
        grandPrizeAwarded = true;
        removeWinnerTournamentProgress = true;
      } else {
        winnerTournamentProgress.currentLevel += 1;
        winnerNewLevel = winnerTournamentProgress.currentLevel;
      }
      // Loser reset logic
      loserTournamentProgress.currentLevel = 1;
      loserTournamentProgress.levels = [];
      loserTournamentProgress.opponentsPlayed = []; // ✅ Added: Clear opponents played for loser
      loserResetToLevel = 1;
    } else if (loserWonMatch) {
        if (loserTournamentProgress.currentLevel >= totalLevels) {
            loserTournamentProgress.status = 'completed';
            grandPrizeAwarded = true;
            tournamentCompleted = true;
            removeLoserTournamentProgress = true;
        } else {
            loserTournamentProgress.currentLevel += 1;
        }
        winnerTournamentProgress.currentLevel = 1;
        winnerTournamentProgress.levels = [];
        winnerTournamentProgress.opponentsPlayed = [];
        loserResetToLevel = 1;
    }
  } else {
    winnerLevelData.status = 'pending';
    loserLevelData.status = 'pending';
  }

  winnerTournamentProgress.lastUpdated = new Date();
  loserTournamentProgress.lastUpdated = new Date();

  const isGlobalChampionship = tournament.name === 'Global Championship';
  if (removeWinnerTournamentProgress && !isGlobalChampionship) {
    winnerUser.tournamentProgress.splice(winnerTournamentProgressIndex, 1);
    winnerUser.markModified('tournamentProgress');
  }
  if (removeLoserTournamentProgress && !isGlobalChampionship) {
    loserUser.tournamentProgress.splice(loserTournamentProgressIndex, 1);
    loserUser.markModified('tournamentProgress');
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
  db?, // optional db param if needed in future
) => {
  const requestId = generateId();
  const expiryTimeout = setTimeout(() => {
    pendingRequests.delete(requestId);
  }, 10000);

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
  };

  pendingRequests.set(requestId, gameRequest);

  const winnerIdStr = String(winnerUser._id);
  const loserIdStr = String(loserUser._id);

  console.log(`🔄 Auto-initializing next round for ${winnerIdStr} vs ${loserIdStr}. Request ID: ${requestId}`);

  // Updated: Check boolean flag
  const isLoserAI = loserUser.isAI;
  const isWinnerAI = winnerUser.isAI;

  if (isLoserAI || isWinnerAI) {
    let humanPlayerClient: any;
    let humanPlayerInfo: PlayerInfo;
    let aiPlayerInfo: PlayerInfo;

    // Use string IDs for client lookup
    if (isWinnerAI && !isLoserAI) {
      humanPlayerClient = clients.get(loserIdStr);
      humanPlayerInfo = loserPlayerInfo;
      aiPlayerInfo = winnerPlayerInfo;
    } else if (isLoserAI && !isWinnerAI) {
      humanPlayerClient = clients.get(winnerIdStr);
      humanPlayerInfo = winnerPlayerInfo;
      aiPlayerInfo = loserPlayerInfo;
    } else {
      return;
    }

    if (humanPlayerClient && humanPlayerClient.ws) {
      await handleAIGameRequest({
        ws: humanPlayerClient.ws,
        data: {
          user: humanPlayerInfo,
          opponent: aiPlayerInfo,
          stake: gameState.stake,
          tournamentId: String(tournamentData._id),
          gameType: gameType as 'NORMAL' | 'TOURNAMENT',
        },
      });
    }
  } else {
    // Human vs Human: Auto-Accept Both Sides
    const winnerClient = clients.get(winnerIdStr);
    const loserClient = clients.get(loserIdStr);

    // Simulate acceptance from Winner
    if (
      winnerClient &&
      winnerClient.ws &&
      winnerClient.ws.readyState === WebSocket.OPEN
    ) {
      await handleGameRequestAccepted({
        ws: winnerClient.ws,
        data: { requestId: requestId },
      });
    } else {
        console.warn(`⚠️ Winner ${winnerIdStr} not connected for continuation. Request ${requestId} pending.`);
    }

    // Simulate acceptance from Loser
    if (
      loserClient &&
      loserClient.ws &&
      loserClient.ws.readyState === WebSocket.OPEN
    ) {
      await handleGameRequestAccepted({
        ws: loserClient.ws,
        data: { requestId: requestId },
      });
    } else {
        console.warn(`⚠️ Loser ${loserIdStr} not connected for continuation. Request ${requestId} pending.`);
    }
  }
};