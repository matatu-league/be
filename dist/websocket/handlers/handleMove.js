"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleMove = void 0;
const messageTypes_1 = require("../../types/messageTypes");
const endGame_1 = require("./endGame");
const state_1 = require("../state");
const wsUtil_1 = require("../wsUtil");
const cardUtils_1 = require("../../utils/cardUtils");
const PENALTY_CARDS = [2, 3, 50];
const validateDrawnCards = (deck, drawnCards) => {
    if (drawnCards.length > deck.length) {
        return false;
    }
    const topCards = deck.slice(-drawnCards.length);
    return drawnCards.every((drawnCard, index) => {
        const deckCard = topCards[index];
        return deckCard && deckCard.v === drawnCard.v && deckCard.s === drawnCard.s;
    });
};
const handleDeckReshuffle = (gameState, gameId, from) => {
    const minimumDeckSize = 5;
    if (gameState.deck.length <= minimumDeckSize &&
        gameState.playedCards.length > 1) {
        const topCard = gameState.playedCards[gameState.playedCards.length - 1];
        const cardsToReshuffle = gameState.playedCards.slice(0, -1);
        const remainingDeckCards = [...gameState.deck];
        const reshuffleResult = (0, cardUtils_1.reshufflePlayedCards)([], cardsToReshuffle);
        const reshuffledCount = cardsToReshuffle.length;
        gameState.deck = [...reshuffleResult.newDeck, ...remainingDeckCards];
        gameState.playedCards = [topCard];
        return { reshuffled: true, count: reshuffledCount };
    }
    return { reshuffled: false, count: 0 };
};
const processDrawAction = (gameState, from, drawnCards, ws) => {
    const reshuffleResult = handleDeckReshuffle(gameState, gameState.gameId || '', from);
    gameState.deck.splice(-drawnCards.length);
    gameState.players[from].push(...drawnCards);
    console.log(`Player ${from} drew ${drawnCards.length} cards. Deck size now: ${gameState.deck.length}`);
    return {
        success: true,
        reshuffled: reshuffleResult.reshuffled,
    };
};
const processPenaltyCard = (gameState, action) => {
    const isPenaltyCard = (value) => value !== undefined && PENALTY_CARDS.includes(value);
    const getPenaltyValue = (value) => (value === 50 ? 5 : value);
    const currentValue = gameState.currentCard?.v;
    const previousPenaltyCard = isPenaltyCard(currentValue)
        ? gameState.currentCard
        : null;
    if (isPenaltyCard(action.v)) {
        const newPenaltyValue = getPenaltyValue(action.v);
        if (previousPenaltyCard) {
            const previousValue = getPenaltyValue(previousPenaltyCard.v);
            if (previousValue === newPenaltyValue) {
                gameState.activePenaltyCount = newPenaltyValue;
                console.log('======0');
            }
            else if (previousValue > newPenaltyValue) {
                console.log('=======1');
                gameState.activePenaltyCount = 0;
            }
            else {
                console.log('=======2');
                gameState.activePenaltyCount = newPenaltyValue;
            }
        }
        else {
            console.log('=======3');
            gameState.activePenaltyCount = newPenaltyValue;
        }
    }
};
const processPlayAction = (gameState, from, action, newSuit) => {
    if (gameState.chosenSuit) {
        gameState.chosenSuit = null;
    }
    processPenaltyCard(gameState, action);
    const isCuttingCard = action.v === 7 && action.s === gameState.cuttingCard.s;
    if (newSuit) {
        gameState.chosenSuit = newSuit;
    }
    gameState.players[from] = gameState.players[from].filter((c) => !(c.v === action.v && c.s === action.s));
    gameState.playedCards.push(action);
    gameState.currentCard = action;
    return {
        isCuttingCard,
        remainingCards: gameState.players[from].length,
    };
};
const handleMove = async ({ ws, data }) => {
    const { gameId, from, to, cards, newSuit } = data;
    const gameState = state_1.gameStates.get(gameId);
    console.log('=========cards', cards);
    if (!gameState) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Game not found' }));
        return;
    }
    if (!gameState.players[from]) {
        ws.send(JSON.stringify({ type: 'ERROR', message: 'Player not found in game' }));
        return;
    }
    gameState.waitTimeout = null;
    let cuttingCardPlayed = false;
    let reshuffleOccurred = false;
    const drawActions = cards.filter((card) => card.type === 'DRAW');
    const playActions = cards.filter((card) => card.type === 'PLAY');
    if (drawActions.length > 0) {
        const drawnCards = drawActions.map((action) => ({
            v: action.v,
            s: action.s,
        }));
        const drawResult = processDrawAction(gameState, from, drawnCards, ws);
        if (!drawResult.success) {
            return;
        }
        reshuffleOccurred = drawResult.reshuffled;
    }
    for (const action of playActions) {
        const actionCard = { v: action.v, s: action.s };
        const result = processPlayAction(gameState, from, actionCard, newSuit);
        if (result.isCuttingCard) {
            cuttingCardPlayed = true;
        }
        if (result.remainingCards === 1) {
            const opponent = Object.keys(gameState.players).find((id) => id !== from);
            (0, endGame_1.endGame)({
                gameId,
                winner: from,
                loser: opponent,
                reason: 'NO_CARDS',
                additionalData: { from, to, cards, newSuit },
            });
            return;
        }
    }
    if (cuttingCardPlayed) {
        const allPlayers = Object.keys(gameState.players);
        const playerCardSums = allPlayers.map((id) => ({
            id,
            totalValue: gameState.players[id].reduce((sum, card) => sum + Number(card.v), 0),
        }));
        playerCardSums.sort((a, b) => a.totalValue - b.totalValue);
        (0, endGame_1.endGame)({
            gameId,
            winner: playerCardSums[0].id,
            loser: playerCardSums[1].id,
            reason: 'CUTTING_CARD',
            additionalData: { from, to, cards, newSuit },
        });
        return;
    }
    gameState.currentTurn = to;
    (0, wsUtil_1.startTimeout)(gameId);
    const turnExpiresAt = Date.now() + state_1.PLAY_TIMEOUT_DURATION;
    gameState.turnExpiresAt = turnExpiresAt;
    state_1.gameStates.set(gameId, gameState);
    Object.keys(gameState.players).forEach((playerId) => {
        const player = state_1.clients.get(playerId);
        const moveDataCards = cards.map((card) => {
            if (card.type === 'DRAW') {
                return {
                    type: 'DRAW',
                    s: card.s,
                    v: card.v,
                };
            }
            gameState.currentCard = card;
            if (newSuit) {
                gameState.chosenSuit = newSuit;
            }
            else {
                gameState.chosenSuit = null;
            }
            return {
                type: 'PLAY',
                s: card.s,
                v: card.v,
            };
        });
        const { waitTimeout, moveTimeout, ...newGameState } = gameState;
        const moveData = {
            from,
            to,
            cards: moveDataCards,
            newSuit,
            gameState: newGameState,
            reshuffled: reshuffleOccurred
        };
        player?.ws.send(JSON.stringify({
            type: messageTypes_1.WebSocketMessageType.MOVE,
            data: moveData,
        }));
    });
    if (gameState.activePenaltyCount) {
        gameState.activePenaltyCount = 0;
        return;
    }
};
exports.handleMove = handleMove;
//# sourceMappingURL=handleMove.js.map