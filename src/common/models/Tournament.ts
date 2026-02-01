import mongoose from 'mongoose';
import { 
  findStakeConfig, 
  findPrizeTier, 
  AVAILABLE_PRIZE_AMOUNTS 
} from '../constants/prizeConfig';

const levelNameOptions = [
  'Stage 1',
  'Stage 2',
  'Round of 32',
  'Round of 16',
  'Quarter Finals',
  'Semi Finals',
  'Finals',
];

// ⚡️ Fixed Multiplier
const TOURNAMENT_PRIZE_MULTIPLIER = 2;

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
    // Stores the "Total Prize Amount"
    grandPrize: {
      type: { type: String, enum: ['coins', 'points', 'item'], required: true },
      value: { 
        type: Number, 
        required: true
        // Removed inline validation here to handle "smart correction" in pre-validate hook
        // This prevents the schema from rejecting '1000' before we can fix it to '2000'
      },
      points: { type: Number, default: 0 } 
    },
    stake: {
      charge: { type: Number, min: 0 },
      amount: { type: Number, min: 0 },
      points: { type: Number, min: 0 },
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
    toJSON: { virtuals: true }, 
    toObject: { virtuals: true }
  },
);

// --- 1. INPUT HANDLER (Virtual Setter) ---
// Takes Base Amount (e.g. 1000) -> Sets Grand Prize to Multiplied Amount (2000)
tournamentSchema.virtual('amount')
  .set(function(value: number) {
    this.grandPrize = {
      type: 'coins', 
      value: value * TOURNAMENT_PRIZE_MULTIPLIER, 
      points: 0 
    };
  });

// --- 2. TOTAL PRIZE OUTPUT (Virtual Getter) ---
tournamentSchema.virtual('totalPrize').get(function() {
  if (!this.grandPrize?.value) return { amount: 0, points: 0 };
  
  return {
    amount: this.grandPrize.value,
    points: this.grandPrize.points || 0
  };
});

// --- 3. STAKE & PRIZE CONFIGURATION ---
tournamentSchema.pre('validate', function (next) {
  if (this.grandPrize?.value) {
    let totalPrizeValue = this.grandPrize.value;
    let baseValue = totalPrizeValue / TOURNAMENT_PRIZE_MULTIPLIER;
    const format = this.matchFormat;

    // --- SMART CORRECTION START ---
    // If the calculated base (e.g. 500) is invalid, BUT the raw value (e.g. 1000) IS valid...
    // It implies the caller passed the Base Amount directly into the value field without multiplying.
    if (!findPrizeTier(baseValue) && findPrizeTier(totalPrizeValue)) {
      // Auto-correct: Apply the multiplier now
      totalPrizeValue = totalPrizeValue * TOURNAMENT_PRIZE_MULTIPLIER;
      this.grandPrize.value = totalPrizeValue;
      // Recalculate base
      baseValue = totalPrizeValue / TOURNAMENT_PRIZE_MULTIPLIER;
    }
    // --- SMART CORRECTION END ---

    const stakeConfig = findStakeConfig(baseValue, format);
    
    if (!stakeConfig) {
      return next(
        new Error(
          `No stake configuration found for prize tier ${baseValue} (Total: ${totalPrizeValue}) and ${format} games format. Available Tiers: ${AVAILABLE_PRIZE_AMOUNTS.join(', ')}`
        )
      );
    }

    if (!this.stake || !this.stake.charge) {
      this.stake = {
        charge: stakeConfig.charge,
        amount: baseValue, 
        points: stakeConfig.points,
      };
    }

    this.grandPrize.points = stakeConfig.points;
  }
  next();
});

// --- 4. INVITE CODES ---
async function generateInvitationCode(levels: number, TournamentModel: mongoose.Model<any>) {
  const prefix = levels === 1 ? 'B' : 'T'; 
  const friendlyCodes = [];
  for (let i = 1; i <= 9; i++) friendlyCodes.push(`${prefix}${i}00`); 
  
  for (const code of friendlyCodes) {
    if (!await TournamentModel.findOne({ invitationCode: code })) return code;
  }
  
  for (let num = 100; num <= 999; num++) {
    const code = `${prefix}${num}`;
    if (!await TournamentModel.findOne({ invitationCode: code })) return code;
  }
  
  for (let num = 1000; num <= 9999; num++) {
    const code = `${prefix}${num}`;
    if (!await TournamentModel.findOne({ invitationCode: code })) return code;
  }
  return null;
}

tournamentSchema.pre('save', async function (next) {
  if (this.isModified('levels') || this.isNew) {
    this.levelNames = levelNameOptions.slice(0, this.levels);
  }

  if (this.type === 'private' && !this.invitationCode) {
    const code = await generateInvitationCode(this.levels, this.constructor as mongoose.Model<any>);
    if (!code) return next(new Error('Failed to generate unique invitation code'));
    this.invitationCode = code;
  }
  next();
});

tournamentSchema.statics.findByInvitationCode = function (code: string) {
  return this.findOne({ invitationCode: code.toUpperCase() });
};

export default mongoose.model('Tournament', tournamentSchema);
export { levelNameOptions };