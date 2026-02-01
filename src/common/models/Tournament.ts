import mongoose from 'mongoose';
import { 
  findStakeConfig, 
  findPrizeTier, // Import this to access the multiplier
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
    // Stores the "Tier Amount" (e.g., 2000) to maintain valid relation to config
    grandPrize: {
      type: { type: String, enum: ['coins', 'points', 'item'], required: true },
      value: { 
        type: Number, 
        required: true,
        validate: {
          validator: function(v: number) {
            return AVAILABLE_PRIZE_AMOUNTS.includes(v);
          },
          message: (props: any) => `${props.value} is not a valid prize tier. Available: ${AVAILABLE_PRIZE_AMOUNTS.join(', ')}`
        }
      },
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
// Takes { "amount": 2000 } and sets it as the Base Tier
tournamentSchema.virtual('amount')
  .set(function(value: number) {
    this.grandPrize = {
      type: 'coins', 
      value: value // Stores 2000
    };
  });

// --- 2. TOTAL PRIZE OUTPUT (Virtual Getter) ---
// Calculates 2000 * 2 = 4000 dynamically based on Config
tournamentSchema.virtual('totalPrize').get(function() {
  if (!this.grandPrize?.value) return 0;
  
  const tier = findPrizeTier(this.grandPrize.value);
  const multiplier = tier?.multiplier || 1;
  
  return this.grandPrize.value * multiplier;
});

// --- 3. STAKE CONFIGURATION ---
tournamentSchema.pre('validate', function (next) {
  // Logic: Use the Base Value (2000) to find the correct Config
  if (this.grandPrize?.value && (!this.stake || !this.stake.charge)) {
    const prizeValue = this.grandPrize.value;
    const format = this.matchFormat;

    const stakeConfig = findStakeConfig(prizeValue, format);
    
    if (!stakeConfig) {
      return next(
        new Error(
          `No stake configuration found for prize tier ${prizeValue} and ${format} games format`
        )
      );
    }

    this.stake = {
      charge: stakeConfig.charge,
      amount: prizeValue, // Entry fee usually matches the Tier Base
      points: stakeConfig.points,
    };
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