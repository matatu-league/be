import express from 'express';
import { getLivesStatus } from '../controllers/bonus.controller';

const router = express.Router();

router.get('/status', getLivesStatus);


export default router;
