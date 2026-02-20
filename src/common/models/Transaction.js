import mongoose from 'mongoose';

const transactionSchema = new mongoose.Schema(
  {
    transactionId: { type: String, required: true, unique: true },
    userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Normalized to ObjectId if possible
    msisdn: { type: String, required: true, index: true }, // Added index for fast history lookups
    amount: { type: Number, required: true },
    currency: { type: String, default: 'UGX' },
    provider: { type: String },
    charge: { type: Number, default: 0 },

    status: {
      type: String,
      enum: ['PENDING', 'SUCCESS', 'FAILED'],
      default: 'PENDING',
    },
    type: {
      type: String,
      enum: ['BUY', 'WITHDRAWAL', 'TRANSFER', 'THEME_PURCHASE'],
      default: 'BUY',
    },
    meta: {
      type: mongoose.Schema.Types.Mixed,
    },
    description: { type: String },
    // Store the resolved name from the provider for audit purposes
    recipientName: { type: String },
  },
  { timestamps: true },
);

export default mongoose.model('Transaction', transactionSchema);