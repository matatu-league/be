// @ts-nocheck
import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import { handleWebSocketConnection } from './websocket/wsHandler';
import router from './routes/index';
import Prize from './models/Prize';
import { ExtendedWebSocket } from './websocket/types';
import { createAIUsers } from './models/aiUsers';
import cron from 'node-cron';
import { resetWeeklyRankings } from './websocket/handlers/rankingHandlers';
import { startHeartbeatCleanup } from './websocket/heartbeatCleanup';
import {
  ensurePublicTournament,
  ensureTrialBattle,
} from './controllers/user.controller';
import {
  globalErrorHandler,
  notFoundHandler,
  handleUncaughtException,
  handleUnhandledRejection,
  handleSigterm,
} from './middleware/errorHandler';
import { handleIdentify } from './websocket/handlers/handleIdentify'; // Uncommented
import { broadcastOnlineUsers } from './websocket/handlers/broadcastOnlineUsers';
import { log } from 'console';

// Handle uncaught exceptions BEFORE any other code
handleUncaughtException();

dotenv.config();

const app = express();
const server = createServer(app);
const wss = new WebSocketServer({ server });

// CORS Configuration
const allowedOrigins = [
  /\.matatuleague\.com$/,
  'https://matatuleague.com',
  /\.railway\.app$/,
  /\.onrender\.com$/,
  /\.ngrok-free\.app$/,
  /^http:\/\/localhost(:\d+)?$/,
  /^http:\/\/127\.0\.0\.1(:\d+)?$/,
];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true);
      const isAllowed = allowedOrigins.some((allowed) => {
        if (typeof allowed === 'string') return origin === allowed;
        if (allowed instanceof RegExp) return allowed.test(origin);
        return false;
      });
      if (isAllowed) callback(null, true);
      else callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.use(express.json());

// WebSocket connection handling
wss.on('connection', async (ws: ExtendedWebSocket, req) => {
  try {
    const requestUrl = new URL(
      req.url || '',
      `http://${req.headers.host || 'localhost'}`,
    );

    console.log(
      'WebSocket connection established for params:',
      requestUrl.searchParams.toString(),
    );

    const _id = requestUrl.searchParams.get('_id');
    const country = requestUrl.searchParams.get('country');
    const gameId = requestUrl.searchParams.get('gameId');

    // Initialize basic properties
    ws._id = _id || undefined;
    ws.isAlive = true;
    ws.pongTimeout = undefined;
    ws.isIdentified = false; // Initialize flag

    // Always attach the message listeners first
    handleWebSocketConnection(ws);

    // ⚡️ REVISION: IMMEDIATE AUTO-IDENTIFY
    // If we have an ID, we process identification instantly to allow immediate broadcasting.
    // We set ws.isIdentified = true so the subsequent manual 'IDENTIFY' message is skipped.
    if (_id) {
        console.log(`Auto-identifying connection for ${_id}`);
        // Mark as identified strictly BEFORE calling the handler to prevent race conditions
        // if a message comes in while handler is awaiting DB.
        ws.isIdentified = true;
        
        try {
            await handleIdentify({
                ws,
                data: { 
                    _id, 
                    country: country || undefined,
                    gameId: gameId || undefined
                }
            });
        } catch (error) {
            console.error(`Auto-identify failed for ${_id}`, error);
            // If it failed, allow them to try again manually
            ws.isIdentified = false;
        }
    }
    
  } catch (error) {
    console.error('WebSocket connection error:', error);
    ws.close(1011, 'Internal server error');
  }
});

wss.on('error', (error) => {
  console.error('WebSocket Server Error:', error);
});

app.use(express.static('public'));

app.get('/', (req, res, next) => {
  try {
    if (req.originalUrl === '/' && Object.keys(req.query).length === 0) {
      return res.redirect(
        'https://play.google.com/store/apps/details?id=com.matatu.nap',
      );
    } else {
      res.sendFile('index.html', { root: 'public' });
    }
  } catch (error) {
    next(error);
  }
});

app.use('/api', router);
app.all('*', notFoundHandler);
app.use(globalErrorHandler);

const seedDefaultPrize = async () => {
  try {
    const existing = await Prize.find({});
    if (!existing.length) {
      await Prize.create({});
      console.log('✅ Default Prize data seeded.');
    }
  } catch (err) {
    console.error('❌ Seeding error:', err);
    throw err;
  }
};

mongoose
  .connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/matatu')
  .then(async () => {
    console.log('✅ Connected to MongoDB');
    try {
      await seedDefaultPrize();
      await createAIUsers(); // Make sure AI users are created/registered
      await ensurePublicTournament();
      await ensureTrialBattle();
      startHeartbeatCleanup();
    } catch (err) {
      console.error('❌ Initialization error:', err);
    }
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
  });

mongoose.connection.on('error', (err) => {
  console.error('MongoDB connection error:', err);
});

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ MongoDB disconnected');
});

// Weekly ranking reset with error handling
cron.schedule(
  '59 23 * * 0', // Runs at 23:59 every Sunday
  async () => {
    try {
      await resetWeeklyRankings();
      console.log('✅ Weekly rankings reset successfully');
    } catch (error) {
      console.error('❌ Error resetting weekly rankings:', error);
    }
  },
  {
    scheduled: true,
    timezone: 'Africa/Nairobi', // Standard EAT Timezone
  },
);


const PORT = process.env.PORT || 3000;
const serverInstance = server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

handleUnhandledRejection();
handleSigterm(serverInstance);

export default app;