import mongoose, { Schema, Document, Model } from 'mongoose';

export interface IAnnouncement extends Document {
  message: string;
  status: 'active' | 'inactive';
  duration?: number;
  isDismissable?: boolean;
  viewedBy: mongoose.Types.ObjectId[]; // Array of users who have seen this
  expiresAt?: Date; // Optional expiration date
  createdAt: Date;
  updatedAt: Date;
}

const AnnouncementSchema: Schema = new Schema(
  {
    message: {
      type: String,
      required: true,
      trim: true,
    },
    status: {
      type: String,
      enum: ['active', 'inactive'],
      default: 'active',
      index: true, 
    },
    duration: {
      type: Number,
      default: 0, 
    },
    isDismissable: {
      type: Boolean,
      default: false, 
    },
    viewedBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
      }
    ],
    expiresAt: {
      type: Date,
      index: true // Indexed to allow fast queries on non-expired announcements
    }
  },
  {
    timestamps: true, 
  }
);

// Prevent overwrite model error in hot-reloading environments
const Announcement: Model<IAnnouncement> = 
  mongoose.models.Announcement || mongoose.model<IAnnouncement>('Announcement', AnnouncementSchema);

export default Announcement;