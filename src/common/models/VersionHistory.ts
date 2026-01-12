import mongoose from 'mongoose';

const versionHistorySchema = new mongoose.Schema({
  version: {
    type: String,
    required: true
  },
  releaseNotes: {
    type: String,
    required: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

// ✅ UPDATED: Model name changed to 'AppVersion'
export default mongoose.model('AppVersion', versionHistorySchema);