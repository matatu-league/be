import express from 'express';
import {
  createUser,
  deleteUser,
  getUser,
  getUsersWithoutAvatar,
  updateUser,
  getDetailedSystemStats // Import the new function
} from '../controllers/user.controller';
import { verifyToken, checkBlockStatus } from '../middleware/auth';

const router = express.Router();

router.post('/', createUser);
router.get('/stats/detailed', getDetailedSystemStats); // New Detailed Stats Route
router.get('/:id', checkBlockStatus, getUser);
router.get('/details/me', verifyToken, getUser);
router.put('/:id', checkBlockStatus, updateUser);
router.get('/accounts/incomplete', getUsersWithoutAvatar);
router.delete('/:email', deleteUser);

export default router;