import mongoose, { InferSchemaType } from 'mongoose';

const referralSchema = new mongoose.Schema(
  {
    referrerAccountId: { type: Number, required: true }, // who invited
    referredAccountId: { type: Number, required: true, unique: true }, // who joined
    rewardGiven: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
    },
    ipAddress: { type: String, default: '' },
    deviceId: { type: String, default: '' },
  },
  { timestamps: true },
);

export type ReferralType = InferSchemaType<typeof referralSchema>;

export default mongoose.model('Referral', referralSchema);
