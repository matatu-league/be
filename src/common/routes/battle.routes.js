import express from 'express';
import {
  getBattles,
  getBattle,
  getBattleByCode,
  createBattle,
  joinBattle,
  joinBattleByCode,
  getMyBattles,
  recordBattleResult,
  deleteBattle,
  startBattle
} from '../controllers/battle.controller.js';

const router = express.Router();

// ===== ROUTES =====
// GET    /api/battles                    - Get all public battles
// GET    /api/battles/my-battles/:userId - Get user's battles
// GET    /api/battles/:id                - Get single battle by ID
// GET    /api/battles/code/:code         - Get battle by invitation code
// POST   /api/battles                    - Create battle
// POST   /api/battles/:id/join           - Join public battle by ID
// POST   /api/battles/join-by-code       - Join battle using invitation code
// POST   /api/battles/:id/result         - Record battle result
// DELETE /api/battles/:id                - Delete battle

// Get all public battles
router.get('/', getBattles);

// Get user's battles
router.get('/my-battles/:userId', getMyBattles);

// Get battle by invitation code
router.get('/code/:code', getBattleByCode);

// Get single battle by ID
router.get('/:id', getBattle);

// Create new battle
router.post('/', createBattle);

// Join public battle by ID
router.post('/:id/join', joinBattle);

router.post('/:id/start', startBattle);

// Join battle using invitation code
router.post('/join-by-code', joinBattleByCode);

// Record battle result
router.post('/:id/result', recordBattleResult);

// Delete battle (creator only)
router.delete('/:id', deleteBattle);

export default router;
