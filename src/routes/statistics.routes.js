// routes/userStatisticsRoutes.ts
import express from 'express';
// import { getNewUsersPerDay } from '../controllers/user.controller';
import {
  getNewUsersPerDay,
  getTotalUsersStats,
  getUsersByBalance,
  getDashboardStats
} from '../controllers/user.controller';

const router = express.Router();

// GET /api/stats/new-users-per-day?days=30
// Returns new users registered per day for the specified period
router.get('/new-users-per-day', getNewUsersPerDay);

// GET /api/stats/total-users
// Returns total user count and breakdown (real, AI, active, etc.)
router.get('/total-users', getTotalUsersStats);

// GET /api/stats/users-by-balance?limit=100&page=1
// Returns users sorted by balance in descending order (richest first)
router.get('/users-by-balance', getUsersByBalance);

// GET /api/stats/dashboard
// Returns comprehensive dashboard statistics
router.get('/dashboard', getDashboardStats);

export default router;