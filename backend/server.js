/*
 * server.js
 * Starts the Camel Draft backend.
 * Run it with:  npm run dev   (restarts when you save)  or  npm start
 */
require('dotenv').config();

const http = require('http');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const db = require('./src/config/db');
const { notFound, errorHandler } = require('./src/middleware/errorHandler');
const attachGameSockets = require('./src/game/socket').attach;
const { startScheduler } = require('./src/services/promotion.service');
const { startEventScheduler } = require('./src/services/event.service');

const app = express();
// Behind Render's proxy: trust the first proxy so each player is told apart by their real address (rate limiting).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 3000;

// ---------- Security headers ----------
app.use(helmet());

// ---------- CORS: only your own front end may call this API ----------
const allowedOrigins = (process.env.FRONTEND_ORIGINS || '')
  .split(',').map(s => s.trim()).filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // No origin = a tool or a server (Paystack's webhook), not a browser page.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error('This address is not allowed to use the API.'));
  }
}));

// ---------- Paystack webhook ----------
// It needs the raw, unparsed body to check Paystack's signature, so it is
// mounted HERE, before express.json().
app.use('/api/paystack', require('./src/routes/paystack.routes'));

// ---------- Body parsing and a general speed limit ----------
// The two routes that carry a profile photo may be bigger. These must come before the general parser.
app.use('/api/auth/signup/start', express.json({ limit: '300kb' }));
app.use('/api/players/me/picture', express.json({ limit: '300kb' }));
app.use(express.json({ limit: '100kb' }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false }));

// ---------- Photos saved on this computer (development only, when Supabase Storage is not set up) ----------
app.use('/uploads', (req, res, next) => { res.set('Cross-Origin-Resource-Policy', 'cross-origin'); next(); },
  express.static(require('path').join(__dirname, 'uploads'), { index: false, dotfiles: 'deny' }));

// ---------- Routes ----------
app.get('/api/health', async (req, res) => {
  try {
    await db.query('select 1');
    res.json({ ok: true, database: true });
  } catch (err) {
    res.status(500).json({ ok: false, database: false });
  }
});

app.use('/api/auth',         require('./src/routes/auth.routes'));
app.use('/api/players',      require('./src/routes/player.routes'));
app.use('/api/trophies',     require('./src/routes/trophy.routes'));
app.use('/api/wallet',       require('./src/routes/wallet.routes'));
app.use('/api/transactions', require('./src/routes/transaction.routes'));
app.use('/api/leaderboard',  require('./src/routes/leaderboard.routes'));
app.use('/api/events',       require('./src/routes/event.routes'));

// ---------- Unknown address and errors ----------
app.use(notFound);
app.use(errorHandler);

// ---------- Start ----------
// (When another file require()s server.js, for example a test, the server is not started.)
if (require.main === module) {
  try { require('./src/utils/token').secret(); }       // stops early if JWT_SECRET is missing
  catch (err) { console.error(err.message); process.exit(1); }

  const server = http.createServer(app);
  attachGameSockets(server);                            // the live game server shares the same port
  startScheduler();
  startEventScheduler();                                     // the Sunday Special and other events
  server.listen(PORT, async () => {
    console.log(`Camel Draft backend running on http://localhost:${PORT}`);
    try {
      await db.query('select 1');
      console.log('Connected to the database.');
    } catch (err) {
      console.error('Could not connect to the database:', err.message);
    }
  });
}

process.on('unhandledRejection', err => console.error('Unhandled error:', err));

app.attachGameSockets = attachGameSockets;          // lets a test start the game server too
module.exports = app;
