import User from '../../models/User';
import Tournament from '../../models/Tournament';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, gameStates, missedGameResults, pendingRequests, playerGameMap } from '../state';
import { handleNearbyPlayers } from './handleNearbyPlayers';
import { generateId, validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
import { attemptAutoCreateForBothPlayers } from '../../utils/autoCreateTournamentGame';
import mongoose from 'mongoose';
import { handleGameRequestAccepted } from './handleGameRequestAccepted';
import { handleAIGameRequest } from '../aiPlayer';
import pino from 'pino'

const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
  BATTLE: 'BATTLE'
};

const SPECIAL_STAKE_AMOUNTS = [25, 50, 100];

export interface PlayerInfo {
  uid: string;
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  lives: number;
  isAI: boolean;
  hasUsedLife?: boolean;
}

export interface GameRequest {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  timestamp: number;
  tournamentId?: string;
  gameType: 'NORMAL'|'TOURNAMENT'|'BATTLE';
  timeout?: NodeJS.Timeout | null;
}

interface HandleGameRequestAcceptedProps {
  ws: any;
  data: {
    requestId: string;
  };
}

interface EndGameProps {
  gameId: string;
  winner: string;
  loser?: {
    uid: string;
    stake: GameStake;
  };
  reason: string;
  additionalData?: Record<string, any>;
}

const getRequiredWins = (matchFormat: number): number => {
  return Math.floor(matchFormat / 2) + 1;
};

const getStageNameForLevel = (level: number, totalLevels: number): string => {
  const levelNameOptions = [
    'Stage 1', 'Stage 2', 'Round of 32', 'Round 16', 'Quarter Finals', 'Semi Finals', 'Finals'
  ];
  
  const index = level - 1;
  
  if (index >= 0 && index < levelNameOptions.length) {
    return levelNameOptions[index];
  }
  
  return `Stage ${level}`;
};

const createTournamentProgress = (tournamentId: string, level: number = 1) => {
  return {
    tournamentId: new mongoose.Types.ObjectId(tournamentId),
    currentLevel: level,
    levels: [],
    opponentsPlayed: [],
    status: "active",
    lastUpdated: new Date()
  };
};

const userToPlayerInfo = (user: any, gameStake: GameStake): PlayerInfo => {
  return {
    uid: user.uid,
    username: user.username,
    avatar: user.avatar,
    balance: user.balance,
    stake: gameStake,
    lives: user.lives,
    isAI: false,
    hasUsedLife: false
  };
};

const getOrCreateLevelData = (tournamentProgress, level, opponent, tournament, currentPlayerUid) => {
  if (!opponent._id || !opponent.uid || !currentPlayerUid) {
    throw new Error('Missing required opponent or player data');
  }

  let levelData = tournamentProgress.levels.find(l => l.level === level);
  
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
        avatar: opponent.avatar
      },
      scores: scoresObject,
      status: "pending"
    };
    
    tournamentProgress.levels.push(levelData);

    const opponentIdStr = opponent._id.toString();
    if (!tournamentProgress.opponentsPlayed.some(id => id.toString() === opponentIdStr)) {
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

    if (!levelData.opponent || levelData.opponent.userId.toString() !== opponent._id.toString()) {
      levelData.opponent = {
        userId: opponent._id,
        username: opponent.username,
        avatar: opponent.avatar
      };

      const opponentIdStr = opponent._id.toString();
      if (!tournamentProgress.opponentsPlayed.some(id => id.toString() === opponentIdStr)) {
        tournamentProgress.opponentsPlayed.push(opponent._id);
      }
    }
  }
  
  return levelData;
};

const updateUserBalances = async (gameState, winner, loser, reason, isNoShowScenario, isSpecialStake) => {
  const userPromises = [
    User.findOne({ uid: winner }).select('_id uid username avatar balance points lives gamesPlayed gamesWon winRate lastPlayed tournamentProgress')
  ];
  if (loser) {
    userPromises.push(
      User.findOne({ uid: loser.uid }).select('_id uid username avatar balance points lives gamesPlayed gamesWon winRate lastPlayed tournamentProgress')
    );
  }

  const [winnerUser, loserUser] = await Promise.all(userPromises);

  if (!winnerUser) {
    throw new Error(`Winner user not found: ${winner}`);
  }
  if (loser && !loserUser) {
    throw new Error(`Loser user not found: ${loser.uid}`);
  }

  return { winnerUser, loserUser };
};

const updateTournamentProgress = async (gameState, winnerUser, loserUser, tournament) => {
  if (!winnerUser.uid || !loserUser.uid || !winnerUser._id || !loserUser._id) {
    throw new Error('Missing required user data');
  }

  let winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
    tp => tp.tournamentId.toString() === gameState.tournamentId.toString()
  );
  let loserTournamentProgressIndex = loserUser.tournamentProgress.findIndex(
    tp => tp.tournamentId.toString() === gameState.tournamentId.toString()
  );

  if (winnerTournamentProgressIndex === -1) {
    winnerUser.tournamentProgress.push(createTournamentProgress(gameState.tournamentId));
    winnerTournamentProgressIndex = winnerUser.tournamentProgress.length - 1;
  }

  if (loserTournamentProgressIndex === -1) {
    loserUser.tournamentProgress.push(createTournamentProgress(gameState.tournamentId));
    loserTournamentProgressIndex = loserUser.tournamentProgress.length - 1;
  }

  const winnerTournamentProgress = winnerUser.tournamentProgress[winnerTournamentProgressIndex];
  const loserTournamentProgress = loserUser.tournamentProgress[loserTournamentProgressIndex];

  const winnerLevelData = getOrCreateLevelData(
    winnerTournamentProgress, 
    winnerTournamentProgress.currentLevel, 
    loserUser, 
    tournament,
    winnerUser.uid
  );

  const loserLevelData = getOrCreateLevelData(
    loserTournamentProgress, 
    loserTournamentProgress.currentLevel, 
    winnerUser, 
    tournament,
    loserUser.uid
  );

  if (!winnerLevelData.scores || typeof winnerLevelData.scores !== 'object') {
    winnerLevelData.scores = {};
  }
  if (!loserLevelData.scores || typeof loserLevelData.scores !== 'object') {
    loserLevelData.scores = {};
  }

  if (winnerLevelData.scores instanceof Map) {
    const plainScores = {};
    winnerLevelData.scores.forEach((value, key) => plainScores[key] = value);
    winnerLevelData.scores = plainScores;
  }
  if (loserLevelData.scores instanceof Map) {
    const plainScores = {};
    loserLevelData.scores.forEach((value, key) => plainScores[key] = value);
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
  winnerLevelData.scores[winnerUser.uid] = Number(winnerLevelData.scores[winnerUser.uid]) + 1;
  loserLevelData.scores[winnerUser.uid] = Number(loserLevelData.scores[winnerUser.uid]) + 1;

  winnerUser.markModified(`tournamentProgress.${winnerTournamentProgressIndex}.levels`);
  winnerUser.markModified(`tournamentProgress.${winnerTournamentProgressIndex}.opponentsPlayed`);
  loserUser.markModified(`tournamentProgress.${loserTournamentProgressIndex}.levels`);
  loserUser.markModified(`tournamentProgress.${loserTournamentProgressIndex}.opponentsPlayed`);
  winnerUser.markModified('tournamentProgress');
  loserUser.markModified('tournamentProgress');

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
  if (winnerScore >= requiredWins) {
    winnerWonMatch = true;
  } else if (loserScore >= requiredWins) {
    loserWonMatch = true;
  }

  // Only process level progression if someone won the match
  if (winnerWonMatch || loserWonMatch) {
    winnerLevelData.status = "completed";
    loserLevelData.status = "completed";

    if (winnerWonMatch) {
      // Winner advances or completes tournament
      if (winnerTournamentProgress.currentLevel >= tournament.levels) {
        winnerTournamentProgress.status = "completed";
        tournamentCompleted = true;
        grandPrizeAwarded = true;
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
        loserTournamentProgress.status = "completed";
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

    winnerUser.markModified(`tournamentProgress.${winnerTournamentProgressIndex}.status`);
    winnerUser.markModified(`tournamentProgress.${winnerTournamentProgressIndex}.currentLevel`);
    winnerUser.markModified(`tournamentProgress.${winnerTournamentProgressIndex}.levels`);
    loserUser.markModified(`tournamentProgress.${loserTournamentProgressIndex}.status`);
    loserUser.markModified(`tournamentProgress.${loserTournamentProgressIndex}.currentLevel`);
    loserUser.markModified(`tournamentProgress.${loserTournamentProgressIndex}.levels`);
    winnerUser.markModified('tournamentProgress');
    loserUser.markModified('tournamentProgress');
  }

  winnerTournamentProgress.lastUpdated = new Date();
  loserTournamentProgress.lastUpdated = new Date();

  return { 
    tournamentCompleted, 
    grandPrizeAwarded, 
    winnerNewLevel, 
    loserResetToLevel,
    matchWinner: winnerWonMatch ? winnerUser.uid : (loserWonMatch ? loserUser.uid : null)
  };
};

const handleTournamentContinuation = async (gameState, winnerUser, loserUser, tournamentData, gameType) => {
  const requestId = generateId();
  const expiryTimeout = setTimeout(() => {
    pendingRequests.delete(requestId);
  }, 10000);

  const winnerPlayerInfo: PlayerInfo = userToPlayerInfo(winnerUser, gameState.stake);
  const loserPlayerInfo: PlayerInfo = userToPlayerInfo(loserUser, gameState.stake);

  const gameRequest: GameRequest = {
    user: winnerPlayerInfo,
    opponent: loserPlayerInfo,
    stake: gameState.stake,
    tournamentId: tournamentData._id.toString(),
    gameType: gameType as 'NORMAL'|'TOURNAMENT'|'BATTLE',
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
          gameType: gameType as 'NORMAL'|'TOURNAMENT'|'BATTLE'
        }
      });
    }
    
  } else {
    const winnerClient = clients.get(winnerUser.uid);
    const loserClient = clients.get(loserUser.uid);
    
    // if (winnerClient && winnerClient.ws && winnerClient.ws.readyState === WebSocket.OPEN) {
    //   await handleGameRequestAccepted({
    //     ws: winnerClient.ws,
    //     data: { requestId: requestId }
    //   });
    // }
    
    // if (loserClient && loserClient.ws && loserClient.ws.readyState === WebSocket.OPEN) {
    //   await handleGameRequestAccepted({
    //     ws: loserClient.ws,
    //     data: { requestId: requestId }
    //   });
    // }
  }
};

export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);

  if (!gameState) return;

  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  playerGameMap.delete(winner);
  if (loser?.uid) {
    playerGameMap.delete(loser.uid);
  }

  if (gameState.moveTimeout) {
    clearTimeout(gameState.moveTimeout);
    gameState.moveTimeout = null;
  }

  if (gameState.waitTimeout) {
    clearTimeout(gameState.waitTimeout);
    gameState.waitTimeout = null;
  }

  const { charge = 0, amount = 0, points = 0 } = gameState.stake || {};
  const { gameType } = gameState;

  const isSpecialStake = SPECIAL_STAKE_AMOUNTS.includes(amount);

  handleNearbyPlayers(winner);
  if (loser?.uid) {
    handleNearbyPlayers(loser.uid);
  }

  let loserStake = null;
  const isNoShowScenario = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const winnerUsedLife = gameState.players[winner]?.hasUsedLife || false;
  const loserUsedLife = loser?.uid ? gameState.players[loser.uid]?.hasUsedLife || false : false;

  let tournamentData = null;
  let tournamentCompleted = false;
  let grandPrizeAwarded = false;
  let winnerNewLevel = null;
  let loserResetToLevel = null;
  let isMatchComplete = false;
  let currentScores = null;
  let currentRound = 0;
  let requiredWins = 0;
  let matchWinner = null;

  try {
    const { winnerUser, loserUser } = await updateUserBalances(gameState, winner, loser, reason, isNoShowScenario, isSpecialStake);

    if (gameType === GAME_TYPES.TOURNAMENT && gameState.tournamentId) {
      const tournament = await Tournament.findById(gameState.tournamentId);
      if (tournament && winnerUser && loserUser) {
        tournamentData = tournament;
        requiredWins = getRequiredWins(tournament.matchFormat);
        
        // Get tournament progress to check current scores BEFORE update
        const winnerTournamentProgressIndex = winnerUser.tournamentProgress.findIndex(
          tp => tp.tournamentId.toString() === gameState.tournamentId.toString()
        );
        
        let currentWinnerScore = 0;
        let currentLoserScore = 0;
        
        if (winnerTournamentProgressIndex !== -1) {
          const winnerTournamentProgress = winnerUser.tournamentProgress[winnerTournamentProgressIndex];
          const winnerLevelData = winnerTournamentProgress.levels.find(
            l => l.level === winnerTournamentProgress.currentLevel
          );
          
          if (winnerLevelData && winnerLevelData.scores) {
            // Get scores before update
            currentWinnerScore = Number(winnerLevelData.scores[winnerUser.uid]) || 0;
            currentLoserScore = Number(winnerLevelData.scores[loserUser.uid]) || 0;
            
            currentRound = currentWinnerScore + currentLoserScore + 1; // Current round being played
          }
        }
        
        // Calculate what the scores WILL BE after this game
        const newWinnerScore = currentWinnerScore + 1;
        const newLoserScore = currentLoserScore;
        
        // Check if THIS game will complete the match (either player reaches required wins)
        const willMatchBeComplete = newWinnerScore >= requiredWins || newLoserScore >= requiredWins;
        
        // Now update the tournament progress
        const tournamentResult = await updateTournamentProgress(gameState, winnerUser, loserUser, tournament);
        tournamentCompleted = tournamentResult.tournamentCompleted;
        grandPrizeAwarded = tournamentResult.grandPrizeAwarded;
        winnerNewLevel = tournamentResult.winnerNewLevel;
        loserResetToLevel = tournamentResult.loserResetToLevel;
        matchWinner = tournamentResult.matchWinner;
        
        // Set the match complete flag
        isMatchComplete = willMatchBeComplete;
        
        // Set current scores to the NEW scores (after update)
        currentScores = {
          [winnerUser.uid]: newWinnerScore,
          [loserUser.uid]: newLoserScore
        };
      }
    }

    if (winnerUser) {
      if (!isNoShowScenario) {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          winnerUser.points += points;
        } else {
          if (isSpecialStake) {
            winnerUser.points += points;
            winnerUser.balance += amount;
          } else {
            winnerUser.balance += amount - charge;
            winnerUser.points += points;
          }
        }

        winnerUser.gamesPlayed += 1;
        winnerUser.gamesWon += 1;
        winnerUser.winRate = Math.round((winnerUser.gamesWon / winnerUser.gamesPlayed) * 100);
      }
      winnerUser.lastPlayed = new Date();
      await winnerUser.save();
    }

    if (loserUser) {
      if (isNoShowScenario) {
        if (loserUsedLife) {
          loserUser.lives = Math.max(0, loserUser.lives - 1);
        }
      } else {
        if (gameType === GAME_TYPES.TOURNAMENT) {
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          }
        } else {
          if (loserUsedLife) {
            loserUser.lives = Math.max(0, loserUser.lives - 1);
          } else {
            loserUser.balance -= amount + charge;
          }
        }
      }

      if (!isNoShowScenario) {
        loserUser.points += points;
        loserUser.gamesPlayed += 1;
        loserUser.winRate = Math.round((loserUser.gamesWon / loserUser.gamesPlayed) * 100);
      }

      if (!isNoShowScenario && gameType !== GAME_TYPES.TOURNAMENT) {
        loserStake = await validateNewStake({
          balance: loserUser.balance,
          gameStake: gameState.stake.amount,
          userStake: loser?.stake.amount,
          hasUsedLife: loserUsedLife,
        });
      }
      
      loserUser.lastPlayed = new Date();
      await loserUser.save();
    }

    // Only trigger continuation if match is NOT complete and tournament is not complete
    if (!isMatchComplete && !tournamentCompleted && gameType === GAME_TYPES.TOURNAMENT && tournamentData && loser?.uid && winnerUser && loserUser) {
      await handleTournamentContinuation(gameState, winnerUser, loserUser, tournamentData, gameType);
    }

  } catch (err) {
    console.error('Failed to update balances:', err);
  }

  // Build roundCompleteState for tournament games that aren't the last game
  const isTournamentRoundComplete = gameType === GAME_TYPES.TOURNAMENT && !isMatchComplete;
  
  let roundCompleteState = null;
  
  if (isTournamentRoundComplete) {
    const nextRoundNumber = currentRound + 1;
    const prevRoundWinner = winner;
    
    roundCompleteState = {
      winner,
      loser: loser?.uid,
      reason,
      stake: gameState.stake,
      isNoShowScenario,
      isSpecialStake,
      winnerUsedLife,
      loserUsedLife,
      gameType,
      tournamentData: tournamentData ? {
        id: tournamentData._id,
        name: tournamentData.name,
        levels: tournamentData.levels,
        grandPrize: tournamentData.grandPrize,
        matchFormat: tournamentData.matchFormat,
        requiredWins
      } : null,
      currentScores,
      currentRound,
      nextRound: nextRoundNumber,
      prevRoundWinner,
      isMatchComplete: false,
      ...additionalData,
    };
  }
  
  // Always build gameOverState
  const gameOverState = {
    winner,
    loser: loser?.uid,
    reason,
    stake: gameState.stake,
    loserStake,
    isNoShowScenario,
    isSpecialStake,
    winnerUsedLife,
    loserUsedLife,
    gameType,
    tournamentData: tournamentData ? {
      id: tournamentData._id,
      name: tournamentData.name,
      levels: tournamentData.levels,
      grandPrize: tournamentData.grandPrize
    } : null,
    tournamentCompleted,
    grandPrizeAwarded,
    winnerNewLevel,
    loserResetToLevel,
    ...(gameType === GAME_TYPES.TOURNAMENT && currentScores ? {
      currentScores,
      currentRound,
      isMatchComplete,
      matchWinner
    } : {}),
    ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { moveTimeout, waitTimeout, ...safeGameState } = gameState;
  gameStates.delete(gameId);

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);
  
    const messageType = isTournamentRoundComplete 
      ? WebSocketMessageType.ROUND_COMPLETE 
      : WebSocketMessageType.GAME_OVER;
    
    const statusType = isTournamentRoundComplete ? 'ROUND_COMPLETE' : 'GAME_OVER';
    
    const payload = {
      type: messageType,
      data: {
        gameState: {
          ...safeGameState,
          status: statusType,
          gameOverState,
          ...(roundCompleteState ? { roundCompleteState } : {}),
        },
      },
    };
  
    if (client && client.ws && client.ws.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch (err) {
        console.error(`Failed to send ${statusType} to ${playerId}:`, err);
      }
    } else {
      missedGameResults.set(playerId, {
        ...safeGameState,
        status: statusType,
        gameOverState,
        ...(roundCompleteState ? { roundCompleteState } : {}),
      });
    }
  });
};