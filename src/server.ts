import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import { handleWebSocketConnection } from './websocket/wsHandler';
import router from './routes/index';
import { startBonusCron } from './utils/bonusCron';
import Prize from './models/Prize';
import { ExtendedWebSocket } from './websocket/types';
import { createAIUsers } from './models/aiUsers';
import cron from 'node-cron';
import { resetWeeklyRankings } from './websocket/handlers/rankingHandlers';
import { startHeartbeatCleanup } from './websocket/heartbeatCleanup';
import { testGame } from './websocket/initialState';
import { ensurePublicTournament } from './controllers/user.controller';

dotenv.config();


const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

// Middleware
app.use(cors());
app.use(express.json());

wss.on('connection', (ws: ExtendedWebSocket) => {
  // Initialize heartbeat properties for the custom ping/pong system
  ws.isAlive = true;
  ws.pongTimeout = undefined; // Initialize pong timeout property
  
  // Handle the WebSocket connection with our custom handler
  handleWebSocketConnection(ws);
});

// MongoDB Connection

// Serve everything in the public folder
app.use(express.static('public'));

// Optional: make sure "/" loads index.html by default


app.get('/', (req, res, next) => {
  // Check if path is "/" and has no query params
  console.log('=====req.originalUrl======', req.originalUrl);
  

  if (req.originalUrl === '/' && Object.keys(req.query).length === 0) {

    return res.redirect('https://play.google.com/store/apps/details?id=com.matatu.nap');
  } else {
    res.sendFile('index.html', { root: 'public' });
  }
});

app.use('/api', router);

const seedDefaultPrize = async () => {
  try {
    const existing = await Prize.find({});
    if (!existing.length) {
      await Prize.create({}); // Uses default values from schema
      console.log('✅ Default Prize data seeded.');
    } else {
      console.log('ℹ️ Prize data already exists. Skipping seeding.');
    }
  } catch (err) {
    console.error('❌ Seeding error:', err);
  }
};

// Connect to MongoDB and then start the server
mongoose
  .connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/matatu')
  .then(async () => {
    console.log('✅ Connected to MongoDB');

    // Run seeder only after successful connection
    await seedDefaultPrize();
    await createAIUsers();
    await ensurePublicTournament()
    startHeartbeatCleanup();
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
  });

startBonusCron();

cron.schedule('59 23 * * 0', async () => {
  await resetWeeklyRankings();
});

// cron.schedule('20 20 * * 4', async () => {
//   console.log('Running weekly reset job...');
//   await resetWeeklyRankings();
// });

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
