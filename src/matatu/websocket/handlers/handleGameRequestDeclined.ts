// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients, pendingRequests, playerGameMap } from '../state';
import { WsRequestProps } from '../types';

export const handleGameRequestDeclined = async (payload: WsRequestProps) => {
  // 1. Validate Payload
  if (!payload.data || !payload.data.requestId) return;
  const { requestId } = payload.data;

  // 2. Retrieve Request
  const request = pendingRequests.get(requestId);
  if (!request) return;
  
  // 3. Clear Timeout (Only if we are actually removing it, but we might keep it now)
  // We'll handle timeout clearing logic conditionally below if needed, 
  // but standard practice is to clear the timer if we are processing the event.
  // However, since we are NOT deleting the request in some cases, we might want the timeout to persist?
  // Assuming 'dont clear' means keep the object, but if the interaction is 'done', we usually clear timeout.
  // For now, we leave the timeout active if we aren't deleting, to ensure eventual cleanup.
  
  // 4. Resolve IDs
  const userObj = request.user || request.requester;
  
  if (!userObj || !request.opponent) {
      pendingRequests.delete(requestId);
      return;
  }

  const userId = String(userObj._id);      // The Original Requester
  const opponentId = String(request.opponent._id); // The User who declined

  // =========================================================================
  // ✅ SCENARIO 1: USER IS ALREADY IN A GAME (Cleanup)
  // "if pending game request this means we should clean... if player is already in game"
  // =========================================================================
  if (playerGameMap.has(userId)) {
      console.log(`[Decline] Request ${requestId} cleaned up because requester ${userId} is in-game.`);
      
      // Clear timeout only when deleting
      if (request.timeout) clearTimeout(request.timeout);
      
      pendingRequests.delete(requestId);
      return;
  }

  // =========================================================================
  // ✅ SCENARIO 2: USER IS NOT IN A GAME (Notification)
  // "if tournament... dont clear" / "if normal... dont clear"
  // =========================================================================
  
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

  // ❌ DELETION SKIPPED
  // As per instruction: Do NOT delete the pending request here for Normal or Tournament games
  // if the user is not in an active game. 
  // The request will likely expire via its original timeout or be explicitly cancelled later.
};
