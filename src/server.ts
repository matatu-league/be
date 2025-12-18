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
import { handleIdentify } from './websocket/handlers/handleIdentify';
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
      // Allow requests with no origin (like mobile apps or curl requests)
      if (!origin) return callback(null, true);

      // Check if origin matches allowed origins
      const isAllowed = allowedOrigins.some((allowed) => {
        if (typeof allowed === 'string') {
          return origin === allowed;
        } else if (allowed instanceof RegExp) {
          return allowed.test(origin);
        }
        return false;
      });

      if (isAllowed) {
        callback(null, true);
      } else {
        callback(new Error('Not allowed by CORS'));
      }
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  }),
);

app.use(express.json());

// WebSocket connection handling with error wrapper
wss.on('connection', (ws: ExtendedWebSocket, req) => {
  try {
    // 1. Safe URL Parsing
    // We use a dummy base because we only care about the search params
    const requestUrl = new URL(
      req.url || '',
      `http://${req.headers.host || 'localhost'}`,
    );

    console.log(
      'WebSocket connection established for user:',
      requestUrl.searchParams.toString(),
    );

    const _id = requestUrl.searchParams.get('_id');
    const country = requestUrl.searchParams.get('country');

    ws._id = _id || undefined;
    // ws.country = country || undefined;
    ws.isAlive = true;
    ws.pongTimeout = undefined;
    broadcastOnlineUsers(ws);

    if (_id) {
      handleIdentify({ ws, data: { _id, country } });
      handleWebSocketConnection(ws);
    }
  } catch (error) {
    console.error('WebSocket connection error:', error);
    ws.close(1011, 'Internal server error');
  }
});

// WebSocket error handling
wss.on('error', (error) => {
  console.error('WebSocket Server Error:', error);
});

// Serve everything in the public folder
app.use(express.static('public'));

// Root route handler
app.get('/', (req, res, next) => {
  try {
    // Check if path is "/" and has no query params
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

// API routes
app.use('/api', router);

// 404 handler - must be after all other routes
app.all('*', notFoundHandler);

// Global error handler - must be last
app.use(globalErrorHandler);

const seedDefaultPrize = async () => {
  try {
    const existing = await Prize.find({});
    if (!existing.length) {
      await Prize.create({});
      console.log('✅ Default Prize data seeded.');
    } else {
      console.log('ℹ️ Prize data already exists. Skipping seeding.');
    }
  } catch (err) {
    console.error('❌ Seeding error:', err);
    throw err; // Re-throw to be caught by the connection handler
  }
};

// Connect to MongoDB with proper error handling
mongoose
  .connect(process.env.MONGODB_URI || 'mongodb://localhost:27017/matatu')
  .then(async () => {
    console.log('✅ Connected to MongoDB');

    try {
      // Run seeders and initialization
      await seedDefaultPrize();
      // await createAIUsers();
      await ensurePublicTournament();
      await ensureTrialBattle();
      startHeartbeatCleanup();
      // await resetWeeklyRankings();
    } catch (err) {
      console.error('❌ Initialization error:', err);
      // Don't exit, let the server continue running
    }
  })
  .catch((err) => {
    console.error('❌ MongoDB connection error:', err);
    console.error(
      'Server will continue running, but database operations will fail',
    );
    // Don't exit - server stays up even if DB connection fails
  });

// Handle MongoDB connection errors after initial connection
mongoose.connection.on('error', (err) => {
  console.error('MongoDB connection error:', err);
});

mongoose.connection.on('disconnected', () => {
  console.warn('⚠️ MongoDB disconnected');
});

// Weekly ranking reset with error handling
// cron.schedule('59 23 * * 0', async () => {
//   try {
//     await resetWeeklyRankings();
//     console.log('✅ Weekly rankings reset successfully');
//   } catch (error) {
//     console.error('❌ Error resetting weekly rankings:', error);
//   }
// });

const PORT = process.env.PORT || 3000;

// Start server
const serverInstance = server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});

// Handle unhandled rejections - no server parameter needed
handleUnhandledRejection();

// Handle SIGTERM
handleSigterm(serverInstance);

export default app;
