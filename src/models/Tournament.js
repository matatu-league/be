import mongoose from 'mongoose';

const levelNameOptions = [
  'Stage 1', 'Stage 2', 'Round of 32', 'Round of 16', 'Quarter Finals', 'Semi Finals', 'Finals'
];

const tournamentSchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true },
  type: { type: String, enum: ['public', 'private'], default: 'public' },
  creatorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // required only for private
  allowedUsers: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], // only for private
  levels: { 
    type: Number, 
    default: 7,
    min: 1,
    max: levelNameOptions.length 
  },
  levelNames: {
    type: [String],
    default: function() {
      // Return the first 'levels' number of level names, or all if levels > available names
      const numLevels = this.levels || 7;
      return levelNameOptions.slice(0, numLevels);
    }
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
  entryFee: {
    type: Number,
    required: true,
    default: 1000,
    min: 0, // prevent negative values
  },
  status: {
    type: String,
    enum: ['active', 'completed', 'upcoming'],
    default: 'active',
  },
});

// Pre-save middleware to ensure levelNames array matches the levels count
tournamentSchema.pre('save', function(next) {
  if (this.isModified('levels') || this.isNew) {
    const numLevels = this.levels;
    this.levelNames = levelNameOptions.slice(0, numLevels);
  }
  next();
});

export default mongoose.model('Tournament', tournamentSchema);
export { levelNameOptions };