// import { deleteBattleByRequestId } from '../../controllers/battle.controller';
import { WebSocketMessageType } from '../../types/messageTypes';
import { clients, pendingRequests } from '../state';
import { WsRequestProps } from '../types';

export const handleGameRequestDeclined = async (payload: WsRequestProps) => {
  const { requestId } = payload.data;

  const request = pendingRequests.get(requestId);
  if (!request) return;
  if (request.timeout) {
    clearTimeout(request.timeout);
  }

  const sender = clients.get(request.user._id);
  if (sender) {
    sender.ws.send(
      JSON.stringify({
        type: WebSocketMessageType.GAME_REQUEST_DECLINED,
        to: request.opponent._id,
        gameType: request.gameType,
        tournamentId: request?.tournamentId,
        from: request.user._id,
      }),
    );
  }

  pendingRequests.delete(requestId);
};
