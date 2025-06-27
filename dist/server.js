"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const ws_1 = require("ws");
const http_1 = require("http");
const mongoose_1 = __importDefault(require("mongoose"));
const cors_1 = __importDefault(require("cors"));
const dotenv_1 = __importDefault(require("dotenv"));
const wsHandler_1 = require("./websocket/wsHandler");
const index_1 = __importDefault(require("./routes/index"));
const bonusCron_1 = require("./utils/bonusCron");
const Prize_1 = __importDefault(require("./models/Prize"));
dotenv_1.default.config();
const app = (0, express_1.default)();
const server = (0, http_1.createServer)(app);
const wss = new ws_1.WebSocketServer({ server });
// Middleware
app.use((0, cors_1.default)());
app.use(express_1.default.json());
// Store active connections with user mapping
const activeConnections = new Map(); // userId -> WebSocket
// Middleware to make WebSocket functions available in routes
app.use((req, res, next) => {
    req.sendToUser = (userId, message) => {
        const ws = activeConnections.get(userId);
        if (ws && ws?.readyState === ws.OPEN) {
            ws.send(JSON.stringify(message));
        }
    };
    req.broadcast = (message) => {
        activeConnections.forEach((ws) => {
            if (ws.readyState === ws.OPEN) {
                ws.send(JSON.stringify(message));
            }
        });
    };
    next();
});
// WebSocket connection handler
wss.on('connection', (ws) => {
    (0, wsHandler_1.handleWebSocketConnection)(ws);
    ws.on('message', (message) => {
        try {
            const data = JSON.parse(message);
            if (data.type === 'IDENTIFY' && data.data.uid) {
                // Map user ID to WebSocket connection
                activeConnections.set(data.data.uid, ws);
                ws.userId = data.data.uid;
            }
        }
        catch (error) {
            console.error('Error processing WebSocket message:', error);
        }
    });
    ws.on('close', () => {
        if (ws.userId) {
            activeConnections.delete(ws.userId);
        }
    });
});
// MongoDB Connection
app.use('/api', index_1.default);
const seedDefaultPrize = async () => {
    try {
        const existing = await Prize_1.default.find({});
        if (!existing.length) {
            await Prize_1.default.create({}); // Uses default values from schema
            console.log('✅ Default Prize data seeded.');
        }
        else {
            console.log('ℹ️ Prize data already exists. Skipping seeding.');
        }
    }
    catch (err) {
        console.error('❌ Seeding error:', err);
    }
};
// Connect to MongoDB and then start the server
mongoose_1.default
    .connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/matatu')
    .then(async () => {
    console.log('✅ Connected to MongoDB');
    // Run seeder only after successful connection
    await seedDefaultPrize();
})
    .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
});
(0, bonusCron_1.startBonusCron)(activeConnections);
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
