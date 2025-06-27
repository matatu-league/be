"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.initializeDeck = initializeDeck;
exports.reshufflePlayedCards = reshufflePlayedCards;
exports.reshuffleWhenLow = reshuffleWhenLow;
const types_1 = require("../websocket/types");
const SUITS = [types_1.Suit.Hearts, types_1.Suit.Diamonds, types_1.Suit.Clubs, types_1.Suit.Spades];
const VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 15];
const JOKERS = [
    { v: 50, s: types_1.Suit.Black },
    { v: 50, s: types_1.Suit.Red },
];
function initializeDeck(players) {
    let deck = SUITS.flatMap((s) => VALUES.map((v) => ({
        v,
        s,
    })));
    deck.push(...JOKERS);
    deck = shuffleArray([...deck]);
    deck = ensureNo7AtEnds(deck);
    const specialCards = extractSpecialCards(deck);
    const playerHands = {
        [players[0]]: [],
        [players[1]]: [],
    };
    distributeSpecialCards(playerHands, players, specialCards, deck);
    const cuttingCard = deck.pop();
    return {
        deck,
        playerHands,
        cuttingCard,
    };
}
function extractSpecialCards(deck) {
    const jokers = [];
    const twos = [];
    const threes = [];
    const aces = [];
    const jacks = [];
    const eights = [];
    const remaining = [];
    for (let i = deck.length - 1; i >= 0; i--) {
        const card = deck[i];
        if (card.v === 50) {
            jokers.push(card);
            deck.splice(i, 1);
        }
        else if (card.v === 2) {
            twos.push(card);
            deck.splice(i, 1);
        }
        else if (card.v === 3) {
            threes.push(card);
            deck.splice(i, 1);
        }
        else if (card.v === 15) {
            aces.push(card);
            deck.splice(i, 1);
        }
        else if (card.v === 11) {
            jacks.push(card);
            deck.splice(i, 1);
        }
        else if (card.v === 8) {
            eights.push(card);
            deck.splice(i, 1);
        }
    }
    return { jokers, twos, threes, aces, jacks, eights, remaining: deck };
}
function distributeSpecialCards(playerHands, players, specialCards, remainingDeck) {
    const player1 = players[0];
    const player2 = players[1];
    if (specialCards.aces.length !== 4) {
        throw new Error(`Expected 4 aces, but found ${specialCards.aces.length}`);
    }
    if (specialCards.jacks.length !== 4) {
        throw new Error(`Expected 4 jacks, but found ${specialCards.jacks.length}`);
    }
    if (specialCards.eights.length !== 4) {
        throw new Error(`Expected 4 eights, but found ${specialCards.eights.length}`);
    }
    const shuffledAces = shuffleArray(specialCards.aces);
    playerHands[player1].push(...shuffledAces.slice(0, 2));
    playerHands[player2].push(...shuffledAces.slice(2, 4));
    const shuffledJacks = shuffleArray(specialCards.jacks);
    playerHands[player1].push(...shuffledJacks.slice(0, 2));
    playerHands[player2].push(...shuffledJacks.slice(2, 4));
    const shuffledEights = shuffleArray(specialCards.eights);
    playerHands[player1].push(...shuffledEights.slice(0, 2));
    playerHands[player2].push(...shuffledEights.slice(2, 4));
    const jokerPlayer = Math.random() < 0.5 ? player1 : player2;
    const penaltyPlayer = jokerPlayer === player1 ? player2 : player1;
    playerHands[jokerPlayer].push(...specialCards.jokers);
    playerHands[penaltyPlayer].push(...specialCards.twos);
    playerHands[penaltyPlayer].push(...specialCards.threes);
    const jokerPlayerNeed = 7 - playerHands[jokerPlayer].length;
    const penaltyPlayerNeed = 7 - playerHands[penaltyPlayer].length;
    if (jokerPlayerNeed < 0) {
        const excessCards = Math.abs(jokerPlayerNeed);
        const playerAces = playerHands[jokerPlayer].filter(card => card.v === 15);
        const playerJacks = playerHands[jokerPlayer].filter(card => card.v === 11);
        const playerEights = playerHands[jokerPlayer].filter(card => card.v === 8);
        const playerJokers = playerHands[jokerPlayer].filter(card => card.v === 50);
        const playerOtherCards = playerHands[jokerPlayer].filter(card => card.v !== 15 && card.v !== 11 && card.v !== 8 && card.v !== 50);
        if (playerOtherCards.length >= excessCards) {
            const shuffledOthers = shuffleArray(playerOtherCards);
            const othersToKeep = shuffledOthers.slice(0, playerOtherCards.length - excessCards);
            const othersToReturn = shuffledOthers.slice(othersToKeep.length);
            playerHands[jokerPlayer] = [...playerAces, ...playerJacks, ...playerEights, ...playerJokers, ...othersToKeep];
            remainingDeck.push(...othersToReturn);
        }
        else {
            const guaranteedCards = [...playerAces, ...playerJacks, ...playerEights];
            const shuffledGuaranteed = shuffleArray(guaranteedCards);
            const guaranteedToKeep = shuffledGuaranteed.slice(0, Math.min(6, guaranteedCards.length));
            const guaranteedToReturn = shuffledGuaranteed.slice(guaranteedToKeep.length);
            let finalCards = [...guaranteedToKeep, ...playerJokers, ...playerOtherCards];
            if (finalCards.length > 7) {
                finalCards = finalCards.slice(0, 7);
            }
            playerHands[jokerPlayer] = finalCards;
            remainingDeck.push(...guaranteedToReturn);
        }
    }
    else if (jokerPlayerNeed > 0) {
        for (let i = 0; i < jokerPlayerNeed && remainingDeck.length > 0; i++) {
            playerHands[jokerPlayer].push(remainingDeck.shift());
        }
    }
    if (penaltyPlayerNeed < 0) {
        const excessCards = Math.abs(penaltyPlayerNeed);
        const playerPenaltyCards = playerHands[penaltyPlayer].filter(card => card.v === 2 || card.v === 3);
        const playerAces = playerHands[penaltyPlayer].filter(card => card.v === 15);
        const playerJacks = playerHands[penaltyPlayer].filter(card => card.v === 11);
        const playerEights = playerHands[penaltyPlayer].filter(card => card.v === 8);
        const playerOtherCards = playerHands[penaltyPlayer].filter(card => card.v !== 2 && card.v !== 3 && card.v !== 15 && card.v !== 11 && card.v !== 8);
        const guaranteedCards = [...playerAces, ...playerJacks, ...playerEights];
        const availableSlots = 7 - guaranteedCards.length;
        const shuffledPenaltyCards = shuffleArray(playerPenaltyCards);
        const penaltyCardsToKeep = shuffledPenaltyCards.slice(0, Math.min(availableSlots, playerPenaltyCards.length));
        const penaltyCardsToReturn = shuffledPenaltyCards.slice(penaltyCardsToKeep.length);
        playerHands[penaltyPlayer] = [...guaranteedCards, ...penaltyCardsToKeep, ...playerOtherCards.slice(0, Math.max(0, availableSlots - penaltyCardsToKeep.length))];
        remainingDeck.push(...penaltyCardsToReturn, ...playerOtherCards.slice(Math.max(0, availableSlots - penaltyCardsToKeep.length)));
    }
    else if (penaltyPlayerNeed > 0) {
        for (let i = 0; i < penaltyPlayerNeed && remainingDeck.length > 0; i++) {
            playerHands[penaltyPlayer].push(remainingDeck.shift());
        }
    }
    while (playerHands[player1].length < 7 && remainingDeck.length > 0) {
        playerHands[player1].push(remainingDeck.shift());
    }
    while (playerHands[player2].length < 7 && remainingDeck.length > 0) {
        playerHands[player2].push(remainingDeck.shift());
    }
    [player1, player2].forEach(player => {
        if (playerHands[player].length > 7) {
            const aces = playerHands[player].filter(card => card.v === 15);
            const jacks = playerHands[player].filter(card => card.v === 11);
            const eights = playerHands[player].filter(card => card.v === 8);
            const otherCards = playerHands[player].filter(card => card.v !== 15 && card.v !== 11 && card.v !== 8);
            const guaranteedCards = [...aces, ...jacks, ...eights];
            const availableSlots = 7 - guaranteedCards.length;
            const shuffledOthers = shuffleArray(otherCards);
            playerHands[player] = [...guaranteedCards, ...shuffledOthers.slice(0, availableSlots)];
            const excessCards = shuffledOthers.slice(availableSlots);
            remainingDeck.push(...excessCards);
        }
    });
    playerHands[player1] = shuffleArray(playerHands[player1]);
    playerHands[player2] = shuffleArray(playerHands[player2]);
    const player1Aces = playerHands[player1].filter(card => card.v === 15).length;
    const player2Aces = playerHands[player2].filter(card => card.v === 15).length;
    const player1Jacks = playerHands[player1].filter(card => card.v === 11).length;
    const player2Jacks = playerHands[player2].filter(card => card.v === 11).length;
    const player1Eights = playerHands[player1].filter(card => card.v === 8).length;
    const player2Eights = playerHands[player2].filter(card => card.v === 8).length;
    if (player1Aces !== 2 || player2Aces !== 2) {
        throw new Error(`Ace distribution failed: ${player1} has ${player1Aces} aces, ${player2} has ${player2Aces} aces`);
    }
    if (player1Jacks < 2 || player2Jacks < 2) {
        console.warn(`Jack distribution warning: ${player1} has ${player1Jacks} jacks, ${player2} has ${player2Jacks} jacks`);
    }
    if (player1Eights < 2 || player2Eights < 2) {
        console.warn(`Eight distribution warning: ${player1} has ${player1Eights} eights, ${player2} has ${player2Eights} eights`);
    }
    console.log(`${jokerPlayer} received all jokers (${specialCards.jokers.length} jokers)`);
    console.log(`${penaltyPlayer} received penalty cards (${playerHands[penaltyPlayer].filter(c => c.v === 2 || c.v === 3).length} penalty cards)`);
    console.log(`Card distribution: ${player1} - Aces: ${player1Aces}, Jacks: ${player1Jacks}, Eights: ${player1Eights}`);
    console.log(`Card distribution: ${player2} - Aces: ${player2Aces}, Jacks: ${player2Jacks}, Eights: ${player2Eights}`);
    console.log(`Final hand sizes: ${player1}=${playerHands[player1].length}, ${player2}=${playerHands[player2].length}`);
}
function reshufflePlayedCards(currentDeck, playedCards) {
    if (playedCards.length === 0) {
        return {
            newDeck: [...currentDeck],
            shuffledPlayedCards: [],
        };
    }
    const shuffledPlayedCards = shuffleArray([...playedCards]);
    const newDeck = [...currentDeck, ...shuffledPlayedCards];
    return {
        newDeck,
        shuffledPlayedCards,
    };
}
function reshuffleWhenLow(currentDeck, playedCards, minimumCards = 5) {
    if (currentDeck.length >= minimumCards) {
        return {
            newDeck: [...currentDeck],
            shuffledPlayedCards: [],
        };
    }
    return reshufflePlayedCards(currentDeck, playedCards);
}
function shuffleArray(array) {
    const shuffled = [...array];
    for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    return shuffled;
}
function ensureNo7AtEnds(deck) {
    const deckCopy = [...deck];
    const lastIndex = deckCopy.length - 1;
    if (deckCopy.length <= 2) {
        return deckCopy;
    }
    const middleNon7Indices = [];
    for (let i = 1; i < lastIndex; i++) {
        if (deckCopy[i].v !== 7) {
            middleNon7Indices.push(i);
        }
    }
    if (middleNon7Indices.length < 2) {
        console.warn('Warning: Not enough non-7 cards to ensure 7s are not at ends');
        return deckCopy;
    }
    let swapIndex = 0;
    if (deckCopy[0].v === 7 && swapIndex < middleNon7Indices.length) {
        const swapPosition = middleNon7Indices[swapIndex];
        [deckCopy[0], deckCopy[swapPosition]] = [
            deckCopy[swapPosition],
            deckCopy[0],
        ];
        swapIndex++;
    }
    if (deckCopy[lastIndex].v === 7 && swapIndex < middleNon7Indices.length) {
        const swapPosition = middleNon7Indices[swapIndex];
        [deckCopy[lastIndex], deckCopy[swapPosition]] = [
            deckCopy[swapPosition],
            deckCopy[lastIndex],
        ];
        swapIndex++;
    }
    return deckCopy;
}
//# sourceMappingURL=cardUtils.js.map