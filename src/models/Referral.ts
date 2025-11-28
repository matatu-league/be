// @ts-nocheck

import mongoose, { Schema, Document } from 'mongoose';

export interface IReferral extends Document {
  referrerId: mongoose.Types.ObjectId;
  referrerAccountId: number;
  phoneNumber: string;
  registered: boolean;
  registeredUserId?: mongoose.Types.ObjectId;
  addedCredit: number;
  status: 'pending' | 'waiting_for_deposit' | 'rejected' | 'rewarded';
  rejectionReason?: string;
  sourceOfReference: string;
  rewardAmount?: number;
  createdAt: Date;
  updatedAt: Date;
  registeredAt?: Date;
  rewardedAt?: Date;
}

const referralSchema = new Schema<IReferral>(
  {
    referrerId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    referrerAccountId: {
      type: Number,
      required: true,
      index: true,
    },
    phoneNumber: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    registered: {
      type: Boolean,
      default: false,
      index: true,
    },
    registeredUserId: {
      type: Schema.Types.ObjectId,
      ref: 'User',
    },
    addedCredit: {
      type: Number,
      default: 0,
    },
    status: {
      type: String,
      enum: ['pending', 'waiting_for_deposit', 'rejected', 'rewarded'],
      default: 'pending',
      index: true,
    },
    rejectionReason: {
      type: String,
      trim: true,
    },
    sourceOfReference: {
      type: String,
      required: true,
      trim: true,
      enum: ['sms', 'whatsapp', 'direct', 'social_media', 'other'],
      default: 'sms',
    },
    rewardAmount: {
      type: Number,
      default: 0,
    },
    deviceId: {
      type: String,
      default: '',
      trim: true,
      index: true,
    },
    registeredAt: {
      type: Date,
    },
    rewardedAt: {
      type: Date,
    },
    smsSent: { type: Boolean, default: false },
    smsError: { type: String, default: null },
  },
  {
    timestamps: true,
  },
);

// Compound index for faster queries
referralSchema.index({ referrerId: 1, status: 1 });
referralSchema.index({ phoneNumber: 1, referrerId: 1 }, { unique: true });

// Virtual for checking if referral is complete
referralSchema.virtual('isComplete').get(function () {
  return this.status === 'rewarded';
});

const Referral = mongoose.model<IReferral>('Referral', referralSchema);

export default Referral;
