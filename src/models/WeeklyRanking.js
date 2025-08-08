// WeeklyRanking Model
import mongoose from 'mongoose';

const weeklyRankingSchema = new mongoose.Schema({
  weekStart: { type: Date, required: true }, // Start of the week
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  points: { type: Number, default: 0 },
  position: { type: Number, default: 0 },
  username: { type: String, required: true }, // Denormalized for performance
}, {
  timestamps: true // Add createdAt and updatedAt
});

// Ensure unique user per week
weeklyRankingSchema.index({ weekStart: 1, userId: 1 }, { unique: true });
// Index for position-based queries
weeklyRankingSchema.index({ weekStart: 1, position: 1 });
// Index for user-specific queries across weeks
weeklyRankingSchema.index({ userId: 1, weekStart: -1 });

export default mongoose.model('WeeklyRanking', weeklyRankingSchema);