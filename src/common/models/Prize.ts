import mongoose, { InferSchemaType } from 'mongoose';

// Schema for Ranking/Tournament Rewards
const rewardItemSchema = new mongoose.Schema({
  range: {
    type: String, // e.g., "1", "2-3"
    required: true,
  },
  coins: {
    type: Number,
    default: 0,
  },
  points: {
    type: Number,
    default: 0,
  },
});

// Schema for Game Betting Levels
const rewardsListItemSchema = new mongoose.Schema({
  amount: {
    type: Number,
    required: true,
  },
  charge: {
    type: Number,
    required: true,
  },
  points: {
    type: Number,
    required: true,
  },
  name: {
    type: String,
    required: true,
  },
});

// NEW: Schema for Daily Login Bonus Days (1-7)
const dailyBonusItemSchema = new mongoose.Schema({
  day: { type: Number, required: true }, // e.g., 1, 2, 3...
  coins: { type: Number, default: 0 },
  points: { type: Number, default: 0 },
});

const prizeSchema = new mongoose.Schema(
  {
    rewards: {
      type: [rewardItemSchema],
      default: [
        { range: '1', coins: 50000, points: 0 },
        { range: '2', coins: 25000, points: 0 },
        { range: '3', coins: 15000, points: 0 },
        { range: '4-10', coins: 10000, points: 0 },
        { range: '11-20', coins: 1000, points: 50 },
      ],
    },
    levels: {
      type: [rewardsListItemSchema],
      default: [
        { amount: 25, charge: 0, points: 5, name: 'LOSER_PAY' },
        { amount: 50, charge: 0, points: 10, name: 'LOSER_PAY' },
        { amount: 100, charge: 0, points: 20, name: 'LOSER_PAY' },
        { amount: 200, charge: 0, points: 50, name: 'ALL_PAY' },
        { amount: 500, charge: 25, points: 2, name: 'ALL_PAY' },
        { amount: 1000, charge: 100, points: 5, name: 'ALL_PAY' },
      ],
    },
    // Configuration for the 7-day Login Bonus Cycle
    dailyLoginRewards: {
      type: [dailyBonusItemSchema],
      default: [
			{"day": 1, "coins": 0, "points": 20},
			{"day": 2, "coins": 200, "points": 0},
			{"day": 3, "coins": 0, "points": 30},
			{"day": 4, "coins": 700, "points": 0},
			{"day": 5, "coins": 0, "points": 50},
			{"day": 6, "coins": 0, "points": 100},
			{"day": 7, "coins": 1000, "points": 100}
		],
    },
  },
  { timestamps: true },
);

export type PrizeType = InferSchemaType<typeof prizeSchema>;

export default mongoose.model('Prize', prizeSchema);