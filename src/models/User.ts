// models/User.ts
import mongoose, { InferSchemaType } from 'mongoose';

const userSchema = new mongoose.Schema({
  uid: { type: String, required: true, unique: true },
  accountId: { type: Number, required: true, unique: true },
  username: { type: String, default: '' },
  email: { type: String, default: '' },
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
  lives: { type: Number, default: 0 },
  lastBonusTime: { type: Date, default: Date.now },
  rank: { type: Object },
  isAI: { type: Boolean, default: false },
  nextBonusIn: { type: Number, default: null },
  lastStartedGame: { type: Number, default: null },
  tournamentProgress: [
    {
      tournamentId: { type: mongoose.Schema.Types.ObjectId, ref: "Tournament" },
      currentLevel: { type: Number, default: 1 },
      levels: [
        {
          level: { type: Number, required: true },         // numeric index
          stageName: { type: String, required: true },     // e.g. "Quarter Finals"
          opponent: { 
            userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
            username: { type: String },
            avatar: { type: Number }
          },
          scores: {
            type: mongoose.Schema.Types.Mixed, // Plain object for scores
            default: {}
          },
          status: { 
            type: String, 
            enum: ["pending", "in_progress", "completed", "abandoned"], 
            default: "pending" 
          },
        }
      ],
      opponentsPlayed: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
      status: { type: String, enum: ["active", "eliminated", "completed"], default: "active" },
      lastUpdated: { type: Date, default: Date.now }
    }
  ]
});

// ✅ Infer the type
export type UserType = InferSchemaType<typeof userSchema>;

// ✅ Use the type in your function
export function determineStartingPlayer(
  user: UserType,
  opponent: UserType,
): string {
  const userLastStart = user.lastStartedGame || 0;
  const opponentLastStart = opponent.lastStartedGame || 0;

  const startingPlayer =
    userLastStart <= opponentLastStart ? user.uid : opponent.uid;

  console.log(`🎮 Turn decision:`, {
    user: user.username,
    userLastStart: userLastStart
      ? new Date(userLastStart).toLocaleString()
      : 'Never',
    opponent: opponent.username,
    opponentLastStart: opponentLastStart
      ? new Date(opponentLastStart).toLocaleString()
      : 'Never',
    startingPlayer:
      startingPlayer === user.uid ? user.username : opponent.username,
  });

  return startingPlayer;
}

export default mongoose.model('User', userSchema);
