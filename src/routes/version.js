
// backend/routes/version.js
const express = require('express');
const router = express.Router();
const AppVersion = require('../models/VersionHistory');

// Helper function to compare versions
function compareVersions(version1, version2) {
  const v1parts = version1.split('.').map(Number);
  const v2parts = version2.split('.').map(Number);
  
  for (let i = 0; i < Math.max(v1parts.length, v2parts.length); i++) {
    const v1part = v1parts[i] || 0;
    const v2part = v2parts[i] || 0;
    
    if (v1part < v2part) return -1;
    if (v1part > v2part) return 1;
  }
  return 0;
}

// Get current version from database
async function getCurrentVersion() {
  let versionDoc = await AppVersion.findOne({ isActive: true });

  console.log('=======', versionDoc);
  // await AppVersion.deleteMany({});
  
  
  if (!versionDoc) {
    // Create default version if none exists
    versionDoc = new AppVersion({ version: '3.0.0' });
    await versionDoc.save();
  }
  
  return versionDoc.version;
}

// Version check endpoint
router.get('/check', async (req, res) => {
  try {
    const { version: clientVersion } = req.query;
    
    if (!clientVersion) {
      return res.status(400).json({
        error: 'Version parameter is required'
      });
    }
    
    const currentVersion = await getCurrentVersion();

    const updateAvailable = compareVersions(clientVersion, currentVersion) < 0;
    
    res.json({
      currentVersion,
      clientVersion,
      updateAvailable
    });
    
  } catch (error) {
    console.error('Version check error:', error);
    res.status(500).json({
      error: 'Internal server error'
    });
  }
});

// Update version endpoint (admin)
router.post('/update', async (req, res) => {
  try {
    const { version } = req.body;
    
    if (!version) {
      return res.status(400).json({
        error: 'Version is required'
      });
    }
    
    // Validate version format (x.y.z)
    const versionRegex = /^\d+\.\d+\.\d+$/;
    if (!versionRegex.test(version)) {
      return res.status(400).json({
        error: 'Invalid version format. Use x.y.z'
      });
    }
    
    // Deactivate current version
    await AppVersion.updateMany({ isActive: true }, { isActive: false });
    
    // Create new version
    const newVersion = new AppVersion({ version });
    await newVersion.save();
    
    res.json({
      message: 'Version updated successfully',
      version: newVersion.version
    });
    
  } catch (error) {
    console.error('Version update error:', error);
    res.status(500).json({
      error: 'Internal server error'
    });
  }
});

module.exports = router;