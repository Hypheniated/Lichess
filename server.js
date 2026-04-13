// server.js — Express + Socket.IO server

const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { v4: uuidv4 } = require('uuid');

const matchmaking = require('./matchmaking');
const gameManager = require('./gameManager');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 5000,
});

app.use(express.static(path.join(__dirname, '../frontend')));
app.use(express.json());

// In-memory player store: playerId -> playerData
const players = new Map();

// ─── Helper ──────────────────────────────────────────────────────────────────

function broadcastTimers(game) {
  const timerState = gameManager.getTimerState(game);
  for (const color of ['white', 'black']) {
    const p = game.players[color];
    const sock = io.sockets.sockets.get(p.socketId);
    if (sock) sock.emit('timerUpdate', timerState);
  }
  // Also broadcast to spectators
  io.to(`game:${game.id}`).emit('timerUpdate', timerState);
}

function broadcastGameOver(game) {
  const payload = {
    result: game.result,
    reason: game.resultReason,
    ratings: {
      white: { old: game.players.white.rating, new: game.players.white.newRating },
      black: { old: game.players.black.rating, new: game.players.black.newRating },
    },
  };
  io.to(`game:${game.id}`).emit('gameOver', payload);
}

// Set up recurring timer broadcast for active games
setInterval(() => {
  for (const [, game] of gameManager.getGame ? [] : []) {
    // Using a different approach — timer updates are event-driven from gameManager
  }
}, 500);

// ─── Socket.IO Events ────────────────────────────────────────────────────────

io.on('connection', (socket) => {
  console.log(`[CONNECT] ${socket.id}`);

  // ── Register / Login ──────────────────────────────────────────────────────

  socket.on('register', ({ username, playerId }) => {
    let pid = playerId;
    let player;

    if (pid && players.has(pid)) {
      // Returning player — update socket
      player = players.get(pid);
      player.socketId = socket.id;
      gameManager.updateSocketId(pid, socket.id);
      console.log(`[RECONNECT] ${player.username} (${pid})`);
    } else {
      // New player
      pid = uuidv4();
      player = {
        id: pid,
        socketId: socket.id,
        username: username || `Player${Math.floor(Math.random() * 9999)}`,
        rating: 1200,
      };
      players.set(pid, player);
      console.log(`[NEW PLAYER] ${player.username} (${pid})`);
    }

    socket.data.playerId = pid;
    socket.emit('registered', { playerId: pid, username: player.username, rating: player.rating });

    // Check if player has an ongoing game
    const ongoingGame = gameManager.getGameByPlayer(pid);
    if (ongoingGame && ongoingGame.status === 'active') {
      socket.join(`game:${ongoingGame.id}`);
      const color = ongoingGame.players.white.id === pid ? 'white' : 'black';
      socket.emit('reconnectedToGame', {
        gameId: ongoingGame.id,
        color,
        fen: ongoingGame.chess.fen(),
        moveHistory: ongoingGame.moveHistory,
        timers: gameManager.getTimerState(ongoingGame),
        players: {
          white: { username: ongoingGame.players.white.username, rating: ongoingGame.players.white.rating },
          black: { username: ongoingGame.players.black.username, rating: ongoingGame.players.black.rating },
        },
      });
    }
  });

  // ── Matchmaking ───────────────────────────────────────────────────────────

  socket.on('joinQueue', ({ timeControl }) => {
    const pid = socket.data.playerId;
    if (!pid) return socket.emit('error', { message: 'Not registered' });

    const player = players.get(pid);
    if (!player) return socket.emit('error', { message: 'Player not found' });

    player.socketId = socket.id; // refresh
    const tc = timeControl || '5+3';

    const match = matchmaking.joinQueue(player, tc);
    if (match) {
      _startMatch(match.white, match.black, tc);
    } else {
      socket.emit('queueJoined', { timeControl: tc });
    }
  });

  socket.on('leaveQueue', () => {
    const pid = socket.data.playerId;
    if (pid) matchmaking.leaveQueue(pid);
    socket.emit('queueLeft');
  });

  // ── Game Actions ──────────────────────────────────────────────────────────

  socket.on('move', ({ gameId, move }) => {
    const pid = socket.data.playerId;
    const result = gameManager.makeMove(gameId, pid, move);

    if (!result.ok) {
      return socket.emit('invalidMove', { error: result.error });
    }

    const game = result.game;

    // Broadcast move to everyone in the game room
    io.to(`game:${gameId}`).emit('moveMade', {
      move: result.move,
      fen: game.chess.fen(),
      moveHistory: game.moveHistory,
      timers: gameManager.getTimerState(game),
      inCheck: game.chess.inCheck ? game.chess.inCheck() : game.chess.isCheck(),
    });

    if (game.status === 'over') {
      broadcastGameOver(game);
    }
  });

  socket.on('resign', ({ gameId }) => {
    const pid = socket.data.playerId;
    const success = gameManager.resignGame(gameId, pid);
    if (success) {
      const game = gameManager.getGame(gameId);
      broadcastGameOver(game);
    }
  });

  socket.on('offerDraw', ({ gameId }) => {
    const pid = socket.data.playerId;
    const game = gameManager.getGame(gameId);
    if (!game) return;
    gameManager.offerDraw(gameId, pid);
    // Tell the opponent
    const opponentColor = game.players.white.id === pid ? 'black' : 'white';
    const opponentSocket = io.sockets.sockets.get(game.players[opponentColor].socketId);
    if (opponentSocket) opponentSocket.emit('drawOffered');
  });

  socket.on('acceptDraw', ({ gameId }) => {
    const pid = socket.data.playerId;
    const success = gameManager.acceptDraw(gameId, pid);
    if (success) {
      const game = gameManager.getGame(gameId);
      broadcastGameOver(game);
    }
  });

  socket.on('declineDraw', ({ gameId }) => {
    const pid = socket.data.playerId;
    const game = gameManager.getGame(gameId);
    if (!game) return;
    game.drawOffer = null;
    const offererColor = game.players.white.id === pid ? 'black' : 'white';
    const offererSocket = io.sockets.sockets.get(game.players[offererColor].socketId);
    if (offererSocket) offererSocket.emit('drawDeclined');
  });

  // ── Spectate ──────────────────────────────────────────────────────────────

  socket.on('spectate', ({ gameId }) => {
    const game = gameManager.getGame(gameId);
    if (!game) return socket.emit('error', { message: 'Game not found' });
    socket.join(`game:${gameId}`);
    socket.emit('spectating', {
      fen: game.chess.fen(),
      moveHistory: game.moveHistory,
      timers: gameManager.getTimerState(game),
      players: {
        white: { username: game.players.white.username, rating: game.players.white.rating },
        black: { username: game.players.black.username, rating: game.players.black.rating },
      },
      status: game.status,
    });
  });

  // ── Chat ──────────────────────────────────────────────────────────────────

  socket.on('chatMessage', ({ gameId, message }) => {
    const pid = socket.data.playerId;
    const player = players.get(pid);
    if (!player || !message || message.length > 200) return;
    io.to(`game:${gameId}`).emit('chatMessage', {
      username: player.username,
      message: message.trim(),
      timestamp: Date.now(),
    });
  });

  // ── Disconnect ────────────────────────────────────────────────────────────

  socket.on('disconnect', () => {
    const pid = socket.data.playerId;
    console.log(`[DISCONNECT] ${socket.id} (player: ${pid})`);
    if (pid) matchmaking.leaveQueue(pid);
  });
});

// ─── Start a Match ────────────────────────────────────────────────────────────

function _startMatch(white, black, timeControl) {
  // Refresh socket IDs from live players map
  const whitePlayer = players.get(white.playerId) || white;
  const blackPlayer = players.get(black.playerId) || black;

  const game = gameManager.createGame(
    { ...white, socketId: whitePlayer.socketId },
    { ...black, socketId: blackPlayer.socketId },
    timeControl
  );

  const whiteSock = io.sockets.sockets.get(whitePlayer.socketId);
  const blackSock = io.sockets.sockets.get(blackPlayer.socketId);

  if (!whiteSock || !blackSock) {
    console.warn('[MATCH] One or both players disconnected before game start');
    return;
  }

  whiteSock.join(`game:${game.id}`);
  blackSock.join(`game:${game.id}`);

  const gameInfo = {
    gameId: game.id,
    fen: game.chess.fen(),
    timers: gameManager.getTimerState(game),
    players: {
      white: { username: game.players.white.username, rating: game.players.white.rating },
      black: { username: game.players.black.username, rating: game.players.black.rating },
    },
  };

  whiteSock.emit('matchFound', { ...gameInfo, color: 'white' });
  blackSock.emit('matchFound', { ...gameInfo, color: 'black' });

  // Start timers and set up periodic broadcast
  gameManager.startTimers(game);

  const timerInterval = setInterval(() => {
    if (game.status === 'over') {
      clearInterval(timerInterval);
      return;
    }
    io.to(`game:${game.id}`).emit('timerUpdate', gameManager.getTimerState(game));
    if (game.status === 'over') {
      clearInterval(timerInterval);
      broadcastGameOver(game);
    }
  }, 500);

  console.log(`[MATCH] ${white.username} vs ${black.username} | ${timeControl} | Game ${game.id}`);
}

// ─── REST API ─────────────────────────────────────────────────────────────────

app.get('/api/recent-games', (req, res) => {
  res.json(gameManager.getRecentGames());
});

app.get('/api/game/:id', (req, res) => {
  const game = gameManager.getGame(req.params.id);
  if (!game) return res.status(404).json({ error: 'Not found' });
  res.json({
    id: game.id,
    fen: game.chess.fen(),
    pgn: game.chess.pgn(),
    result: game.result,
    reason: game.resultReason,
    players: {
      white: { username: game.players.white.username, rating: game.players.white.rating },
      black: { username: game.players.black.username, rating: game.players.black.rating },
    },
  });
});

// ─── Start Server ─────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Chess server running on http://localhost:${PORT}`);
});
