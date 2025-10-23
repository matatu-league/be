// routes/themeRoutes.ts
import express from 'express';
import {
  purchaseTheme,
  switchActiveTheme,
} from '../controllers/theme.controller';

const router = express.Router();

// Purchase a theme (automatically activates it)
router.post('/purchase', purchaseTheme);

// Switch active theme
router.patch('/switch/user/:uid', switchActiveTheme);

export default router;
