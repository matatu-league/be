import express from 'express';
import {
  createUser,
  deleteUser,
  getUser,
  getUsersWithoutAvatar,
  updateUser,
} from '../controllers/user.controller';

const router = express.Router();

router.post('/', createUser);
router.get('/:uid', getUser);
router.put('/:uid', updateUser);
router.get('/accounts/incomplete', getUsersWithoutAvatar);
router.delete('/:email', deleteUser);

export default router;
