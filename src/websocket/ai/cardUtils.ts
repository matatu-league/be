import { CardType } from "../types";


export const isNormalCard = (card: CardType): boolean => {
  return !isControlCard(card) && !isSkipCard(card) && !['R', 'B'].includes(card.s);
};

export const isControlCard = (card: CardType): boolean => {
  return (
    ['R', 'B'].includes(card.s) ||
    card.v === 15 ||
    [8, 11].includes(card.v) ||
    [2, 3, 50].includes(card.v)
  );
};

export const isCuttingCard = (card: CardType): boolean => {
  return card.v === 7;
};

export const isHighValueCard = (card: CardType): boolean => {
  return card.v >= 10 && !isControlCard(card);
};

export const isSkipCard = (card: CardType): boolean => {
  return [8, 11].includes(card.v);
};

export const isMasterCard = (card: CardType): boolean => {
  return card.v === 15;
};

export const isPenaltyDefenseCard = (card: CardType): boolean => {
  return (
    ['R', 'B'].includes(card.s) ||
    [2, 3, 50].includes(card.v) ||
    (card.v === 15 && card.s === 'S')
  );
};

export const getCardValue = (card: CardType): number => {
  if (['R', 'B'].includes(card.s)) return 15;
  return card.v;
};

export const calculateHandValue = (hand: CardType[]): number => {
  return hand.reduce((total, card) => total + getCardValue(card), 0);
};