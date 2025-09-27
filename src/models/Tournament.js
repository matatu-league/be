import mongoose from 'mongoose';

const tournamentSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  type: { type: String, enum: ['public', 'private'], default: 'public' },
  creatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // required only for private
  allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // only for private
  levels: { type: Number, default: 7 },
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
  entryFee: {
    // 🔑 New field
    type: Number,
    required: true,
    default: 100,
    min: 0, // prevent negative values
  },
  status: {
    type: String,
    enum: ['active', 'completed', 'upcoming'],
    default: 'active',
  },
});

export default mongoose.model('Tournament', tournamentSchema);
