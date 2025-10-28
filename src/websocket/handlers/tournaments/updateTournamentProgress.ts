import mongoose from "mongoose";
import { clients, pendingRequests } from '../../state';
import { handleAIGameRequest } from '../../aiPlayer';
import { GameRequest, GameStake, PlayerInfo } from "../../types";
import { generateId } from "../../wsUtil";
import { handleGameRequestAccepted } from "../handleGameRequestAccepted";
import { WebSocket } from "ws";

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

const userToPlayerInfo = (user: any, gameStake: GameStake): PlayerInfo => {
  return {
    uid: user.uid,
    username: user.username,
    avatar: user.avatar,
    balance: user.balance,
    stake: gameStake,
    isAI: false
  };
};

const getStageNameForLevel = (level: number, totalLevels: number): string => {
  const levelNameOptions = [
    'Stage 1',
    'Stage 2',
    'Round of 32',
    'Round 16',
    'Quarter Finals',
    'Semi Finals',
    'Finals',
  ];

  const index = level - 1;

  if (index >= 0 && index < levelNameOptions.length) {
    return levelNameOptions[index];
  }

  return `Stage ${level}`;
};

const getOrCreateLevelData = (
  tournamentProgress,
  level,
  opponent,
  tournament,
  currentPlayerUid,
) => {
  if (!opponent._id || !opponent.uid || !currentPlayerUid) {
    throw new Error('Missing required opponent or player data');
  }

  let levelData = tournamentProgress.levels.find((l) => l.level === level);

  if (!levelData) {
    const stageName = getStageNameForLevel(level, tournament.levels);
    const scoresObject = {};
    scoresObject[currentPlayerUid] = 0;
    scoresObject[opponent.uid] = 0;

    levelData = {
      level: level,
      stageName: stageName,
      opponent: {
        userId: opponent._id,
        username: opponent.username,
        avatar: opponent.avatar,
      },
      scores: scoresObject,
      status: 'pending',
    };

    tournamentProgress.levels.push(levelData);

    const opponentIdStr = opponent._id.toString();
    if (
      !tournamentProgress.opponentsPlayed.some(
        (id) => id.toString() === opponentIdStr,
      )
    ) {
      tournamentProgress.opponentsPlayed.push(opponent._id);
    }
  } else {
    if (!levelData.scores || typeof levelData.scores !== 'object') {
      levelData.scores = {};
    }

    if (levelData.scores instanceof Map) {
      const plainScores = {};
      levelData.scores.forEach((value, key) => {
        plainScores[key] = value;
      });
      levelData.scores = plainScores;
    }

    if (typeof levelData.scores[currentPlayerUid] === 'undefined') {
      levelData.scores[currentPlayerUid] = 0;
    }
    if (typeof levelData.scores[opponent.uid] === 'undefined') {
      levelData.scores[opponent.uid] = 0;
    }

    if (
      !levelData.opponent ||
      levelData.opponent.userId.toString() !== opponent._id.toString()
    ) {
      levelData.opponent = {
        userId: opponent._id,
        username: opponent.username,
        avatar: opponent.avatar,
      };

      const opponentIdStr = opponent._id.toString();
      if (
        !tournamentProgress.opponentsPlayed.some(
          (id) => id.toString() === opponentIdStr,
        )
      ) {
        tournamentProgress.opponentsPlayed.push(opponent._id);
      }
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
) => {
  if (!winnerUser.uid || !loserUser.uid || !winnerUser._id || !loserUser._id) {
    throw new Error('Missing required user data');
  }

  let winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
    (tp) => tp.tournamentId.toString() === gameState.tournamentId.toString(),
  );
  let loserTournamentProgressIndex = loserUser.tournamentProgress.findIndex(
    (tp) => tp.tournamentId.toString() === gameState.tournamentId.toString(),
  );

  // Track if we need to remove tournament progress after completion
  let removeWinnerTournamentProgress = false;
  let removeLoserTournamentProgress = false;

  if (winnerTournamentProgressIndex === -1) {
    winnerUser.tournamentProgress.push(
      createTournamentProgress(gameState.tournamentId),
    );
    winnerTournamentProgressIndex = winnerUser.tournamentProgress.length - 1;
  }

  if (loserTournamentProgressIndex === -1) {
    loserUser.tournamentProgress.push(
      createTournamentProgress(gameState.tournamentId),
    );
    loserTournamentProgressIndex = loserUser.tournamentProgress.length - 1;
  }

  const winnerTournamentProgress =
    winnerUser.tournamentProgress[winnerTournamentProgressIndex];
  const loserTournamentProgress =
    loserUser.tournamentProgress[loserTournamentProgressIndex];

  const winnerLevelData = getOrCreateLevelData(
    winnerTournamentProgress,
    winnerTournamentProgress.currentLevel,
    loserUser,
    tournament,
    winnerUser.uid,
  );

  const loserLevelData = getOrCreateLevelData(
    loserTournamentProgress,
    loserTournamentProgress.currentLevel,
    winnerUser,
    tournament,
    loserUser.uid,
  );

  if (!winnerLevelData.scores || typeof winnerLevelData.scores !== 'object') {
    winnerLevelData.scores = {};
  }
  if (!loserLevelData.scores || typeof loserLevelData.scores !== 'object') {
    loserLevelData.scores = {};
  }

  if (winnerLevelData.scores instanceof Map) {
    const plainScores = {};
    winnerLevelData.scores.forEach((value, key) => (plainScores[key] = value));
    winnerLevelData.scores = plainScores;
  }
  if (loserLevelData.scores instanceof Map) {
    const plainScores = {};
    loserLevelData.scores.forEach((value, key) => (plainScores[key] = value));
    loserLevelData.scores = plainScores;
  }

  if (typeof winnerLevelData.scores[winnerUser.uid] === 'undefined') {
    winnerLevelData.scores[winnerUser.uid] = 0;
  }
  if (typeof winnerLevelData.scores[loserUser.uid] === 'undefined') {
    winnerLevelData.scores[loserUser.uid] = 0;
  }
  if (typeof loserLevelData.scores[winnerUser.uid] === 'undefined') {
    loserLevelData.scores[winnerUser.uid] = 0;
  }
  if (typeof loserLevelData.scores[loserUser.uid] === 'undefined') {
    loserLevelData.scores[loserUser.uid] = 0;
  }

  // Increment winner's score in both level data objects
  winnerLevelData.scores[winnerUser.uid] =
    Number(winnerLevelData.scores[winnerUser.uid]) + 1;
  loserLevelData.scores[winnerUser.uid] =
    Number(loserLevelData.scores[winnerUser.uid]) + 1;

  winnerUser.markModified(
    `tournamentProgress.${winnerTournamentProgressIndex}.levels`,
  );
  winnerUser.markModified(
    `tournamentProgress.${winnerTournamentProgressIndex}.opponentsPlayed`,
  );
  loserUser.markModified(
    `tournamentProgress.${loserTournamentProgressIndex}.levels`,
  );
  loserUser.markModified(
    `tournamentProgress.${loserTournamentProgressIndex}.opponentsPlayed`,
  );
  winnerUser.markModified('tournamentProgress');
  loserUser.markModified('tournamentProgress');

  // Calculate required wins based on match format (best of N)
  const requiredWins = getRequiredWins(tournament.matchFormat);
  const winnerScore = Number(winnerLevelData.scores[winnerUser.uid]) || 0;
  const loserScore = Number(winnerLevelData.scores[loserUser.uid]) || 0;

  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;
  let winnerWonMatch = false;
  let loserWonMatch = false;

  // Check if either player has reached required wins to win the match
  // For best of 3 (matchFormat=3): requiredWins=2, so first to 2 wins the match
  // For best of 5 (matchFormat=5): requiredWins=3, so first to 3 wins the match
  // For best of 7 (matchFormat=7): requiredWins=4, so first to 4 wins the match
  if (winnerScore >= requiredWins) {
    winnerWonMatch = true;
  } else if (loserScore >= requiredWins) {
    loserWonMatch = true;
  }

  // Only process level progression if someone won the match
  // This ensures the match continues until required wins are reached
  if (winnerWonMatch || loserWonMatch) {
    winnerLevelData.status = 'completed';
    loserLevelData.status = 'completed';

    if (winnerWonMatch) {
      // Winner advances or completes tournament
      if (winnerTournamentProgress.currentLevel >= tournament.levels) {
        winnerTournamentProgress.status = 'completed';
        tournamentCompleted = true;
        grandPrizeAwarded = true;
        removeWinnerTournamentProgress = true; // Mark for removal
        if (tournament.grandPrize.type === 'coins') {
          winnerUser.balance += tournament.grandPrize.value;
        } else if (tournament.grandPrize.type === 'points') {
          winnerUser.points += tournament.grandPrize.value;
        }
      } else {
        winnerTournamentProgress.currentLevel += 1;
        winnerNewLevel = winnerTournamentProgress.currentLevel;
      }

      // Loser gets reset to level 1
      loserTournamentProgress.currentLevel = 1;
      loserTournamentProgress.levels = [];
      loserTournamentProgress.opponentsPlayed = [];
      loserResetToLevel = 1;
    } else if (loserWonMatch) {
      // Loser of this game actually won the match (opponent won more games)
      if (loserTournamentProgress.currentLevel >= tournament.levels) {
        loserTournamentProgress.status = 'completed';
        removeLoserTournamentProgress = true; // Mark for removal
        if (tournament.grandPrize.type === 'coins') {
          loserUser.balance += tournament.grandPrize.value;
        } else if (tournament.grandPrize.type === 'points') {
          loserUser.points += tournament.grandPrize.value;
        }
        grandPrizeAwarded = true;
        tournamentCompleted = true;
      } else {
        loserTournamentProgress.currentLevel += 1;
      }

      // Winner of this game lost the match, reset to level 1
      winnerTournamentProgress.currentLevel = 1;
      winnerTournamentProgress.levels = [];
      winnerTournamentProgress.opponentsPlayed = [];
      loserResetToLevel = 1;
    }

    winnerUser.markModified(
      `tournamentProgress.${winnerTournamentProgressIndex}.status`,
    );
    winnerUser.markModified(
      `tournamentProgress.${winnerTournamentProgressIndex}.currentLevel`,
    );
    winnerUser.markModified(
      `tournamentProgress.${winnerTournamentProgressIndex}.levels`,
    );
    loserUser.markModified(
      `tournamentProgress.${loserTournamentProgressIndex}.status`,
    );
    loserUser.markModified(
      `tournamentProgress.${loserTournamentProgressIndex}.currentLevel`,
    );
    loserUser.markModified(
      `tournamentProgress.${loserTournamentProgressIndex}.levels`,
    );
    winnerUser.markModified('tournamentProgress');
    loserUser.markModified('tournamentProgress');
  } else {
    // Match is still in progress - keep status as 'pending'
    winnerLevelData.status = 'pending';
    loserLevelData.status = 'pending';
  }

  winnerTournamentProgress.lastUpdated = new Date();
  loserTournamentProgress.lastUpdated = new Date();

  // Remove completed tournament progress from users
  // Exception: Never remove "Global Championship" tournament
  const isGlobalChampionship = tournament.name === "Global Championship";
  
  if (removeWinnerTournamentProgress && !isGlobalChampionship) {
    winnerUser.tournamentProgress.splice(winnerTournamentProgressIndex, 1);
    winnerUser.markModified('tournamentProgress');
    console.log(`✅ Removed completed tournament from winner: ${winnerUser.username}`);
  } else if (removeWinnerTournamentProgress && isGlobalChampionship) {
    console.log(`🏆 Global Championship completed by ${winnerUser.username} - keeping in progress`);
  }
  
  if (removeLoserTournamentProgress && !isGlobalChampionship) {
    loserUser.tournamentProgress.splice(loserTournamentProgressIndex, 1);
    loserUser.markModified('tournamentProgress');
    console.log(`✅ Removed completed tournament from loser: ${loserUser.username}`);
  } else if (removeLoserTournamentProgress && isGlobalChampionship) {
    console.log(`🏆 Global Championship completed by ${loserUser.username} - keeping in progress`);
  }

  return {
    tournamentCompleted,
    grandPrizeAwarded,
    winnerNewLevel,
    loserResetToLevel,
    matchWinner: winnerWonMatch
      ? winnerUser.uid
      : loserWonMatch
      ? loserUser.uid
      : null,
    matchInProgress: !winnerWonMatch && !loserWonMatch,
    currentScore: {
      [winnerUser.uid]: winnerScore,
      [loserUser.uid]: loserScore
    },
    requiredWins,
    tournamentProgressRemoved: {
      winner: removeWinnerTournamentProgress && !isGlobalChampionship,
      loser: removeLoserTournamentProgress && !isGlobalChampionship
    }
  };
};

export const handleTournamentContinuation = async (
  gameState,
  winnerUser,
  loserUser,
  tournamentData,
  gameType,
) => {
  // Check if there's a pending request that should be processed instead
  if (gameState.pendingRequestId) {
    const pendingRequest = pendingRequests.get(gameState.pendingRequestId);
    
    if (pendingRequest) {
      console.log(
        `Processing pending tournament request ${gameState.pendingRequestId} instead of continuing current match`,
      );
      
      // Clear the timeout if it exists
      if (pendingRequest.timeout) {
        clearTimeout(pendingRequest.timeout);
      }

      // Check if the opponent is AI
      const isOpponentAI = pendingRequest.opponent.uid.match(/ai_bot/);
      const isUserAI = pendingRequest.user.uid.match(/ai_bot/);
      
      // Determine the human player
      let humanPlayerUid: string;
      let humanPlayerClient: any;
      
      if (isUserAI && !isOpponentAI) {
        humanPlayerUid = pendingRequest.opponent.uid;
        humanPlayerClient = clients.get(pendingRequest.opponent.uid);
      } else if (isOpponentAI && !isUserAI) {
        humanPlayerUid = pendingRequest.user.uid;
        humanPlayerClient = clients.get(pendingRequest.user.uid);
      } else {
        // Both human or both AI - handle as human vs human
        humanPlayerUid = pendingRequest.user.uid;
        humanPlayerClient = clients.get(pendingRequest.user.uid);
      }
      
      if (humanPlayerClient && humanPlayerClient.ws) {
        console.log('======pendingRequest', pendingRequest);
        
        if (isOpponentAI || isUserAI) {
          // Handle AI game
          await handleAIGameRequest({
            ws: humanPlayerClient.ws,
            data: pendingRequest,
          });
        } else {
          // Handle human vs human game
          await handleGameRequestAccepted({
            ws: humanPlayerClient.ws,
            data: { requestId: gameState.pendingRequestId }
          });
          
          // Also need to notify the other human player
          const opponentClient = clients.get(pendingRequest.opponent.uid);
          if (opponentClient && opponentClient.ws && opponentClient.ws.readyState === WebSocket.OPEN) {
            await handleGameRequestAccepted({
              ws: opponentClient.ws,
              data: { requestId: gameState.pendingRequestId }
            });
          }
        }

        // Clean up the pending request
        pendingRequests.delete(gameState.pendingRequestId);
        console.log(
          `Pending tournament request ${gameState.pendingRequestId} processed and removed`,
        );
      } else {
        console.log(
          `Human player ${humanPlayerUid} not connected, keeping pending request`,
        );
      }
      
      // Don't continue with the normal continuation flow
      return;
    } else {
      console.log(
        `Pending request ID ${gameState.pendingRequestId} not found in pendingRequests map`,
      );
      // Continue with normal flow if pending request not found
    }
  }
  
  // Normal continuation flow (no pending request)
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
    tournamentId: tournamentData._id.toString(),
    gameType: gameType as 'NORMAL' | 'TOURNAMENT',
    timestamp: Date.now(),
    timeout: expiryTimeout,
  };

  pendingRequests.set(requestId, gameRequest);

  const isLoserAI = loserUser.uid.match(/ai_bot/);
  const isWinnerAI = winnerUser.uid.match(/ai_bot/);

  if (isLoserAI || isWinnerAI) {
    let humanPlayerUid: string;
    let humanPlayerClient: any;
    let humanPlayerInfo: PlayerInfo;
    let aiPlayerInfo: PlayerInfo;

    if (isWinnerAI && !isLoserAI) {
      humanPlayerUid = loserUser.uid;
      humanPlayerClient = clients.get(loserUser.uid);
      humanPlayerInfo = loserPlayerInfo;
      aiPlayerInfo = winnerPlayerInfo;
    } else if (isLoserAI && !isWinnerAI) {
      humanPlayerUid = winnerUser.uid;
      humanPlayerClient = clients.get(winnerUser.uid);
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
          tournamentId: tournamentData._id.toString(),
          gameType: gameType as 'NORMAL' | 'TOURNAMENT',
        },
      });
    }
  } else {
    const winnerClient = clients.get(winnerUser.uid);
    const loserClient = clients.get(loserUser.uid);

    if (winnerClient && winnerClient.ws && winnerClient.ws.readyState === WebSocket.OPEN) {
      await handleGameRequestAccepted({
        ws: winnerClient.ws,
        data: { requestId: requestId }
      });
    }

    if (loserClient && loserClient.ws && loserClient.ws.readyState === WebSocket.OPEN) {
      await handleGameRequestAccepted({
        ws: loserClient.ws,
        data: { requestId: requestId }
      });
    }
  }
};