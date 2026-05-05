import express from 'express';
import { createAnnouncement } from '../controllers/announcement.controller';

const router = express.Router();

// Route: POST /api/announcements
// Protect it with verifyToken to ensure only authorized admins/users can create broadcasts
router.post('/', createAnnouncement);

export default router;