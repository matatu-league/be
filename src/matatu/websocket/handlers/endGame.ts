// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import {
  clients,
  gameStates,
  missedGameResults,
  playerGameMap,
  pendingRequests,
} from '../state';
import {
  updateTournamentProgress,
  handleTournamentContinuation,
} from './tournaments/updateTournamentProgress';
import { clearAllTimeoutsForGame, validateNewStake } from '../wsUtil';
import { GameStake } from '../types';
import { WebSocket } from 'ws';
import { broadcastOnlineUsers } from './broadcastOnlineUsers';
import { handleNearbyPlayers, DataScope } from './handleNearbyPlayers';
import { updateGameSession } from '@common/models/GameSession';

const GAME_TYPES = {
  NORMAL: 'NORMAL',
  TOURNAMENT: 'TOURNAMENT',
} as const;

const SPECIAL_GAME_AMOUNT = 50;
const AI_POINTS_REWARD = 0;

const PRIZE_CONFIG = {
  tiers: [
    {
      amount: 500,
      multiplier: 2,
      formats: [{ gamesCount: 3, charge: 75, points: 9 }],
    },
    {
      amount: 1000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
      ],
    },
    {
      amount: 2000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 75, points: 9 },
        { gamesCount: 5, charge: 125, points: 15 },
        { gamesCount: 7, charge: 175, points: 21 },
        { gamesCount: 9, charge: 225, points: 27 },
      ],
    },
    {
      amount: 5000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 150, points: 9 },
        { gamesCount: 5, charge: 250, points: 15 },
        { gamesCount: 7, charge: 350, points: 21 },
        { gamesCount: 9, charge: 400, points: 27 },
        { gamesCount: 11, charge: 500, points: 33 },
        { gamesCount: 13, charge: 600, points: 39 },
      ],
    },
    {
      amount: 10000,
      multiplier: 2,
      formats: [
        { gamesCount: 3, charge: 300, points: 9 },
        { gamesCount: 5, charge: 500, points: 15 },
        { gamesCount: 7, charge: 700, points: 21 },
        { gamesCount: 9, charge: 800, points: 27 },
        { gamesCount: 11, charge: 1000, points: 33 },
        { gamesCount: 13, charge: 1200, points: 39 },
      ],
    },
  ],
};

export interface PlayerInfo {
  _id: string;
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  isAI: boolean;
}

export interface GameRequest {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  tournamentId?: string;
  gameType: 'NORMAL' | 'TOURNAMENT';
  timestamp: number;
  timeout: NodeJS.Timeout;
  broadcastId?: string;
  isContinuation?: boolean;
  skipBalanceCheck?: boolean;
  rules?: any;
}

interface EndGameProps {
  gameId: string;
  winner: string;
  loser?: {
    _id: string;
    stake: GameStake;
  };
  reason: string;
  additionalData?: Record<string, any>;
  models?: any;
}

enum TournamentPhase {
  ROUND_COMPLETE = 'ROUND_COMPLETE',
  LEVEL_COMPLETE = 'LEVEL_COMPLETE',
  TOURNAMENT_COMPLETE = 'TOURNAMENT_COMPLETE',
  TIMEOUT = 'TIMEOUT',
}

const isZeroStake = (amount: number): boolean => amount === 0;
const isFreeGame = (amount: number): boolean => amount === SPECIAL_GAME_AMOUNT;

// ⚡️ FIX: Reverted to the correct signature so it doesn't break external imports that rely on it
export const isScriptedGame = (stakeAmount: number, points: number, charge: number): boolean => {
  return stakeAmount === 50 && points === 5 && charge === 0;
};

const getTournamentPoints = (prizeAmount: number, matchFormat: number): number => {
  const tier = PRIZE_CONFIG.tiers.find((t) => t.amount === prizeAmount);
  if (!tier) return 0;
  const format = tier.formats.find((f) => f.gamesCount === matchFormat);
  return format ? format.points : 0;
};

const clearTournamentProgressInPlace = (user: any, tournamentId: string) => {
  if (!user || !user.tournamentProgress) return;

  const tIdStr = String(tournamentId);
  const initialLength = user.tournamentProgress.length;

  user.tournamentProgress = user.tournamentProgress.filter(
    (tp: any) => String(tp.tournamentId) !== tIdStr,
  );

  if (user.tournamentProgress.length !== initialLength) {
    user.markModified('tournamentProgress');
  }
};

const sendUserUpdate = async (userId: string, db: any, scope: DataScope) => {
  try {
    const userData = await handleNearbyPlayers(userId, null, db, scope);
    const client = clients.get(String(userId));

    if (client?.ws?.readyState === WebSocket.OPEN) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.IDENTIFY,
          data: { user: userData },
        }),
      );
    }
  } catch (err) {
    console.error(`❌ Failed to send user update to ${userId}:`, err);
  }
};

const processTournamentProgress = async (
  gameState: any,
  winnerUser: any,
  loserUser: any,
  tournament: any,
  isTimeout: boolean,
  models: any,
) => {
  const tournamentIdStr = String(tournament._id);
  const totalLevels = Array.isArray(tournament.levels)
    ? tournament.levels.length
    : tournament.levels || 1;

  const tournamentResult = await updateTournamentProgress(
    gameState,
    winnerUser,
    loserUser,
    tournament,
    models,
  );

  // A battle is a tournament with exactly 1 level.
  // Winning any match inside it = winning the whole tournament.
  const isOneLevelTournament = totalLevels === 1;

  if (isOneLevelTournament && tournamentResult.matchWinner && !tournamentResult.tournamentCompleted) {
    tournamentResult.tournamentCompleted = true;
  }

  if (isTimeout) {
    // On timeout the tournament always ends immediately regardless of level count.
    clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
    clearTournamentProgressInPlace(loserUser, tournamentIdStr);

    // For a 1-level tournament (battle), timeout ALWAYS awards the grand prize to the winner.
    // For multi-level tournaments, only award if the player had already reached tournament completion.
    const grandPrizeAwarded = isOneLevelTournament ? true : tournamentResult.tournamentCompleted;

    return {
      phase: TournamentPhase.TIMEOUT,
      tournamentCompleted: true,
      grandPrizeAwarded,
      currentScores: null,
      currentRound: 0,
      matchWinner: String(winnerUser._id),
      requiredWins: 0,
    };
  }

  let phase = TournamentPhase.ROUND_COMPLETE;

  if (tournamentResult.tournamentCompleted) {
    phase = TournamentPhase.TOURNAMENT_COMPLETE;
  } else if (tournamentResult.matchWinner) {
    phase = TournamentPhase.LEVEL_COMPLETE;
  }

  if (phase === TournamentPhase.TOURNAMENT_COMPLETE) {
    clearTournamentProgressInPlace(winnerUser, tournamentIdStr);
    clearTournamentProgressInPlace(loserUser, tournamentIdStr);
  }

  const currentScores = tournamentResult.currentScore || {};
  const wId = String(winnerUser._id);
  const lId = String(loserUser._id);
  const winnerScore = Number(currentScores[wId]) || 0;
  const loserScore = Number(currentScores[lId]) || 0;
  const currentRound = winnerScore + loserScore;

  return {
    phase,
    tournamentCompleted: tournamentResult.tournamentCompleted,
    grandPrizeAwarded: phase === TournamentPhase.TOURNAMENT_COMPLETE,
    winnerNewLevel: tournamentResult.winnerNewLevel,
    loserResetToLevel: tournamentResult.loserResetToLevel,
    matchWinner: tournamentResult.matchWinner,
    currentScores,
    currentRound,
    requiredWins: tournamentResult.requiredWins,
  };
};

const calculatePlayerRewards = (
  user: any,
  isWinner: boolean,
  gameType: string,
  tournamentPhase: TournamentPhase | null,
  tournamentData: any,
  stake: GameStake,
  isNoShow: boolean,
  isTimeout: boolean,
  isGrandPrizeAwarded: boolean = false,
  gameOwnerId?: string
) => {
  const { charge = 0, amount = 0, points = 0 } = stake || {};
  const freeGame = isFreeGame(amount);
  const zeroStake = isZeroStake(amount);

  let balanceChange = 0;
  let pointsChange = 0;
  let gamesPlayedInc = 0;
  let gamesWonInc = 0;
  let grandPrizeAwardedOut = false;

  // AI never receives balance rewards, it exits early here.
  if (user.isAI) {
    return { balanceChange, pointsChange: AI_POINTS_REWARD, gamesPlayedInc, gamesWonInc, grandPrizeAwarded: grandPrizeAwardedOut };
  }

  // ✅ Only flag as scripted if it's a NORMAL game to protect Tournaments
  const isScripted = gameType === GAME_TYPES.NORMAL && isScriptedGame(amount, points, charge);

  if (isNoShow) {
    // No-show: only penalise the loser in non-tournament games
    if (!isWinner && gameType !== GAME_TYPES.TOURNAMENT) {
      balanceChange = -(amount + charge);
    }

    if (isScripted && !user.isAI) {
      balanceChange = 100;
    }

    return { balanceChange, pointsChange, gamesPlayedInc, gamesWonInc, grandPrizeAwarded: grandPrizeAwardedOut };
  }

  gamesPlayedInc = 1;
  if (isWinner) gamesWonInc = 1;

  if (gameType === GAME_TYPES.TOURNAMENT) {
    const resolvePoints = (): number => {
      const prizeAmount = Number(tournamentData?.grandPrize?.value || 0);
      const matchFormat = Number(tournamentData?.matchFormat || 1);
      const dbPoints = Number(tournamentData?.grandPrize?.points || 0);
      const configPoints = getTournamentPoints(prizeAmount, matchFormat);
      return dbPoints > 0 ? dbPoints : configPoints > 0 ? configPoints : points;
    };

    // ✅ Checking if the user is the owner of the game request 
    const isOwner = gameOwnerId && String(user._id) === String(gameOwnerId);

    switch (tournamentPhase) {
      case TournamentPhase.TIMEOUT:
      case TournamentPhase.LEVEL_COMPLETE:
      case TournamentPhase.TOURNAMENT_COMPLETE: {
        pointsChange = resolvePoints();

        if (isWinner) {
          if (isOwner) {
            // ✅ For game owner: Only award the GRAND PRIZE upon complete tournament finish
            if (isGrandPrizeAwarded && tournamentData?.grandPrize?.value) {
              balanceChange = Number(tournamentData.grandPrize.value) - charge;
              grandPrizeAwardedOut = true;
            }
          } else {
            // ✅ For Freelancer (Opponent): Award standard multiplier (x2) & points on ANY level completion
            const baseAmount = amount > 0 ? amount : (tournamentData?.stake?.amount || 0);
            const winAmount = baseAmount > 0 ? baseAmount * 2 : Number(tournamentData?.grandPrize?.value || 0);
            
            balanceChange = winAmount > 0 ? winAmount - charge : 0;
            grandPrizeAwardedOut = true; // Signals they got their final expected payout
          }
        }
        break;
      }
      case TournamentPhase.ROUND_COMPLETE:
      default: {
        pointsChange = 0;
        break;
      }
    }
  } else {
    // NORMAL game reward logic
    if (isScripted && !user.isAI) {
      balanceChange = 100;
      pointsChange = isWinner ? points : 0;
    } else if (isWinner) {
      if (zeroStake) {
        pointsChange = points;
      } else if (freeGame) {
        pointsChange = 6;
        balanceChange = -(amount + charge);
      } else {
        balanceChange = amount - charge;
        pointsChange = points;
      }
    } else {
      if (zeroStake) {
        pointsChange = points;
      } else {
        balanceChange = -(amount + charge);
        pointsChange = freeGame ? 3 : points;
      }
    }
  }

  return { balanceChange, pointsChange, gamesPlayedInc, gamesWonInc, grandPrizeAwarded: grandPrizeAwardedOut };
};

export const endGame = async ({
  gameId,
  winner,
  loser,
  reason,
  additionalData = {},
  models,
}: EndGameProps): Promise<void> => {
  const gameState = gameStates.get(gameId);
  if (!gameState) return;

  let db = models || additionalData.models;

  if (!db) {
    const winnerClient = clients.get(winner);
    if (winnerClient?.ws?.db) {
      db = winnerClient.ws.db;
    } else if (loser?._id) {
      const loserClient = clients.get(loser._id);
      if (loserClient?.ws?.db) {
        db = loserClient.ws.db;
      }
    }
  }

  if (!db) {
    console.error(`❌ Critical: DB Models not found for endGame. Cannot save results.`);
    gameStates.delete(gameId);
    playerGameMap.delete(winner);
    if (loser?._id) playerGameMap.delete(loser._id);

    Object.keys(gameState.players || {}).forEach((playerId) => {
      const client = clients.get(playerId);
      if (client?.ws?.readyState === WebSocket.OPEN) {
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.GAME_OVER,
            data: { gameState: { status: 'GAME_OVER', gameOverState: { reason: 'SERVER_ERROR' } } },
          }),
        );
      }
    });
    return;
  }

  const { User, Tournament, GameSession } = db;
  const pendingRequestId = gameState.pendingRequestId;
  const { gameType, stake: rawStake } = gameState;

  // Track the Game Request Owner's ID from Game State 
  const gameOwnerId = gameState.userId;

  const winnerIdStr = String(winner);
  const loserIdStr = loser?._id ? String(loser._id) : null;

  gameState.actions = [];
  gameState.chosenSuit = '';
  gameState.activePenaltyCount = 0;

  clearAllTimeoutsForGame(gameId);

  const updateScope = gameType === GAME_TYPES.TOURNAMENT
    ? DataScope.TOURNAMENT
    : DataScope.BALANCE;

  let tournamentData = null;
  let tournamentPhase: TournamentPhase | null = null;
  let tournamentInfo: any = {};

  const isValidStake = (s: any): boolean => s?.amount != null && s.amount >= 0;

  const resolvedStake: GameStake = isValidStake(rawStake)
    ? rawStake
    : isValidStake(loser?.stake)
      ? loser.stake
      : { amount: 0, charge: 0, points: 0 };

  const isGenuinelyZeroStake = isValidStake(rawStake) && rawStake.amount === 0;

  const isNoShow = reason === 'OPPONENT_NO_SHOW' || reason === 'PLAYER_NO_SHOW';
  const isTimeout = reason === 'TIMEOUT' || reason === 'OPPONENT_DISCONNECTED';

  // ⚡️ Determine globally if this match was a Scripted Match (NORMAL ONLY)
  const isScriptedMatch = gameType === GAME_TYPES.NORMAL && isScriptedGame(
    resolvedStake?.amount ?? 0,
    resolvedStake?.points ?? 0,
    resolvedStake?.charge ?? 0
  );

  // ✅ Hoisted variables for balance tracking and the new frontend display stake override
  let winnerBalanceChange = 0;
  let loserBalanceChange = 0;
  let displayStake = { ...resolvedStake };

  try {
    const userPromises = [User.findOne({ _id: winner })];
    if (loserIdStr) {
      userPromises.push(User.findOne({ _id: loser._id }));
    }
    const [winnerUser, loserUser] = await Promise.all(userPromises);

    if (!winnerUser) {
      gameStates.delete(gameId);
      playerGameMap.delete(winnerIdStr);
      if (loserIdStr) playerGameMap.delete(loserIdStr);
      return;
    }

    // ✅ Overwrite the stake object for the frontend so it mathematically evaluates to +100 for the human
    if (isScriptedMatch) {
      const humanLost = loserUser && !loserUser.isAI;
      displayStake = {
        ...resolvedStake,
        amount: humanLost ? -100 : 100, // +100 for winner, -(-100 + 0) = +100 for loser
        charge: 0,
        name: 'LOSER_PAY',
        points: 5
      };
    }

    if (
      gameType === GAME_TYPES.TOURNAMENT &&
      gameState.tournamentId &&
      winnerUser &&
      loserUser
    ) {
      const tournament = await Tournament.findById(gameState.tournamentId);
      if (tournament) {
        tournamentData = tournament;
        const progressResult = await processTournamentProgress(
          gameState,
          winnerUser,
          loserUser,
          tournament,
          isTimeout,
          db,
        );
        tournamentPhase = progressResult.phase;
        tournamentInfo = {
          tournamentCompleted: progressResult.tournamentCompleted,
          grandPrizeAwarded: progressResult.grandPrizeAwarded,
          winnerNewLevel: progressResult.winnerNewLevel,
          loserResetToLevel: progressResult.loserResetToLevel,
          matchWinner: progressResult.matchWinner,
          currentScores: progressResult.currentScores,
          currentRound: progressResult.currentRound,
          requiredWins: progressResult.requiredWins,
        };
      } else {
        gameState.tournamentId = undefined;
      }
    }

    const isRoundComplete = tournamentPhase === TournamentPhase.ROUND_COMPLETE;
    const shouldSendIdentify = !isGenuinelyZeroStake && !isRoundComplete;

    const isTournamentRoundContinue =
      gameType === GAME_TYPES.TOURNAMENT &&
      tournamentPhase === TournamentPhase.ROUND_COMPLETE;

    if (isTournamentRoundContinue) {
      const transitionId = `TRANSITION_${gameId}`;

      playerGameMap.set(winnerIdStr, transitionId);
      if (loserIdStr) playerGameMap.set(loserIdStr, transitionId);

      const wClient = clients.get(winnerIdStr);
      if (wClient) wClient.gameId = transitionId;

      if (loserIdStr) {
        const lClient = clients.get(loserIdStr);
        if (lClient) lClient.gameId = transitionId;
      }

      for (const [reqId, request] of pendingRequests.entries()) {
        const rUId = String(request.user._id);
        const rOId = request.opponent ? String(request.opponent._id) : null;

        if (
          rUId === winnerIdStr ||
          rOId === winnerIdStr ||
          (loserIdStr && (rUId === loserIdStr || rOId === loserIdStr))
        ) {
          if (request.timeout) clearTimeout(request.timeout);
          pendingRequests.delete(reqId);
        }
      }
    } else {
      playerGameMap.delete(winnerIdStr);
      if (loserIdStr) playerGameMap.delete(loserIdStr);

      const wClient = clients.get(winnerIdStr);
      if (wClient) {
        wClient.inGameWith = undefined;
        wClient.gameId = undefined;
        wClient.activeStake = undefined;
      }

      if (loserIdStr) {
        const lClient = clients.get(loserIdStr);
        if (lClient) {
          lClient.inGameWith = undefined;
          lClient.gameId = undefined;
          lClient.activeStake = undefined;
        }
      }
      broadcastOnlineUsers();
    }

    if (winnerUser) {
      const winnerRewards = calculatePlayerRewards(
        winnerUser,
        true,
        gameType,
        tournamentPhase,
        tournamentData,
        resolvedStake,
        isNoShow,
        isTimeout,
        tournamentInfo.grandPrizeAwarded,
        gameOwnerId // Pass game request owner reference 
      );

      // Re-assign correctly computed grandPrizeAwarded back to info for frontend transparency
      if (winnerRewards.grandPrizeAwarded && !tournamentInfo.grandPrizeAwarded) {
         tournamentInfo.grandPrizeAwarded = true;
      }

      if (winnerUser.balance + winnerRewards.balanceChange < 0) {
        winnerRewards.balanceChange = -winnerUser.balance;
      }

      winnerBalanceChange = winnerRewards.balanceChange;

      winnerUser.balance += winnerRewards.balanceChange;
      winnerUser.points += winnerRewards.pointsChange;
      winnerUser.gamesPlayed += winnerRewards.gamesPlayedInc;
      winnerUser.gamesWon += winnerRewards.gamesWonInc;
      if (winnerRewards.gamesPlayedInc > 0 && winnerUser.gamesPlayed > 0) {
        winnerUser.winRate = Math.round((winnerUser.gamesWon / winnerUser.gamesPlayed) * 100);
      }

      // ✅ Re-evaluate the winner's stake (Forces scripted match winners to 200 stake directly)
      if (!isNoShow && gameType !== GAME_TYPES.TOURNAMENT && resolvedStake.amount >= 0 && !winnerUser.isAI) {
        try {
          if (isScriptedMatch) {
            // Force jump to 200 stake directly in memory without relying on wsUtil.ts
            const wClient = clients.get(winnerIdStr);
            if (wClient) {
              wClient.stake = { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' };
              broadcastOnlineUsers(); // Instantly update the lobby
            }
          } else {
            await validateNewStake({
              balance: winnerUser.balance,
              gameStake: resolvedStake.amount,
              userStake: resolvedStake.amount,
              userId: winnerIdStr,
            });
          }
        } catch (error) {
          // Non-fatal
        }
      }

      winnerUser.lastPlayed = new Date();

      try {
        await winnerUser.save();
        if (shouldSendIdentify) {
          await sendUserUpdate(winnerIdStr, db, updateScope);
        }
      } catch (saveError) {
        console.error(`❌ Failed to save winner user: ${winner}`, saveError);
      }
    }

    if (loserUser) {
      const loserRewards = calculatePlayerRewards(
        loserUser,
        false,
        gameType,
        tournamentPhase,
        tournamentData,
        resolvedStake,
        isNoShow,
        isTimeout,
        tournamentInfo.grandPrizeAwarded,
        gameOwnerId // Pass game request owner reference 
      );

      if (loserUser.balance + loserRewards.balanceChange < 0) {
        loserRewards.balanceChange = -loserUser.balance;
      }

      loserBalanceChange = loserRewards.balanceChange;

      loserUser.balance += loserRewards.balanceChange;
      loserUser.points += loserRewards.pointsChange;
      loserUser.gamesPlayed += loserRewards.gamesPlayedInc;
      if (loserRewards.gamesPlayedInc > 0 && loserUser.gamesPlayed > 0) {
        loserUser.winRate = Math.round((loserUser.gamesWon / loserUser.gamesPlayed) * 100);
      }

      // ✅ Re-evaluate the loser's stake (Forces scripted match losers to 200 stake directly)
      if (!isNoShow && gameType !== GAME_TYPES.TOURNAMENT && resolvedStake.amount >= 0 && !loserUser.isAI) {
        try {
          if (isScriptedMatch) {
            // Force jump to 200 stake directly in memory without relying on wsUtil.ts
            const lClient = clients.get(loserIdStr);
            if (lClient) {
              lClient.stake = { amount: 200, charge: 25, points: 2, name: 'ALL_PAY' };
              broadcastOnlineUsers(); // Instantly update the lobby
            }
          } else {
            await validateNewStake({
              balance: loserUser.balance,
              gameStake: resolvedStake.amount,
              userStake: loser?.stake?.amount ?? resolvedStake.amount,
              userId: loser._id,
            });
          }
        } catch (error) {
          // Non-fatal
        }
      }

      loserUser.lastPlayed = new Date();

      try {
        await loserUser.save();
        if (shouldSendIdentify) {
          await sendUserUpdate(loser._id, db, updateScope);
        }
      } catch (saveError) {
        console.error(`❌ Failed to save loser user: ${loser._id}`, saveError);
      }
    }

    if (isTournamentRoundContinue && tournamentData && loser?._id && winnerUser && loserUser) {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);

      setTimeout(async () => {
        try {
          await handleTournamentContinuation(
            gameState,
            winnerUser,
            loserUser,
            tournamentData,
            gameType,
            gameState.rules,
            db,
          );
        } catch (continuationError) {
          console.error(`❌ Tournament continuation failed:`, continuationError);
          const wClient = clients.get(winnerIdStr);
          if (wClient) {
            wClient.inGameWith = undefined;
            wClient.gameId = undefined;
            wClient.activeStake = undefined;
          }
          if (loserIdStr) {
            const lClient = clients.get(loserIdStr);
            if (lClient) {
              lClient.inGameWith = undefined;
              lClient.gameId = undefined;
              lClient.activeStake = undefined;
            }
          }
          playerGameMap.delete(winnerIdStr);
          if (loserIdStr) playerGameMap.delete(loserIdStr);
          broadcastOnlineUsers();
        }
      }, 1000);
    } else {
      if (pendingRequestId) pendingRequests.delete(pendingRequestId);
    }
  } catch (err) {
    console.error('❌ Failed to process endGame:', err);
    if (pendingRequestId) pendingRequests.delete(pendingRequestId);

    const wClient = clients.get(winnerIdStr);
    if (wClient) {
      wClient.inGameWith = undefined;
      wClient.gameId = undefined;
      wClient.activeStake = undefined;
    }
    if (loserIdStr) {
      const lClient = clients.get(loserIdStr);
      if (lClient) {
        lClient.inGameWith = undefined;
        lClient.gameId = undefined;
        lClient.activeStake = undefined;
      }
    }
    playerGameMap.delete(winnerIdStr);
    if (loserIdStr) playerGameMap.delete(loserIdStr);

    broadcastOnlineUsers();
  }

  // ⚡️ FINAL RESPONSE PAYLOAD
  const gameOverState = {
    winner,
    loser: loser?._id,
    reason,
    stake: displayStake, // ✅ Pass tricked stake to the frontend 
    isNoShowScenario: isNoShow,
    gameType,
    tournamentData: tournamentData
      ? {
          id: String(tournamentData._id),
          name: tournamentData.name,
          levels: tournamentData.levels,
          grandPrize: tournamentData.grandPrize,
        }
      : null,
    rewards: {
      [winnerIdStr]: winnerBalanceChange,
      ...(loserIdStr ? { [loserIdStr]: loserBalanceChange } : {}),
    },
    isScriptedMatch,
    scriptedGameReward: isScriptedMatch ? 100 : undefined,
    ...tournamentInfo,
    tournamentEndedByTimeout: tournamentPhase === TournamentPhase.TIMEOUT,
    isMatchComplete:
      tournamentPhase === TournamentPhase.LEVEL_COMPLETE ||
      tournamentPhase === TournamentPhase.TOURNAMENT_COMPLETE ||
      tournamentPhase === TournamentPhase.TIMEOUT,
            ...additionalData,
  };

  const allPlayers = Object.keys(gameState.players);
  const { waitTimeout, pendingRequestId: _, ...safeGameState } = gameState;
  gameStates.delete(gameId);

  const finalGameStateObj = {
    ...safeGameState,
    stake: displayStake, // ✅ Pass tricked stake to the frontend 
    status: 'GAME_OVER',
    gameOverState,
  };

  updateGameSession(finalGameStateObj as any, GameSession).catch((err) =>
    console.error(`[EndGame Debug] ❌ Failed to update GameSession on end:`, err),
  );

  allPlayers.forEach((playerId) => {
    const client = clients.get(playerId);
    const payload = {
      type: WebSocketMessageType.GAME_OVER,
      data: { gameState: finalGameStateObj },
    };

    if (client?.ws?.readyState === WebSocket.OPEN) {
      try {
        client.ws.send(JSON.stringify(payload));
      } catch (sendError) {
        missedGameResults.set(playerId, finalGameStateObj);
      }
    } else {
      missedGameResults.set(playerId, finalGameStateObj);
    }
  });
};

return { endGame, isScriptedGame };