const mongoose = require('mongoose');

const AppVersionSchema = new mongoose.Schema({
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

module.exports = mongoose.model('AppVersion', AppVersionSchema);