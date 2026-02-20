import mongoose from 'mongoose';

const blockedNameSchema = new mongoose.Schema(
  {
    name: { 
      type: String, 
      required: true, 
      trim: true,
      unique: true 
    },
    reason: { 
      type: String, 
      default: 'Security violation' 
    },
    riskLevel: {
      type: String,
      enum: ['HIGH', 'MEDIUM', 'LOW'],
      default: 'HIGH'
    },
    addedBy: { type: String }, // Optional: Admin ID who added this
  },
  { timestamps: true }
);

// Create an index for faster lookups (case-insensitive usually handled by query, but good to have)
blockedNameSchema.index({ name: 1 });

export default mongoose.model('BlockedName', blockedNameSchema);