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
    name: { type: String, required: true, unique: true },
    type: { type: String, enum: ['public', 'private'], default: 'public' },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
    }, // required only for private
    allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // only for private

    // NEW FIELD: Invitation code for private tournaments/battles
    invitationCode: {
      type: String,
      unique: true,
      sparse: true, // allows null values while keeping unique constraint
      index: true,
      uppercase: true, // automatically convert to uppercase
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
      charge: {
        type: Number,
        required: true,
        min: 0,
      },
      amount: {
        type: Number,
        required: true,
        min: 0,
      },
      points: {
        type: Number,
        required: true,
        min: 0,
      },
    },
    status: {
      type: String,
      enum: ['active', 'completed', 'upcoming'],
      default: 'active',
    },

    // Track players participating in the tournament/battle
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

// Generate unique invitation code with sequential fallback
async function generateInvitationCode(levels) {
  const prefix = levels === 1 ? 'B' : 'T'; // B for Battle, T for Tournament
  const Tournament = mongoose.model('Tournament');

  // Try user-friendly sequential codes first (100, 200, 300, etc.)
  const friendlyCodes = [];
  for (let i = 1; i <= 9; i++) {
    friendlyCodes.push(`${prefix}${i}00`); // B100, B200, B300, etc.
  }

  // Check friendly codes
  for (const code of friendlyCodes) {
    const exists = await Tournament.findOne({ invitationCode: code });
    if (!exists) {
      return code;
    }
  }

  // If friendly codes are taken, try sequential numbers starting from 100
  for (let num = 100; num <= 999; num++) {
    const code = `${prefix}${num}`;
    const exists = await Tournament.findOne({ invitationCode: code });
    if (!exists) {
      return code;
    }
  }

  // If all 3-digit codes exhausted, use 4-digit codes
  for (let num = 1000; num <= 9999; num++) {
    const code = `${prefix}${num}`;
    const exists = await Tournament.findOne({ invitationCode: code });
    if (!exists) {
      return code;
    }
  }

  return null; // All codes exhausted
}

// Pre-save middleware
tournamentSchema.pre('save', async function (next) {
  // Update levelNames if levels changed
  if (this.isModified('levels') || this.isNew) {
    const numLevels = this.levels;
    this.levelNames = levelNameOptions.slice(0, numLevels);
  }

  // Generate invitation code for private tournaments/battles
  if (this.type === 'private' && !this.invitationCode) {
    const code = await generateInvitationCode(this.levels);

    if (!code) {
      return next(
        new Error(
          'Failed to generate unique invitation code - all codes exhausted',
        ),
      );
    }

    this.invitationCode = code;
  }

  next();
});

// Static method to find by invitation code
tournamentSchema.statics.findByInvitationCode = function (code) {
  return this.findOne({ invitationCode: code.toUpperCase() });
};

export default mongoose.model('Tournament', tournamentSchema);
export { levelNameOptions };
