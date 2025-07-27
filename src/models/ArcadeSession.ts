import mongoose, { Schema, InferSchemaType } from 'mongoose';

const arcadeSessionSchema = new Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  currentLevel: { type: Number, default: 1 },
  roundsPlayed: { type: Number, default: 0 },
  roundsWon: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  hasClaimed: { type: Boolean, default: false },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
});

export type ArcadeSessionType = InferSchemaType<typeof arcadeSessionSchema>;

export default mongoose.model('ArcadeSession', arcadeSessionSchema);
