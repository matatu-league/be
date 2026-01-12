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
import '@common/models/Referral';
import '@common/models/VersionHistory';

// --- GAME SPECIFIC IMPORTS ---
import { handleMatatuWS } from '@matatu/websocket/wsHandler';
import { resetWeeklyRankings } from '@matatu/websocket/handlers/rankingHandlers';
import { handleWhotWS } from '@whot/websocket/wsHandler';
import { createAIUsers } from '@common/models/aiUsers';
import { ensurePublicTournament, ensureTrialBattle } from '@common/controllers/user.controller';
import { startHeartbeatCleanup } from '@matatu/websocket/heartbeatCleanup'; 
import { populateGameStatesFromDB, cleanupOldGames } from '@common/models/GameSession';
import { GameSessionSchema } from '@common/models/GameSession'; 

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
  const ReferralSchema = mongoose.model('Referral').schema;
  const AppVersionSchema = mongoose.model('AppVersion').schema; 
  
  return {
    User: conn.model('User', UserSchema),
    Prize: conn.model('Prize', PrizeSchema),
    Tournament: conn.model('Tournament', TournamentSchema),
    AccountCounter: conn.model('AccountCounter', AccountCounterSchema),
    Referral: conn.model('Referral', ReferralSchema),
    GameSession: conn.model('GameSession', GameSessionSchema),
    AppVersion: conn.model('AppVersion', AppVersionSchema), 
  };
};

const matatuModels = registerModels(matatuConn);
const whotModels = registerModels(whotConn);

// --- MIDDLEWARE ---
const setGameContext = (gameType) => (req, res, next) => {
  req.gameType = gameType;
  req.db = (gameType === 'matatu') ? matatuModels : whotModels;
  next();
};

const allowedOrigins = [
  /\.matatuleague\.com$/, 'https://matatuleague.com', /\.railway\.app$/,
  /\.onrender\.com$/, /\.ngrok-free\.app$/, /^http:\/\/localhost(:\d+)?$/,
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
  allowedHeaders: ['Content-Type', 'Authorization', 'x-device-id', 'x-fcm-token', 'x-country'],
}));

app.use(express.json());
app.use(express.static('public'));

app.use('/matatu', setGameContext('matatu'), commonRouter);
app.use('/whot', setGameContext('whot'), commonRouter);
app.get('/', (req, res) => res.redirect('https://play.google.com/store/apps/details?id=com.matatu.nap'));

// --- WEBSOCKETS ---
const wssMatatu = new WebSocketServer({ noServer: true });
const wssWhot = new WebSocketServer({ noServer: true });

// ✅ UPDATED: Robust Upgrade Handling with Logging & Path Normalization
server.on('upgrade', (request, socket, head) => {
  try {
    const parsedUrl = new URL(request.url || '', `http://${request.headers.host}`);
    const pathname = parsedUrl.pathname;
    
    // Normalize: Remove trailing slash if present
    const cleanPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;

    // console.log(`📡 Upgrade Request: ${pathname} -> Normalized: ${cleanPath}`);

    if (cleanPath === '/matatu/ws') {
      wssMatatu.handleUpgrade(request, socket, head, (ws) => {
        ws.db = matatuModels; 
        ws.gameType = 'matatu';
        wssMatatu.emit('connection', ws, request);
      });
    } else if (cleanPath === '/whot/ws') {
      wssWhot.handleUpgrade(request, socket, head, (ws) => {
        ws.db = whotModels;
        ws.gameType = 'whot';
        wssWhot.emit('connection', ws, request);
      });
    } else {
      console.log(`❌ Rejected Upgrade: Invalid path ${cleanPath}`);
      socket.destroy();
    }
  } catch (err) {
    console.error("❌ Upgrade Error:", err);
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
    // Matatu Init
    const matatuPrizeCount = await matatuModels.Prize.countDocuments();
    if (matatuPrizeCount === 0) await matatuModels.Prize.create({});
    
    await createAIUsers(matatuModels.User, matatuModels.Prize);
    await ensurePublicTournament(matatuModels.Tournament); 
    await ensureTrialBattle(matatuModels.Tournament);
    
    const matatuCounter = await matatuModels.AccountCounter.findOne();
    if (!matatuCounter) await matatuModels.AccountCounter.create({ lastAccountId: 2000 });

    await cleanupOldGames(matatuModels.GameSession);
    await populateGameStatesFromDB(matatuModels.GameSession);

    // Whot Init
    const whotPrizeCount = await whotModels.Prize.countDocuments();
    if (whotPrizeCount === 0) await whotModels.Prize.create({});
    
    await createAIUsers(whotModels.User, whotModels.Prize);
    await ensurePublicTournament(whotModels.Tournament);
    await ensureTrialBattle(whotModels.Tournament);

    const whotCounter = await whotModels.AccountCounter.findOne();
    if (!whotCounter) await whotModels.AccountCounter.create({ lastAccountId: 2000 });

    await cleanupOldGames(whotModels.GameSession);

    // Heartbeat
    startHeartbeatCleanup(matatuModels.GameSession);

    const PORT = process.env.PORT || 3000;
    server.listen(PORT, () => {
      console.log(`🚀 Server running on port ${PORT}`);
      console.log(`- Matatu WS: ws://localhost:${PORT}/matatu/ws`);
      console.log(`- Whot WS:   ws://localhost:${PORT}/whot/ws`);
    });
  } catch (err) {
    console.error('❌ Initialization error:', err);
  }
}).catch(err => console.error('❌ DB Connection Error:', err));

cron.schedule('59 23 * * 0', async () => {
    try {
        await resetWeeklyRankings(matatuModels);
    } catch (e) { console.error("Cron Error", e); }
}, { timezone: 'Africa/Nairobi' });

handleUnhandledRejection();
handleSigterm(server);

export default app;