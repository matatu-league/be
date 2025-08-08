export * from '../types';
export * from './cardUtils';
export * from './gameAnalysis';
export * from './cardEvaluation';
export * from './playStrategies';
export * from './decisionLogic';
export * from './aiPlayer';
export * from './drawingLogic';

import { GameState, AIDecision, MoveData } from '../types';
import { makeCompleteAIDecision } from './decisionLogic';
import { getNextPlayer } from './aiPlayer';

export const makeAIMove = async (gameState: GameState): Promise<AIDecision> => {
  const aiPlayerId = Object.keys(gameState.players).find((id) =>
    gameState.players[id].uid.match('ai_bot'),
  ) as string;

  const decision = await makeCompleteAIDecision(gameState, aiPlayerId);
  
  const moveData: MoveData = {
    gameId: gameState.gameId,
    from: aiPlayerId,
    to: getNextPlayer(gameState, aiPlayerId),
    ...decision,
  };

  return moveData;
};