// @ts-nocheck
import { WebSocketMessageType } from '@common/types/messageTypes';
import { clients, gameStates, playerGameMap } from './state';

export function forfeitGame(gameId: string, forfeitedUid: string) {
  const game = gameStates.get(gameId);
  if (!game) return;

  const opponentId = Object.keys(game.players).find(
    (id) => id !== forfeitedUid,
  );
  const opponent = clients.get(opponentId!);

  // Notify both players
  [forfeitedUid, opponentId].forEach((_id) => {
    const client = clients.get(_id!);
    if (client?.ws.readyState === client.ws.OPEN) {
      client.ws.send(
        JSON.stringify({
          type: WebSocketMessageType.GAME_FORFEITED,
          data: {
            forfeitedBy: forfeitedUid,
            winner: opponentId,
          },
        }),
      );
    }
  });

  // Clean up
  gameStates.delete(gameId);
  playerGameMap.delete(forfeitedUid);
  playerGameMap.delete(opponentId!);
}
