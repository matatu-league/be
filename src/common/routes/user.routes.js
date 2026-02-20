import express from 'express';
import {
  createUser,
  deleteUser,
  getUser,
  getUsersList,
  updateUser,
  getDetailedSystemStats,
  // Admin & Bulk Actions
  toggleBlockUser,
  sendBonusToUsers,
  sendMessageToUsers,
  sendSmsToInactiveUsers
} from '../controllers/user.controller';
import { verifyToken, checkBlockStatus } from '../middleware/auth';

const router = express.Router();

// ----------------------------------------------------------------------
// 1. GENERAL & LIST ROUTES
// ----------------------------------------------------------------------

// Get all users (Supports pagination, search, sorting, filtering)
// Example: GET /api/users?page=1&limit=20&search=john&minInactiveDays=5
router.get('/', getUsersList); 

// Create a new user
router.post('/', createUser);

// System-wide detailed statistics
router.get('/stats/detailed', getDetailedSystemStats);

// ----------------------------------------------------------------------
// 2. AUTHENTICATED & SPECIFIC ROUTES (Must come before /:id)
// ----------------------------------------------------------------------

// Get current logged-in user details
router.get('/details/me', verifyToken, getUser);

// ----------------------------------------------------------------------
// 3. ADMIN & BULK ACTIONS
// ----------------------------------------------------------------------

// Block/Unblock a user
// Body: { userId: string, isBlocked: boolean, reason: string }
router.post('/admin/block', toggleBlockUser);

// Send Bonus to specific users
// Body: { userIds: string[], amount: number, reason: string }
router.post('/admin/bonus', sendBonusToUsers);

// Send SMS to specific users
// Body: { userIds: string[], message: string }
router.post('/admin/sms/send', sendMessageToUsers);

// Send SMS to inactive users (Bulk)
// Body: { days: number, message: string }
router.post('/admin/sms/inactive', sendSmsToInactiveUsers);

// ----------------------------------------------------------------------
// 4. DYNAMIC ID ROUTES (Catch-all for :id)
// ----------------------------------------------------------------------

// Get user by MongoDB _id or Device ID
router.get('/:id', checkBlockStatus, getUser);

// Update user details
router.put('/:id', checkBlockStatus, updateUser);

// Delete user by email
router.delete('/:email', deleteUser);

export default router;