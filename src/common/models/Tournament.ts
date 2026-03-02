// @ts-nocheck
import mongoose from 'mongoose';
import { 
  findStakeConfig, 
  findPrizeTier, 
  AVAILABLE_PRIZE_AMOUNTS 
} from '../constants/prizeConfig';

const levelNameOptions = [
  'Level 1',
  'Level 2',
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
    name: { type: String, default: 'Battle' },
    rules: {
      type: String,
      enum: ['JOKERS', 'CLASSIC', 'BOTH'], // ✅ UPDATED: Added 'BOTH' to the enum
      default: 'JOKERS',
      required: true,
    },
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
    // REFACTORED: Levels is now a list of objects
    levels: {
      type: [
        {
          name: { type: String, required: true },
          coins: { type: Number, default: 0, min: 0 },
          points: { type: Number, default: 0, min: 0 }
        }
      ],
      // ✅ UPDATED: Now defaults to exactly 1 level named "Level 1"
      default: function() {
        return [{
          name: 'Level 1',
          coins: 0,
          points: 0
        }];
      },
      validate: [
        (val: any[]) => val.length >= 1 && val.length <= levelNameOptions.length,
        `Levels must be between 1 and ${levelNameOptions.length}`
      ]
    },
    matchFormat: {
      type: Number,
      enum: [1, 3, 5, 7, 9, 11, 13, 15, 17, 19, 21],
      default: 3,
      required: true,
    },
    // Stores the "Total Prize Amount" (Grand Prize for the winner)
    grandPrize: {
      type: { type: String, enum: ['coins', 'points', 'item'], required: true },
      value: { 
        type: Number, 
        required: true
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

// Helper virtual to get the numeric count of levels (for backward compatibility)
tournamentSchema.virtual('levelCount').get(function() {
  return this.levels ? this.levels.length : 0;
});

// --- 🔧 FIX: Pre-validate hook to ensure levels always has proper defaults ---
tournamentSchema.pre('validate', function (next) {
  // ✅ Ensure levels exists and has proper structure BEFORE validation runs
  if (!this.levels || this.levels.length === 0 || !this.levels[0].name) {
    this.levels = [{
      name: 'Level 1',
      coins: this.grandPrize?.value || this.grandPrize?.coins,
      points: this.grandPrize?.points || 0
    }];
  }
  
  // ✅ If this is a single-level tournament (Level 1 only), populate with grandPrize values
  if (this.levels.length === 1 && this.levels[0].name === 'Level 1' && this.grandPrize?.value) {
    this.levels[0].coins = this.grandPrize.value;
    this.levels[0].points = this.grandPrize.points || 0;
  }
  
  next();
});

// --- 3. STAKE & PRIZE CONFIGURATION ---
tournamentSchema.pre('validate', function (next) {
  if (this.grandPrize?.value) {
    let totalPrizeValue = this.grandPrize.value;
    let baseValue = totalPrizeValue / TOURNAMENT_PRIZE_MULTIPLIER;
    const format = this.matchFormat;

    // --- SMART CORRECTION START ---
    if (!findPrizeTier(baseValue) && findPrizeTier(totalPrizeValue)) {
      totalPrizeValue = totalPrizeValue * TOURNAMENT_PRIZE_MULTIPLIER;
      this.grandPrize.value = totalPrizeValue;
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
    
    // ✅ NEW: Update Level 1 with grandPrize values after stake config is set
    if (this.levels.length === 1 && this.levels[0].name === 'Level 1') {
      this.levels[0].coins = this.grandPrize.value;
      this.levels[0].points = this.grandPrize.points;
    }
  }
  next();
});

// --- 4. INVITE CODES ---
async function generateInvitationCode(numLevels: number, TournamentModel: mongoose.Model<any>) {
  const prefix = numLevels === 1 ? 'B' : 'T'; 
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
  if (this.type === 'private' && !this.invitationCode) {
    const code = await generateInvitationCode(this.levels.length, this.constructor as mongoose.Model<any>);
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