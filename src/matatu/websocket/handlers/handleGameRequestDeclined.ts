// @ts-nocheck
// import { deleteBattleByRequestId } from '../../controllers/battle.controller';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients, pendingRequests, playerGameMap } from '../state';
import { WsRequestProps } from '../types';

export const handleGameRequestDeclined = async (payload: WsRequestProps) => {
  const { requestId } = payload.data;

  const request = pendingRequests.get(requestId);
  if (!request) return;
  
  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  // Convert IDs to strings ensuring consistency
  // Handle both 'user' (normal) and 'requester' (tournament) fields if necessary, 
  // though strictly following provided snippet structure for 'user'.
  const userObj = request.user || request.requester;
  const userId = String(userObj._id);
  const opponentId = String(request.opponent._id);

  // ✅ CHECK: If the sender is already in another game, don't interrupt them with a "Declined" popup.
  // Just clear the request silently.
  if (playerGameMap.has(userId)) {
      pendingRequests.delete(requestId);
      return;
  }

  const sender = clients.get(userId);
  if (sender) {
    sender.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_DECLINED,
        to: opponentId,
        gameType: request.gameType,
        tournamentId: request?.tournamentId,
        from: userId,
      }),
    );
  }

  pendingRequests.delete(requestId);
};