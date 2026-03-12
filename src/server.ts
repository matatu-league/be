// @ts-nocheck
import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'http';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import cron from 'node-cron';

// --- SHARED IMPORTS ---
import commonRouter from '@common/routes/index'; 
import { 
  globalErrorHandler, 
  notFoundHandler, 
  handleUncaughtException, 
  handleUnhandledRejection, 
  handleSigterm 
} from '@common/middleware/errorHandler';

// --- IMPORT MODELS (Schema Registration) ---
import '@common/models/User';
import '@common/models/Prize';
import '@common/models/Tournament';
import '@common/models/AccountCounter';
import '@common/models/VersionHistory';
import '@common/models/Transaction';
import '@common/models/Otp';
import '@common/models/Theme';
import '@common/models/BlockedName';
import '@common/models/SmsLog'; 
import '@common/models/GameSession'; // Import the schema for registration

// --- GAME SPECIFIC IMPORTS (BROADCASTERS & UTILS) ---
import { handleMatatuWS } from '@matatu/websocket/wsHandler';
import { resetWeeklyRankings } from '@matatu/websocket/handlers/rankingHandlers';
import { registerClient as registerMatatu } from '@matatu/websocket/wsUtil';
import { broadcastOnlineUsers as broadcastMatatu } from '@matatu/websocket/handlers/broadcastOnlineUsers';

import { handleWhotWS } from '@whot/websocket/wsHandler';
import { registerClient as registerWhot } from '@whot/websocket/wsUtil';
import { broadcastOnlineUsers as broadcastWhot } from '@whot/websocket/handlers/broadcastOnlineUsers';

// --- SHARED AI & SESSION UTILS ---
import { createAIUsers } from '@common/models/aiUsers';
import { ensurePublicTournament, ensureTrialBattle } from '@common/controllers/user.controller';
import { startHeartbeatCleanup } from '@matatu/websocket/heartbeatCleanup'; 
import { populateGameStatesFromDB, cleanupOldGames } from '@common/models/GameSession';
import { GameSessionSchema } from '@common/models/GameSession'; 
import { startSmsScheduler } from '@matatu/utils/smsScheduler';

handleUncaughtException();
dotenv.config();

const app = express();
const server = createServer(app);

// --- SETUP DATABASES ---
const matatuConn = mongoose.createConnection(process.env.MATATU_DB_URI || 'mongodb://localhost:27017/matatu');
const whotConn = mongoose.createConnection(process.env.WHOT_DB_URI || 'mongodb://localhost:27017/whot');

// --- MODEL REGISTRATION ---
const registerModels = (conn) => {
  const UserSchema = mongoose.model('User').schema;
  const PrizeSchema = mongoose.model('Prize').schema;
  const TournamentSchema = mongoose.model('Tournament').schema;
  const AccountCounterSchema = mongoose.model('AccountCounter').schema;
  const AppVersionSchema = mongoose.model('AppVersion').schema; 
  const TransactionSchema = mongoose.model('Transaction').schema; 
  const OtpSchema = mongoose.model('Otp').schema; 
  const ThemeSchema = mongoose.model('Theme').schema; 
  const BlockedNameSchema = mongoose.model('BlockedName').schema; 
  const SmsLogSchema = mongoose.model('SmsLog').schema; 
  const GameSessionSchema = mongoose.model('GameSession').schema;

  return {
    User: conn.model('User', UserSchema),
    Prize: conn.model('Prize', PrizeSchema),
    Tournament: conn.model('Tournament', TournamentSchema),
    AccountCounter: conn.model('AccountCounter', AccountCounterSchema),
    GameSession: conn.model('GameSession', GameSessionSchema),
    AppVersion: conn.model('AppVersion', AppVersionSchema), 
    Transaction: conn.model('Transaction', TransactionSchema), 
    Otp: conn.model('Otp', OtpSchema),
    Theme: conn.model('Theme', ThemeSchema),
    BlockedName: conn.model('BlockedName', BlockedNameSchema),
    SmsLog: conn.model('SmsLog', SmsLogSchema),
    GameSession: conn.model('GameSession', GameSessionSchema),
  };
};

const matatuModels = registerModels(matatuConn);
const whotModels = registerModels(whotConn);

// --- MIDDLEWARE ---
// Set game context dynamically via HTTP Host or Path
const setGameContext = (defaultGame) => (req, res, next) => {
  const host = req.hostname || '';
  let gameType = defaultGame;

  if (host.includes('whot') || (process.env.WHOT_DOMAIN && host.includes(process.env.WHOT_DOMAIN))) {
    gameType = 'whot';
  } else if (host.includes('matatu') || (process.env.MATATU_DOMAIN && host.includes(process.env.MATATU_DOMAIN))) {
    gameType = 'matatu';
  }

  req.gameType = gameType;
  req.db = (gameType === 'whot') ? whotModels : matatuModels;
  next();
};

// Define origins universally for both Express CORS and WebSockets
const allowedOrigins = [
  /\.matatuleague\.com$/, 'https://matatuleague.com', 
  /\.whotleague\.com$/, 'https://whotleague.com', // Added Whot specific domains (adjust as needed)
  /\.railway\.app$/, /\.onrender\.com$/, /\.ngrok-free\.app$/, 
  /^http:\/\/localhost(:\d+)?$/,
];

app.use(cors({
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
  allowedHeaders: ['Content-Type', 'Authorization', 'x-device-id', 'ngrok-skip-browser-warning'],
}));

app.use(express.json({
  verify: (req, res, buf) => {
    req.rawBody = buf.toString(); // <--- THIS IS THE MAGIC LINE
  }
}));

app.use(express.static('public'));

app.use('/api', setGameContext('matatu'), commonRouter);
app.use('/matatu', setGameContext('matatu'), commonRouter);
app.use('/whot', setGameContext('whot'), commonRouter);
app.get('/', (req, res) => res.redirect('https://play.google.com/store/apps/details?id=com.matatu.nap'));

// --- DEBUG ROUTE TO PROVE WHICH SERVER YOU ARE HITTING ---
app.get('/ping', (req, res) => {
  res.json({
    status: 'success',
    message: 'Server is reachable',
    active_port: process.env.PORT || (process.cwd().includes('pro') ? 3001 : 3000),
    requested_domain: req.hostname
  });
});

// --- WEBSOCKETS ---
const wssMatatu = new WebSocketServer({ noServer: true });
const wssWhot = new WebSocketServer({ noServer: true });

server.on('upgrade', (request, socket, head) => {
  try {
    const origin = request.headers.origin;

    // 1. Authenticate WS Origin exactly like standard CORS
    if (origin) {
      const isAllowed = allowedOrigins.some((allowed) => {
        if (typeof allowed === 'string') return origin === allowed;
        if (allowed instanceof RegExp) return allowed.test(origin);
        return false;
      });

      if (!isAllowed) {
        console.warn(`[WS Blocked] Origin not allowed: ${origin}`);
        socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    // 2. Identify the domain handling the request
    const host = request.headers.host || '';
    const parsedUrl = new URL(request.url || '', `http://${host || 'localhost'}`);
    const pathname = parsedUrl.pathname;
    const cleanPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;

    // 3. Let Domain manage its own socket
    const isWhotDomain = host.includes('whot') || (process.env.WHOT_DOMAIN && host.includes(process.env.WHOT_DOMAIN));
    const isMatatuDomain = host.includes('matatu') || (process.env.MATATU_DOMAIN && host.includes(process.env.MATATU_DOMAIN));

    if (isWhotDomain || cleanPath === '/whot/ws') {
      wssWhot.handleUpgrade(request, socket, head, (ws) => {
        ws.db = whotModels;
        ws.gameType = 'whot';
        wssWhot.emit('connection', ws, request);
      });
    } 
    else if (isMatatuDomain || cleanPath === '/matatu/ws') {
      wssMatatu.handleUpgrade(request, socket, head, (ws) => {
        ws.db = matatuModels; 
        ws.gameType = 'matatu';
        wssMatatu.emit('connection', ws, request);
      });
    } 
    else {
      // Strict management: Block upgrade if domain and path are both unrecognized
      console.warn(`[WS Blocked] Unrecognized domain or path for socket routing: Host=${host}, Path=${cleanPath}`);
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
    }
  } catch (err) {
    console.error('WebSocket upgrade failed:', err);
    socket.destroy();
  }
});

wssMatatu.on('connection', (ws, req) => handleMatatuWS(ws, req));
wssWhot.on('connection', (ws, req) => handleWhotWS(ws, req));

app.all('*', notFoundHandler);
app.use(globalErrorHandler);

// --- INITIALIZATION ---
Promise.all([
  new Promise(resolve => matatuConn.on('open', resolve)),
  new Promise(resolve => whotConn.on('open', resolve))
]).then(async () => {
  console.log('✅ Connected to BOTH Matatu and Whot Databases');
  try {
    // --- Matatu Init ---
    const matatuPrizeCount = await matatuModels.Prize.countDocuments();
    if (matatuPrizeCount === 0) await matatuModels.Prize.create({});
    
    await createAIUsers(
      matatuModels.User, 
      matatuModels.Prize, 
      matatuModels.Tournament, 
      registerMatatu, 
      broadcastMatatu
    );

    await ensurePublicTournament(matatuModels.Tournament); 
    await ensureTrialBattle(matatuModels.Tournament);
    
    const matatuCounter = await matatuModels.AccountCounter.findOne();
    if (!matatuCounter) await matatuModels.AccountCounter.create({ lastAccountId: 2000 });

    await cleanupOldGames(matatuModels.GameSession);

    // --- Whot Init ---
    const whotPrizeCount = await whotModels.Prize.countDocuments();
    if (whotPrizeCount === 0) await whotModels.Prize.create({});
    
    await createAIUsers(
      whotModels.User, 
      whotModels.Prize, 
      whotModels.Tournament, 
      registerWhot, 
      broadcastWhot
    );

    await ensurePublicTournament(whotModels.Tournament);
    await ensureTrialBattle(whotModels.Tournament);

    const whotCounter = await whotModels.AccountCounter.findOne();
    if (!whotCounter) await whotModels.AccountCounter.create({ lastAccountId: 2000 });

    await cleanupOldGames(whotModels.GameSession);

    // Heartbeat
    startHeartbeatCleanup(matatuModels.GameSession);

    const isProServer = process.cwd().includes('pro');
    const PORT = process.env.PORT || (isProServer ? 3001 : 3000);
    
    server.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT} (Pro Environment: ${isProServer})`);
    });
  } catch (err) {
    console.error('❌ Initialization error:', err);
  }
}).catch(err => console.error('❌ DB Connection Error:', err));

cron.schedule('59 23 * * 6', async () => {
    try {
        await resetWeeklyRankings(matatuModels);
    } catch (e) { console.error("Cron Error", e); }
}, { timezone: 'Africa/Nairobi' });

handleUnhandledRejection();
handleSigterm(server);

export default app;