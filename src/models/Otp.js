// models/Otp.js
import mongoose from 'mongoose';

const otpSchema = new mongoose.Schema({
  phoneNumber: {
    type: String,
    required: true,
    unique: true // One OTP per phone number at a time
  },
  otp: {
    type: String,
    required: true
  },
  createdAt: {
    type: Date,
    default: Date.now,
    expires: 300 // 🔥 Document automatically deletes after 300 seconds (5 mins)
  }
});

export default mongoose.model('Otp', otpSchema);