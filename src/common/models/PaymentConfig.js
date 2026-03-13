import mongoose from 'mongoose';

const paymentConfigSchema = new mongoose.Schema(
  {
    depositProcessor: {
      type: String,
      enum: ['RELWORX', 'FLUTTERWAVE', 'MOMO_AGENT'],
      default: 'RELWORX',
      uppercase: true,
    },
    withdrawalProcessor: {
      type: String,
      enum: ['RELWORX', 'FLUTTERWAVE', 'MOMO_AGENT'],
      default: 'RELWORX',
      uppercase: true,
    },
  },
  {
    timestamps: true,
  }
);

// We only ever need ONE configuration document in the database.
// You can enforce this logic in your controllers, or just always use .findOne({})

const PaymentConfig = mongoose.model('PaymentConfig', paymentConfigSchema);

export default PaymentConfig;