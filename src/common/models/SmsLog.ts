import mongoose, { InferSchemaType } from 'mongoose';

const smsLogSchema = new mongoose.Schema({
  userId: { 
    type: mongoose.Schema.Types.ObjectId, 
    ref: 'User', 
    required: true 
  },
  phoneNumber: { 
    type: String, 
    required: true 
  },
  templateName: { 
    type: String, 
    required: true 
  },
  content: { 
    type: String, 
    required: true 
  },
  status: { 
    type: String, 
    enum: ['sent', 'failed'], 
    required: true 
  },
  sentAt: { 
    type: Date, 
    default: Date.now 
  },
  // Conversion Tracking
  converted: { 
    type: Boolean, 
    default: false 
  },
  convertedAt: { 
    type: Date, 
    default: null 
  }
}, { timestamps: true });

// Index for fast cron querying
smsLogSchema.index({ userId: 1, status: 1 });
smsLogSchema.index({ converted: 1 });

export type SmsLogType = InferSchemaType<typeof smsLogSchema> & { _id: mongoose.Types.ObjectId };

export const SmsLogSchema = smsLogSchema;
export default mongoose.model('SmsLog', smsLogSchema);