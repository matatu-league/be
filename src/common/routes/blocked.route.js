import express from 'express';

const router = express.Router();

/**
 * POST /add
 * Adds a new name to the global blacklist.
 * Body: { "name": "John Doe", "reason": "Fraud", "riskLevel": "HIGH" }
 */
router.post('/add', async (req, res) => {
  if (!req.db) return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { BlockedName } = req.db;

  try {
    const { name, reason, riskLevel } = req.body;

    if (!name || typeof name !== 'string') {
      return res.status(400).json({ success: false, message: 'Valid name is required' });
    }

    const trimmedName = name.trim();

    // Check if name already exists (Case Insensitive Strict Match)
    const existing = await BlockedName.findOne({
      name: { $regex: new RegExp(`^${trimmedName}$`, 'i') }
    });

    if (existing) {
      return res.status(409).json({ 
        success: false, 
        message: `The name "${trimmedName}" is already blacklisted.` 
      });
    }

    const newEntry = await BlockedName.create({
      name: trimmedName,
      reason: reason || 'Manual Security Restriction',
      riskLevel: riskLevel || 'HIGH',
      addedBy: req.user ? req.user.username : 'Admin_Action' // Handles mostly admin usage
    });

    return res.status(201).json({
      success: true,
      message: `Name "${trimmedName}" has been successfully blacklisted.`,
      data: newEntry
    });

  } catch (error) {
    console.error('Add Blocked Name Error:', error);
    return res.status(500).json({ success: false, message: 'Server error while adding blocked name.' });
  }
});

/**
 * GET /
 * Lists all blocked names.
 */
router.get('/', async (req, res) => {
  if (!req.db) return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { BlockedName } = req.db;

  try {
    const names = await BlockedName.find().sort({ createdAt: -1 });
    return res.status(200).json({ success: true, count: names.length, data: names });
  } catch (error) {
    console.error('Fetch Blocked Names Error:', error);
    return res.status(500).json({ success: false, message: 'Error fetching blocked names.' });
  }
});

/**
 * DELETE /:id
 * Removes a name from the blacklist.
 */
router.delete('/:id', async (req, res) => {
  if (!req.db) return res.status(500).json({ success: false, message: 'DB Context Missing' });
  const { BlockedName } = req.db;

  try {
    const { id } = req.params;
    const deleted = await BlockedName.findByIdAndDelete(id);

    if (!deleted) {
        return res.status(404).json({ success: false, message: 'Entry not found.' });
    }

    return res.status(200).json({ success: true, message: 'Blocked name removed successfully.' });
  } catch (error) {
    console.error('Delete Blocked Name Error:', error);
    return res.status(500).json({ success: false, message: 'Error removing blocked name.' });
  }
});

export default router;