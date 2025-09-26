import mongoose from 'mongoose';

const tournamentSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  type: { type: String, enum: ['public', 'private'], default: 'public' },
  creatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // required only for private
  allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // only for private
  levels: { type: Number, default: 7 },
  grandPrize: {
    type: { type: String, enum: ['coins', 'points', 'item'], required: true },
    value: { type: Number, required: true },
  },
  status: {
    type: String,
    enum: ['active', 'completed', 'upcoming'],
    default: 'active',
  },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});

export default mongoose.model('Tournament', tournamentSchema);
