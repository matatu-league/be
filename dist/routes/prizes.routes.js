"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const Prize_1 = __importDefault(require("../models/Prize"));
const router = express_1.default.Router();
router.post('/', async (req, res) => {
    const prizes = req.body; // should be an array of prize objects
    if (!Array.isArray(prizes)) {
        return res.status(400).json({ error: 'Expected an array of prizes.' });
    }
    try {
        // Remove all existing prize records
        await Prize_1.default.deleteMany({});
        // Insert the new records
        const result = await Prize_1.default.insertMany(prizes);
        res.json({ message: 'Prizes replaced successfully', result });
    }
    catch (err) {
        console.error('Failed to replace prizes:', err);
        res.status(500).json({ error: 'Failed to replace prizes.' });
    }
});
router.get('/', async (req, res) => {
    try {
        const prizes = await Prize_1.default.find({});
        res.json(prizes[0]);
    }
    catch (err) {
        res.status(500).json({ error: 'Failed to fetch prizes.' });
    }
});
exports.default = router;
