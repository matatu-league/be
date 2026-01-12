// src/common/models/Tournament.ts
import mongoose from 'mongoose';

const levelNameOptions = [
  'Stage 1',
  'Stage 2',
  'Round of 32',
  'Round of 16',
  'Quarter Finals',
  'Semi Finals',
  'Finals',
];

const tournamentSchema = new mongoose.Schema(
  {
    type: { type: String, enum: ['public', 'private'], default: 'public' },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    },
    allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],

    invitationCode: {
      type: String,
      unique: true,
      sparse: true,
      index: true,
      uppercase: true,
    },

    levels: {
      type: Number,
      default: 7,
      min: 1,
      max: levelNameOptions.length,
    },
    levelNames: {
      type: [String],
      default: function () {
        const numLevels = this.levels || 7;
        return levelNameOptions.slice(0, numLevels);
      },
    },
    matchFormat: {
      type: Number,
      enum: [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21],
      default: 3,
      required: true,
    },
    grandPrize: {
      type: { type: String, enum: ['coins', 'points', 'item'], required: true },
      value: { type: Number, required: true },
    },
    stake: {
      charge: { type: Number, required: true, min: 0 },
      amount: { type: Number, required: true, min: 0 },
      points: { type: Number, required: true, min: 0 },
    },
    status: {
      type: String,
      enum: ['active', 'completed', 'upcoming'],
      default: 'active',
    },
    playersProgress: [
      {
        playerId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        currentLevel: { type: Number, default: 1 },
        opponentsPlayed: [
          { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        ],
        status: {
          type: String,
          enum: ['active', 'completed', 'eliminated'],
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

// ✅ FIXED: Now accepts the 'Model' as an argument
async function generateInvitationCode(levels, TournamentModel) {
  const prefix = levels === 1 ? 'B' : 'T'; 

  // Try user-friendly sequential codes first
  const friendlyCodes = [];
  for (let i = 1; i <= 9; i++) {
    friendlyCodes.push(`${prefix}${i}00`); 
  }

  for (const code of friendlyCodes) {
    // ✅ Use the passed Model
    const exists = await TournamentModel.findOne({ invitationCode: code });
    if (!exists) return code;
  }

  for (let num = 100; num <= 999; num++) {
    const code = `${prefix}${num}`;
    const exists = await TournamentModel.findOne({ invitationCode: code });
    if (!exists) return code;
  }

  for (let num = 1000; num <= 9999; num++) {
    const code = `${prefix}${num}`;
    const exists = await TournamentModel.findOne({ invitationCode: code });
    if (!exists) return code;
  }

  return null;
}

tournamentSchema.pre('save', async function (next) {
  if (this.isModified('levels') || this.isNew) {
    const numLevels = this.levels;
    this.levelNames = levelNameOptions.slice(0, numLevels);
  }

  if (this.type === 'private' && !this.invitationCode) {
    // ✅ FIXED: Pass 'this.constructor' (The specific Model for this DB)
    const code = await generateInvitationCode(this.levels, this.constructor);

    if (!code) {
      return next(
        new Error('Failed to generate unique invitation code - all codes exhausted'),
      );
    }
    this.invitationCode = code;
  }
  next();
});

tournamentSchema.statics.findByInvitationCode = function (code) {
  return this.findOne({ invitationCode: code.toUpperCase() });
};

// Export default to register schema side-effects
export default mongoose.model('Tournament', tournamentSchema);
export { levelNameOptions };