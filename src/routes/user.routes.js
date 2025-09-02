import express from 'express';
import {
  createUser,
  deleteUser,
  getUser,
  updateUser,
} from '../controllers/user.controller';

const router = express.Router();

router.post('/', createUser);
router.get('/:uid', getUser);
router.put('/:uid', updateUser);
router.delete('/:email', deleteUser);

export default router;
