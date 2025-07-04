// Type Definitions
import { WebSocket } from 'ws';

interface GameStake {
  charge: number;
  amount: number;
  points: number;
}

export interface PlayerInfo {
  uid: string;
  username: string;
  avatar: string;
  balance: number;
  stake: GameStake;
  lives: number;
  hasUsedLife?: boolean;
}

export interface GameRequest {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  timestamp: number;
  isBattle?: boolean;
  timeout?: NodeJS.Timeout | null;
}

export enum Suit {
  Hearts = 'H',
  Diamonds = 'D',
  Clubs = 'C',
  Spades = 'S',
  Red = 'R',
  Black = 'B',
}

export type CardType = {
  v: number;
  s: Suit;
};

export type ActionCardType = {
  v?: number;
  s?: Suit;
  index?: number;
  count?: number;
  type: 'PLAY' | 'DRAW';
};

export interface PlayerState {
  id: string;
  uid: string;
  hand: CardType[];
  username: string;
  avatar: string;
  balance: number;
  hasUsedLife: boolean;
  ready: boolean;
  stake: GameStake;
  lives: number;
  status:
    | 'PLAYING'
    | 'WAITING'
    | 'SPECTATING'
    | 'OFFLINE'
    | 'WINNER'
    | 'LOSER'
    | 'DISCONNECTED';
}

export interface GameState {
  gameId: string;
  players: Record<string, PlayerState>;
  userId: string;
  currentTurn: string;
  cuttingCard: CardType;
  deck: CardType[];
  ready: Set<string>;
  playedCards: CardType[];
  currentCard: CardType | null;
  chosenSuit: string | null;
  createdAt: Date;
  turnExpiresAt?: number;
  waitTimeout?: NodeJS.Timeout | null;
  moveTimeout?: NodeJS.Timeout | null;
  stake: GameStake;
  activePenaltyCount: number;
  isBattle?: boolean;
  actions: ActionCardType[];
  status:
    | 'ACTIVE'
    | 'PLAYING'
    | 'STARTED'
    | 'RESHUFFLING'
    | 'READY'
    | 'SUSPENDED'
    | 'WAITING'
    | 'GAME_OVER'
    | 'ENDED'
    | 'TIMEOUT'
    | 'DISCONNECTED';
}

export interface PlayerData {
  ws: WebSocket & { uid: string };
  username: string;
  avatar: string;
  balance: number;
  stake: GameStake;
  uid: string;
}

export interface MoveAction {
  type: 'DRAW' | 'PLAY';
  v: number;
  s: Suit;
  count?: number;
}

export interface MoveData {
  gameId: string;
  from: string;
  to: string;
  cards: MoveAction[];
  newSuit?: Suit;
}

// {
//   requestId,
//   user,
//   opponent,
//   stake,
//   expiresAt: Date.now() + 10000,
// }

export interface RequestData {
  requestId: string;
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  expiresAt: number;
  isBattle?: boolean;
}

export interface WsRequestProps {
  ws: WebSocket;
  data: RequestData;
}

export interface WsProps {
  ws: WebSocket;
  data: any;
}

export interface WsMoveDataProps {
  ws: WebSocket;
  data: MoveData;
}


export interface IdentifyData extends PlayerData {
  gameStates: GameStatesMap;
}

export interface HandleIdentifyProps {
  ws: WebSocket & { uid: string } | any;
  data: IdentifyData;
}


export interface ExtendedWebSocket extends WebSocket {
  uid?: string;
}


// { gameId, from, to, cards, newSuit }

export type UpdateStakePayload = {
  winnerUser?: PlayerInfo;
  loserUser?: PlayerInfo;
  stake: number;
};

export type ClientsMap = Map<string, PlayerData>;
export type PendingRequestsMap = Map<string, GameRequest>;
export type PlayerGameMap = Map<string, string>;
export type GameStatesMap = Map<string, GameState>;
