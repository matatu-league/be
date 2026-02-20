// @ts-nocheck
// Type Definitions
import { WebSocket } from 'ws';

export enum AIDifficulty {
  HARD = 'HARD',
}

export interface AIConfig {
  difficulty: AIDifficulty;
  thinkingDelay: number;
  errorProbability: number;
}

export interface AIDecision {
  // cards?: ActionCardType[];
  newSuit?: Suit;
  activePenaltyCount?: number;
  drawCount?: number;
  decisionSummary?: DecisionSummary;
}

export interface DecisionSummary {
  gamePhase: string;
  opponentThreat: string;
  chosenStrategy: string;
  alternativesConsidered: number;
  lookAheadDepth: number;
  riskAssessment: string;
  finishingPotential: string;
  drawStrategy?: string;
  skipComboUsed?: boolean;
}

export interface GamePhase {
  phase: 'EARLY' | 'MID' | 'LATE' | 'ENDGAME';
  totalCardsPlayed: number;
  deckRemaining: number;
  reshuffleCount: number;
}

export interface OpponentModel {
  cardCount: number;
  playedHighValue: boolean;
  requestedSuits: Suit[];
  passivePlays: number;
  likelyHasCuttingCard: boolean;
  likelyHasMasterCard: boolean;
  aboutToWin: boolean;
  exhaustedSuits: Suit[];
  likelyHasSuits: Suit[];
  estimatedHandValue: number;
  recentPenaltyPlays: number;
}

export interface SimulationResult {
  finalHandSize: number;
  finalHandValue: number;
  opponentPenalty: number;
  winProbability: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  vulnerabilityScore: number;
}

export interface CardEvaluation {
  card: CardType;
  score: number;
  isControl: boolean;
  isHighValue: boolean;
  isCuttingCard: boolean;
  priority: number;
  strategicValue: number;
  simulationResult: SimulationResult;
  penaltyRisk: number;
  finishingPotential: number;
}

export interface DrawExpectation {
  expectedSuits: Suit[];
  expectedValues: number[];
  playabilityScore: number;
  immediatePlayChance: number;
  strategicValue: number;
}

export interface SkipComboAnalysis {
  hasFollowUpCard: boolean;
  followUpCards: CardType[];
  comboScore: number;
  canPlayAbility: boolean;
  bestSuitChoice?: Suit;
  shouldDraw: boolean;
  drawAfterSkipChance: number;
  allMatchingSkips: CardType[];
  extendComboDraw: boolean;
  maxPossiblePlays: number;
  potentialDrawPlays: CardType[];
}

export interface MaximizationResult {
  actions: ActionCardType[];
  totalCardsPlayed: number;
  finalHandSize: number;
  usedSkipCombo: boolean;
  newSuit?: Suit;
}

export interface GameStake {
  charge: number;
  amount: number;
  points: number;
}

export interface PlayerInfo {
  _id: string;
  username: string;
  avatar?: number;
  balance?: number;
  stake?: GameStake;
  isAI?: boolean;
}

export interface GameRequest {
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake: GameStake;
  tournamentId?: string;
  gameType: 'NORMAL' | 'TOURNAMENT';
  timestamp: number;
  timeout: NodeJS.Timeout;
  broadcastId?: string;
  isContinuation?: boolean; // ✅ ADD THIS
  skipBalanceCheck?: boolean; // ✅ ADD THIS - more explicit
}

// export enum Suit {
//   Hearts = 'H',
//   Diamonds = 'D',
//   Clubs = 'C',
//   Spades = 'S',
//   Red = 'R',
//   Black = 'B',
// }

export type CardType = {
  v: number;
  s: Suit;
};

export type ActionCardType = {
  v: number;
  s: Suit;
  type: 'PLAY' | 'DRAW';
};

export interface PlayerState {
  id: string;
  _id: string;
  hand: CardType[];
  username: string;
  avatar: number;
  balance: number;
  ready: boolean;
  stake: GameStake;
  isAI: boolean;
  disconectedAt?: number;
  reconnectionGraceEndsIn?: number;
  status:
    | 'PLAYING'
    | 'WAITING'
    | 'SPECTATING'
    | 'OFFLINE'
    | 'WINNER'
    | 'LOSER'
    | 'DISCONNECTED';
}

export type GameOverState = {
  winner: string;
  loser: string;
  stake: GameStake;
  reason: string;
} | null;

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
  pausedMoveTimeRemaining?: number;
  turnExpiresAt?: number;
  waitTimeout?: NodeJS.Timeout | null;
  currentTimeoutId?: string | null;
  stake: GameStake;
  activePenaltyCount: number;
  rules: 'JOKERS' | 'CLASSIC';
  gameType: 'NORMAL' | 'TOURNAMENT';
  actions: ActionCardType[];
  gameOverState?: GameOverState;
  lastActionAt?: number;
  tournamentId?: string;
  pendingRequestId?: string;
  tournament?: {
    id: string;
    name: string;
    type: string;
    currentLevel: number | null;
    stake: GameStake;
    matchFormat: number;
    grandPrize: number;
    status: string;
    levelNames: string[];
  };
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
  ws: WebSocket & { _id: string };
  username: string;
  avatar: number;
  balance: number;
  stake: GameStake;
  lastActivity?: number;
  _id: string;
  inGameWith?: string;
  isAI?: boolean;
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
  activePenaltyCount: number;
}

// {
//   requestId,
//   user,
//   opponent,
//   stake,
//   expiresAt: Date.now() + 10000,
// }

export interface RequestData {
  requestId?: string;
  user: PlayerInfo;
  opponent: PlayerInfo;
  stake?: GameStake;
  expiresAt?: number;
  tournamentId?: string;
  accepted?: boolean;
  level?: number;
  skipBalanceCheck: boolean;
  gameType: 'NORMAL' | 'TOURNAMENT' | string;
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
  gameId?: string;
}

export interface HandleIdentifyProps {
  ws: (WebSocket & { _id: string }) | any;
  data: IdentifyData;
}

export interface ExtendedWebSocket extends WebSocket {
  isAlive?: boolean;
  pongTimeout?: NodeJS.Timeout; // Add this for custom ping/pong timeout handling
  _id?: string; // Optional: store user ID directly on WebSocket
  lastPingTime?: number; // Optional: track when last ping was sent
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

export enum NextActionType {
  INVALID_MOVE = 'INVALID_MOVE',
  PLAY_CARD = 'PLAY_CARD',
  CHOOSE_SUIT = 'CHOOSE_SUIT',
  SKIP_TURN = 'SKIP_TURN',
  END_TURN = 'END_TURN',
  REDUCE_PENALTY = 'REDUCE_PENALTY',
  TRANSFER_PENALTY = 'TRANSFER_PENALTY',
}

export enum Suit {
  Hearts = 'H',
  Diamonds = 'D',
  Clubs = 'C',
  Spades = 'S',
  Red = 'R',
  Black = 'B',
}

export interface NextActionResult {
  valid: boolean;
  type: NextActionType;
  nextPlayerPenaltyCount: number;
  currentPenaltyCount: number;
  message: string;
  allowSuitChoice?: boolean;
  penaltyCards?: number;
  skipTurns?: number;
  drawCards?: number;
}

export interface MoveValidationParams {
  prevCard?: CardType;
  playedCard: CardType;
  isPenaltyActive?: boolean;
  selectedSuit?: Suit | null;
  currentPenaltyCount?: number;
  nextPlayerPenaltyCount?: number;
}

export interface GameRules {
  skipCards: number[];
  penaltyCards: number[];
  cuttingCards: number[];
  masterCards: number[];
  controlSuits: Suit[];
  complexityThresholds: {
    highHandSize: number;
    veryHighHandSize: number;
    lowHandSize: number;
  };
  validateMove: (
    gameState: GameState,
    playerId: string,
    cards: MoveAction[],
    newSuit?: Suit,
    activePenaltyCount?: number,
  ) => { isValid: boolean; error?: string };
  getNextAction: (params: {
    prevCard: CardType;
    playedCard: CardType;
    isPenaltyActive: boolean;
    selectedSuit?: Suit;
    currentPenaltyCount: number;
    nextPlayerPenaltyCount: number;
  }) => {
    valid: boolean;
    action?: string;
    type?: string;
    nextPlayerPenaltyCount?: number;
    currentPenaltyCount?: number;
    message?: string;
  };
}

export interface AIDecision {
  cards?: MoveAction[];
  newSuit?: Suit;
  activePenaltyCount?: number;
  drawCount?: number;
  decisionSummary?: DecisionSummary;
}

export interface DecisionSummary {
  gamePhase: string;
  opponentThreat: string;
  chosenStrategy: string;
  alternativesConsidered: number;
  lookAheadDepth: number;
  riskAssessment: string;
  finishingPotential: string;
  drawStrategy?: string;
  skipComboUsed?: boolean;
}

export interface GamePhase {
  phase: 'EARLY' | 'MID' | 'LATE' | 'ENDGAME';
  totalCardsPlayed: number;
  deckRemaining: number;
  reshuffleCount: number;
}

export interface OpponentModel {
  cardCount: number;
  playedHighValue: boolean;
  requestedSuits: Suit[];
  passivePlays: number;
  likelyHasCuttingCard: boolean;
  likelyHasMasterCard: boolean;
  aboutToWin: boolean;
  exhaustedSuits: Suit[];
  likelyHasSuits: Suit[];
  estimatedHandValue: number;
  recentPenaltyPlays: number;
}

export interface SimulationResult {
  finalHandSize: number;
  finalHandValue: number;
  opponentPenalty: number;
  winProbability: number;
  riskLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  vulnerabilityScore: number;
}

export interface CardEvaluation {
  card: CardType;
  score: number;
  isControl: boolean;
  isHighValue: boolean;
  isCuttingCard: boolean;
  priority: number;
  strategicValue: number;
  simulationResult: SimulationResult;
  penaltyRisk: number;
  finishingPotential: number;
}

export interface DrawExpectation {
  expectedSuits: Suit[];
  expectedValues: number[];
  playabilityScore: number;
  immediatePlayChance: number;
  strategicValue: number;
}

export interface Card {
  v: number;
  s: string;
}

export interface ActionCard {
  type: 'PLAY' | 'DRAW';
  v: number;
  s: string;
  count?: number;
}

export interface AIMove {
  cards: ActionCard[];
  newSuit?: string;
  reasoning: string;
  confidence: number;
  expectedOutcome: NextActionType;
}

export interface PingMessage {
  type: 'PING';
  timestamp: number;
  connectionQuality?: 'good' | 'poor';
  adaptiveTimeout?: number;
}

export interface PongMessage {
  type: 'PONG';
  timestamp: number;
  originalTimestamp?: number;
}

export interface ConnectivityCheckMessage {
  type: 'CONNECTIVITY_CHECK';
  timestamp: number;
  message: string;
}

export interface ConnectionQualityUpdateMessage {
  type: 'CONNECTION_QUALITY_UPDATE';
  quality: 'good' | 'poor';
  averageResponseTime: number;
  suggestion?: string;
}
