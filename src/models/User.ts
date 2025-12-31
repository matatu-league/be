// models/User.ts
import mongoose, { InferSchemaType } from 'mongoose';

const ThemeSchema = new mongoose.Schema({
  id: { type: String, required: true },
  name: { type: String, required: true },
  purchased: { type: Boolean, default: false },
  active: { type: Boolean, default: false },
  price: { type: Number, default: 0 },
});

// Active Bonus Schema
const ActiveBonusSchema = new mongoose.Schema({
  amount: { type: Number, required: true },
  expiresAt: { type: Date, required: true },
  claimedAt: { type: Date, default: null },
  status: { 
    type: String, 
    enum: ['pending', 'claimed', 'expired'], 
    default: 'pending' 
  },
  sentAt: { type: Date, default: Date.now },
});

// Default themes configuration
const DEFAULT_THEMES = [
  { id: 'default', name: 'Default', price: 0, purchased: true, active: true },
  {
    id: 'blue_basic',
    name: 'Blue Basic',
    price: 500,
    purchased: true,
    active: false,
  },
  {
    id: 'black_basic',
    name: 'Black Basic',
    price: 1000,
    purchased: false,
    active: false,
  },
  {
    id: 'red_drago',
    name: 'Red Drago',
    price: 6000,
    purchased: false,
    active: false,
  },
  {
    id: 'blue_drago',
    name: 'Blue Drago',
    price: 5000,
    purchased: false,
    active: false,
  },
  {
    id: 'batman',
    name: 'Batman',
    price: 10000,
    purchased: false,
    active: false,
  },
];

const userSchema = new mongoose.Schema(
  {
    accountId: { type: Number, required: true, unique: true },
    username: { type: String, required: true, unique: true },
    email: { type: String, default: '' },
    country: { type: String, default: '' },
    photoURL: { type: String, default: null },
    balance: { type: Number, default: 0 },
    position: { type: Number, default: 0 },
    points: { type: Number, default: 0 },
    gamesPlayed: { type: Number, default: 0 },
    gamesWon: { type: Number, default: 0 },
    winRate: { type: Number, default: 0 },
    lastPlayed: { type: Date, default: null },
    avatar: { type: Number },
    phoneNumber: { type: String },
    fcmToken: { type: String, default: '' },
    deviceId: { type: String, default: '' },
    lastBonusTime: { type: Date, default: Date.now },
    rank: { type: Object },
    isAI: { type: Boolean, default: false },
    nextBonusIn: { type: Number, default: null },
    lastStartedGame: { type: Number, default: null },
    isBlocked: { type: Boolean, default: false },
    blockReason: { type: String, default: '' },
    activeBonus: { 
      type: ActiveBonusSchema, 
      default: null 
    },
    themes: {
      type: [ThemeSchema],
      default: DEFAULT_THEMES,
    },
    tournamentProgress: [
      {
        tournamentId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'Tournament',
        },
        currentLevel: { type: Number, default: 1 },
        levels: [
          {
            level: { type: Number, required: true }, // numeric index
            stageName: { type: String, required: true }, // e.g. "Quarter Finals"
            opponent: {
              userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
              username: { type: String },
              avatar: { type: Number },
            },
            scores: {
              type: mongoose.Schema.Types.Mixed, // Plain object for scores
              default: {},
            },
            status: {
              type: String,
              enum: ['pending', 'in_progress', 'completed', 'abandoned'],
              default: 'pending',
            },
          },
        ],
        opponentsPlayed: [
          { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        ],
        status: {
          type: String,
          enum: ['active', 'eliminated', 'completed'],
          default: 'active',
        },
        lastUpdated: { type: Date, default: Date.now },
      },
    ],
  },
  {
    timestamps: true, // ✅ Adds createdAt and updatedAt automatically
    // collection: 'User' // <--- Uncomment this ONLY if your actual DB collection is singular "User"
  },
);

// ✅ UPDATED: Manually add _id back to the type because we removed it from the schema definition
export type UserType = InferSchemaType<typeof userSchema> & { _id: mongoose.Types.ObjectId };

// ✅ UPDATED: Added .toString() because _id is now an Object
export function determineStartingPlayer(
  user: UserType,
  opponent: UserType,
): string {
  // ✅ FIX: Use 0 instead of Date.now(). 
  // If undefined, treat it as if they played in 1970 (priority to start).
  const userLastStart = user.lastStartedGame || 0;
  const opponentLastStart = opponent.lastStartedGame || 0;

  // The player with the SMALLER timestamp (played longer ago) should start
  const startingPlayer =
    userLastStart <= opponentLastStart ? user._id : opponent._id;
    
  return startingPlayer.toString();
}

// Export default themes for use elsewhere if needed
export { DEFAULT_THEMES };

export default mongoose.model('User', userSchema);