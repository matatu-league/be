// import { deleteBattleByRequestId } from '../../controllers/battle.controller';
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients, pendingRequests } from '../state';
import { WsRequestProps } from '../types';

export const handleGameRequestDeclined = async (payload: WsRequestProps) => {
  const { requestId } = payload.data;

  const request = pendingRequests.get(requestId);
  if (!request) return;
  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  // Convert IDs to strings ensuring consistency
  const userId = String(request.user._id);
  const opponentId = String(request.opponent._id);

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
