import mongoose, { InferSchemaType } from 'mongoose';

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

const userSchema = new mongoose.Schema(
  {
    accountId: { type: Number, required: true, unique: true },
    username: { type: String, required: true, unique: true },
    names: { type: String, required: false, unique: true },
    email: { type: String, default: '' },
    photoURL: { type: String, default: null },
    
    // Game Stats
    balance: { type: Number, default: 0 },
    position: { type: Number, default: 0 },
    points: { type: Number, default: 0 },
    gamesPlayed: { type: Number, default: 0 },
    gamesWon: { type: Number, default: 0 },
    winRate: { type: Number, default: 0 },
    lastPlayed: { type: Date, default: null },
    
    // Device & Auth
    avatar: { type: Number },
    phoneNumber: { type: String },
    deviceId: { type: String, default: '' },
    
    // Meta
    lastBonusTime: { type: Date, default: Date.now }, // Hourly/Periodic bonus
    
    // --- DAILY LOGIN BONUS ---
    dailyLoginBonus: {
      streak: { type: Number, default: 0 }, // Current consecutive days (e.g. 1, 2, 3...)
      lastClaimedAt: { type: Date, default: null }, // Used to check if streak should break or increment
    },
    // -------------------------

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

    // --- NEW THEME STRUCTURE ---
    // Instead of embedding the full object, we reference IDs
    activeThemeId: { 
      type: String, 
      default: 'default',
      ref: 'Theme' // Logical reference
    },
    ownedThemeIds: {
      type: [String],
      default: ['default'], // Users always own default
    },
    // ---------------------------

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
    timestamps: true,
  },
);

// Manually add _id back to the type
export type UserType = InferSchemaType<typeof userSchema> & { _id: mongoose.Types.ObjectId };

export function determineStartingPlayer(
  user: UserType,
  opponent: UserType,
): string {
  const userLastStart = user.lastStartedGame || 0;
  const opponentLastStart = opponent.lastStartedGame || 0;

  // The player with the SMALLER timestamp (played longer ago) should start
  const startingPlayer =
    userLastStart <= opponentLastStart ? user._id : opponent._id;
    
  return startingPlayer.toString();
}

// This registers the model 'User' with Mongoose automatically
export default mongoose.model('User', userSchema);