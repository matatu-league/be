"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.canDrawCard = exports.getDrawAction = exports.isValidMove = exports.getNextAction = exports.isSameColor = exports.NextActionType = void 0;
const _types_1 = require("@types");
const RED_SUITS = [_types_1.Suit.Hearts, _types_1.Suit.Diamonds];
const BLACK_SUITS = [_types_1.Suit.Spades, _types_1.Suit.Clubs];
const ACE_VALUE = 15;
const SPADES_SUIT = 'S';
const RED_JOKER = 'R';
const BLACK_JOKER = 'B';
var NextActionType;
(function (NextActionType) {
    NextActionType["INVALID_MOVE"] = "INVALID_MOVE";
    NextActionType["PLAY_CARD"] = "PLAY_CARD";
    NextActionType["CHOOSE_SUIT"] = "CHOOSE_SUIT";
    NextActionType["APPLY_PENALTY"] = "APPLY_PENALTY";
    NextActionType["SKIP_TURN"] = "SKIP_TURN";
    NextActionType["DRAW_CARDS"] = "DRAW_CARDS";
    NextActionType["END_TURN"] = "END_TURN";
})(NextActionType || (exports.NextActionType = NextActionType = {}));
const isSameColor = (suitA, suitB) => {
    if (!suitA || !suitB) {
        return false;
    }
    return ((RED_SUITS.includes(suitA) && RED_SUITS.includes(suitB)) ||
        (BLACK_SUITS.includes(suitA) && BLACK_SUITS.includes(suitB)));
};
exports.isSameColor = isSameColor;
const isValidJokerMove = (card, prevCard) => {
    if (card.s === RED_JOKER && RED_SUITS.includes(prevCard.s)) {
        return true;
    }
    if (prevCard.s === RED_JOKER && RED_SUITS.includes(card.s)) {
        return true;
    }
    if (card.s === BLACK_JOKER && BLACK_SUITS.includes(prevCard.s)) {
        return true;
    }
    if (prevCard.s === BLACK_JOKER && BLACK_SUITS.includes(card.s)) {
        return true;
    }
    return false;
};
const isValidSelectedSuitMove = (card, selectedSuit) => {
    if (selectedSuit === card.s) {
        return true;
    }
    if ((card.s === RED_JOKER && RED_SUITS.includes(selectedSuit)) ||
        (card.s === BLACK_JOKER && BLACK_SUITS.includes(selectedSuit))) {
        return true;
    }
    return false;
};
const isMasterCard = (card) => {
    return (card.v === ACE_VALUE && card.s === SPADES_SUIT);
};
const isAce = (card) => {
    return (card.v === ACE_VALUE);
};
const isBasicMatch = (card, prevCard) => {
    return card.v === prevCard.v || card.s === prevCard.s;
};
const getCardEffectAction = (card) => {
    if (card.s === RED_JOKER || card.s === BLACK_JOKER) {
        return {
            type: NextActionType.CHOOSE_SUIT,
            valid: true,
            allowSuitChoice: true,
            message: 'Choose a suit for the joker'
        };
    }
    if (card.v === ACE_VALUE) {
        return {
            type: NextActionType.CHOOSE_SUIT,
            valid: true,
            allowSuitChoice: true,
            message: 'Choose a suit for the ace'
        };
    }
    if (card.v === 2) {
        return {
            type: NextActionType.APPLY_PENALTY,
            valid: true,
            penaltyCards: 2,
            message: 'Next player draws 2 cards'
        };
    }
    if (card.v === 3) {
        return {
            type: NextActionType.APPLY_PENALTY,
            valid: true,
            penaltyCards: 3,
            message: 'Next player draws 3 cards'
        };
    }
    if (card.v === 8) {
        return {
            type: NextActionType.SKIP_TURN,
            valid: true,
            skipTurns: 1,
            message: 'Next player skips their turn'
        };
    }
    if (card.v === 11) {
        return {
            type: NextActionType.SKIP_TURN,
            valid: true,
            skipTurns: 1,
            message: 'Next player skips their turn'
        };
    }
    return {
        type: NextActionType.END_TURN,
        valid: true,
        message: 'Turn ends normally'
    };
};
const getNextAction = (props) => {
    'worklet';
    const { card, gsv } = props;
    const { currentCard, activePenaltyCount, chosenSuit } = gsv.sharedGameState.value;
    if (!gsv.isPlayerTurn.value) {
        return {
            type: NextActionType.INVALID_MOVE,
            valid: false,
            message: 'Not your turn'
        };
    }
    if (!currentCard) {
        return {
            type: NextActionType.PLAY_CARD,
            valid: true,
            message: 'First card played',
            ...getCardEffectAction(card)
        };
    }
    const prevCard = currentCard;
    if (chosenSuit) {
        if (isValidSelectedSuitMove(card, chosenSuit)) {
            return {
                type: NextActionType.PLAY_CARD,
                valid: true,
                message: `Played ${card.v} matching chosen suit`,
                ...getCardEffectAction(card)
            };
        }
        else {
            return {
                type: NextActionType.INVALID_MOVE,
                valid: false,
                message: `Must play a card matching the chosen suit: ${chosenSuit}`
            };
        }
    }
    if (activePenaltyCount > 0) {
        if (card.v === 2 || card.v === 3) {
            return {
                type: NextActionType.PLAY_CARD,
                valid: true,
                message: `Played penalty card, adding ${card.v} to penalty count`,
                ...getCardEffectAction(card)
            };
        }
        else if (isMasterCard(card)) {
            return {
                type: NextActionType.PLAY_CARD,
                valid: true,
                message: 'Master card cancels penalty',
                ...getCardEffectAction(card)
            };
        }
        else {
            return {
                type: NextActionType.INVALID_MOVE,
                valid: false,
                message: `Must play a penalty card (2 or 3) or master card when penalty is active`
            };
        }
    }
    if (isBasicMatch(card, prevCard)) {
        return {
            type: NextActionType.PLAY_CARD,
            valid: true,
            message: `Played ${card.v} matching ${prevCard.v} or suit`,
            ...getCardEffectAction(card)
        };
    }
    if (isMasterCard(card)) {
        return {
            type: NextActionType.PLAY_CARD,
            valid: true,
            message: 'Master card played',
            ...getCardEffectAction(card)
        };
    }
    if (isAce(card)) {
        return {
            type: NextActionType.PLAY_CARD,
            valid: true,
            message: 'Ace played',
            ...getCardEffectAction(card)
        };
    }
    if (isValidJokerMove(card, prevCard)) {
        return {
            type: NextActionType.PLAY_CARD,
            valid: true,
            message: 'Joker played with color match',
            ...getCardEffectAction(card)
        };
    }
    return {
        type: NextActionType.INVALID_MOVE,
        valid: false,
        message: `Cannot play ${card.v} of ${card.s} on ${prevCard.v} of ${prevCard.s}`
    };
};
exports.getNextAction = getNextAction;
const isValidMove = (props) => {
    'worklet';
    return (0, exports.getNextAction)(props).valid;
};
exports.isValidMove = isValidMove;
const getDrawAction = (gsv) => {
    'worklet';
    if (!gsv.isPlayerTurn.value) {
        return {
            type: NextActionType.INVALID_MOVE,
            valid: false,
            message: 'Not your turn'
        };
    }
    const { activePenaltyCount } = gsv.sharedGameState.value;
    if (activePenaltyCount > 0) {
        return {
            type: NextActionType.DRAW_CARDS,
            valid: true,
            penaltyCards: activePenaltyCount,
            message: `Draw ${activePenaltyCount} penalty cards`
        };
    }
    if (gsv.sharedGameState.value.drawStatus.has(gsv.uid)) {
        if ([8, 11].includes(gsv.sharedGameState.value.cuttingCard.v)) {
            return {
                type: NextActionType.DRAW_CARDS,
                valid: true,
                penaltyCards: 1,
                message: 'Special cutting card allows additional draw'
            };
        }
        else {
            return {
                type: NextActionType.INVALID_MOVE,
                valid: false,
                message: 'Already drew this turn'
            };
        }
    }
    return {
        type: NextActionType.DRAW_CARDS,
        valid: true,
        penaltyCards: 1,
        message: 'Draw one card'
    };
};
exports.getDrawAction = getDrawAction;
const canDrawCard = (gsv) => {
    'worklet';
    return (0, exports.getDrawAction)(gsv).valid;
};
exports.canDrawCard = canDrawCard;
//# sourceMappingURL=testActions.js.map