// @ts-nocheck
import { WebSocketMessageType } from '../../../../common/types/messageTypes';
import { CardType, GameState, WsMoveDataProps } from '../../types';
import { clients, gameStates, PLAY_TIMEOUT_DURATION } from '../../state';
import { startTimeout } from '../../wsUtil';
import { getNextAction } from '../../../rules/rules';

// Import separated modules
import { drawCards } from './reshuffle';
import { validateMove } from './validation';
import { checkGameEndConditions } from './gameEndValidations';
import { manageAIMove } from '../../aiPlayer';
import { encryptJSON } from '../../../utils';

const playCard = (
  gameState: GameState,
  playerId: string,
  card: CardType,
  newSuit?: string,
  prevCard?: CardType | null,
  currentPenaltyCount?: number,
): { isCuttingCard: boolean; remainingCards: number } => {
  if (newSuit) gameState.chosenSuit = newSuit;

  // Cutting card logic (7s)
  const isCuttingCard =
    (card.v === 7 && card.s === gameState.cuttingCard.s) ||
    (card.v === 7 && card.s === 'S' && gameState.cuttingCard.s === 'B') ||
    (card.v === 7 && card.s === 'C' && gameState.cuttingCard.s === 'B') ||
    (card.v === 7 && card.s === 'D' && gameState.cuttingCard.s === 'R') ||
    (card.v === 7 && card.s === 'H' && gameState.cuttingCard.s === 'R');

  gameState.players[playerId].hand = gameState.players[playerId].hand.filter(
    (c) => !(c.v === card.v && c.s === card.s),
  );

  gameState.playedCards.push(card);
  gameState.currentCard = card;

  // ✅ Pass rules to rule engine
  const nextAction = getNextAction({
    prevCard: prevCard,
    playedCard: card,
    isPenaltyActive:
      (currentPenaltyCount || gameState.activePenaltyCount || 0) > 0,
    selectedSuit: gameState.chosenSuit,
    currentPenaltyCount:
      currentPenaltyCount || gameState.activePenaltyCount || 0,
    nextPlayerPenaltyCount: 0,
    rules: gameState.rules || 'JOKERS',
  });

  if (!nextAction.allowSuitChoice && !newSuit) {
    gameState.chosenSuit = null;
  }

  return {
    isCuttingCard,
    remainingCards: gameState.players[playerId].hand.length,
  };
};

export const handleMove = async ({
  ws,
  data,
}: {
  ws?: WebSocket;
  data: WsMoveDataProps;
}): Promise<void> => {
  const { gameId, cards, newSuit, activePenaltyCount } = data;
  const gameState = gameStates.get(gameId);
  const from = gameState?.currentTurn;
  const to = Object.values(gameState.players).find((p) => p._id !== from)._id;

  if (!gameState || !gameState.players[from]) {
    if (ws)
      ws.send(JSON.stringify({ type: 'ERROR', message: 'Game/Player error' }));
    return;
  }

  console.log('activePenaltyCount====', activePenaltyCount);
  

  // 1. VALIDATION
  const validationResult = validateMove(
    gameState,
    from,
    cards,
    newSuit,
    activePenaltyCount,
  );
  if (!validationResult.isValid) {
    if (ws)
      ws.send(
        JSON.stringify({
          type: 'ERROR',
          message: validationResult.error || 'Invalid move',
        }),
      );
    return;
  }

  // Update State Basics
  if (newSuit) gameState.chosenSuit = newSuit;
  gameState.activePenaltyCount =
    activePenaltyCount && activePenaltyCount > 0 ? activePenaltyCount : 0;
  gameState.waitTimeout = null;

  const drawActions = cards.filter((card) => card.type === 'DRAW');
  const playActions = cards.filter((card) => card.type === 'PLAY');

  // 2. PROCESS DRAW (May trigger Reshuffle flag internally)
  // We only process draws if there are draw actions.
  // We pass the activePenaltyCount to control the reshuffle logic properly (avoid dry deck issues).
  if (drawActions.length > 0) {
    const drawResult = drawCards(
      gameState,
      from,
      drawActions,
      gameState.activePenaltyCount,
    );
    if (!drawResult.success) {
      if (ws)
        ws.send(
          JSON.stringify({
            type: 'ERROR',
            message: 'Sync Error: Deck mismatch',
          }),
        );
      return;
    }
  }

  // 3. PROCESS PLAY
  let cuttingCardPlayed = false;
  const lastPlayedCard =
    gameState.playedCards.length > 0
      ? gameState.playedCards[gameState.playedCards.length - 1]
      : null;

  for (let i = 0; i < playActions.length; i++) {
    const action = playActions[i];
    const prevCard =
      i === 0
        ? lastPlayedCard
        : { v: playActions[i - 1].v, s: playActions[i - 1].s };
    const suitToPass = i === 0 ? newSuit : undefined;

    const result = playCard(
      gameState,
      from,
      { v: action.v, s: action.s },
      suitToPass,
      prevCard,
      gameState.activePenaltyCount,
    );
    if (result.isCuttingCard) cuttingCardPlayed = true;
  }

  // 4. GAME END CHECK
  const moveData = { from, to, cards, newSuit };
  const gameEnded = checkGameEndConditions(
    gameState,
    gameId,
    from,
    cuttingCardPlayed,
    moveData,
  );

  if (gameEnded) {
    gameState.chosenSuit = '';
    gameState.activePenaltyCount = 0;
  }

  // 5. NEXT TURN SETUP
  gameState.currentTurn = to;
  gameState.turnExpiresAt = Date.now() + PLAY_TIMEOUT_DURATION;
  startTimeout(gameId);

  gameState.actions = cards;
  gameState.lastActionAt = Date.now();

  // Update current visual card
  const lastCard = cards[cards.length - 1];
  if (lastCard?.type === 'PLAY') {
    gameState.currentCard = lastCard as CardType;
    gameState.chosenSuit = newSuit ?? null;
  }

  // 6. BROADCAST
  // We capture the state NOW. If status is RESHUFFLING, clients will see it.
  const { waitTimeout, ...cleanGameState } = gameState;

  // Check specifically if we are in a reshuffling state to notify the sender
  const isReshuffling = gameState.status === 'RESHUFFLING';

  for (const player of Object.values(gameState.players)) {
    const client = clients.get(player._id);
    if (client?.ws?.readyState === 1 && !player.isAI) {
      // CRITICAL FIX: Ensure strict string comparison for IDs to prevent logic fallthrough
      const isSender = String(player._id) === String(from);

      if (isSender) {
        if (isReshuffling) {
          // Sender: Send RESHUFFLING event so client can animate, but keep actions empty
          // to prevent duplicate local animation of the played card.
          client.ws.send(
            JSON.stringify({
              type: WebSocketMessageType.MOVE,
              data: {
                gameState: encryptJSON({
                  ...cleanGameState,
                  actions: [],
                  activePenaltyCount: 0,
                }),
              },
            }),
          );
        } else {
          // Sender: Just Sync Timer & Turn (Standard Move)
          // They already animated locally.
          client.ws.send(
            JSON.stringify({
              type: 'TIMER_UPDATE',
              data: {
                gameId,
                turnExpiresAt: gameState.turnExpiresAt,
                currentTurn: gameState.currentTurn,
                activePenaltyCount: gameState.activePenaltyCount,
              },
            }),
          );
        }
      } else {
        // Opponent: Full Move Data
        client.ws.send(
          JSON.stringify({
            type: WebSocketMessageType.MOVE,
            data: {
              gameState: encryptJSON({
                ...cleanGameState,
                activePenaltyCount: gameState.activePenaltyCount,
              }),
            },
          }),
        );
      }
    }
  }

  // 7. CLEANUP STATUS
  // IMPORTANT: Reset status to PLAYING immediately after broadcast logic
  // so the next move doesn't get stuck in RESHUFFLING.
  if (gameState.status === 'RESHUFFLING') {
    gameState.status = 'PLAYING';
  }

  // Save to DB
  gameStates.set(gameState);

  // AI Move
  const nextPlayer = gameState.players[to];
  if (nextPlayer?.isAI && !gameEnded) {
    setTimeout(async () => {
      await manageAIMove({ data: { gameId } });
    }, 500); // Slight delay for AI feel
  }
};