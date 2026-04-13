// gameManager.js — Creates, manages, and resolves chess games

const { Chess } = require('chess.js');
const { v4: uuidv4 } = require('uuid');
const { calculateElo } = require('./matchmaking');

const games = new Map();       // gameId -> game object
const playerGame = new Map();  // playerId -> gameId (for reconnection)
const recentGames = [];        // last 50 completed games

/**
 * Parse time control string like "5+3" -> { time: 300000, increment: 3000 }
 */
function parseTimeControl(tc) {
  const [mins, inc] = tc.split('+').map(Number);
  return {
    time: (mins || 5) * 60 * 1000,
    increment: (inc || 0) * 1000,
  };
}

function createGame(whitePlayer, blackPlayer, timeControl) {
  const id = uuidv4();
  const tc = parseTimeControl(timeControl);
  const chess = new Chess();

  const game = {
    id,
    chess,
    players: {
      white: {
        id: whitePlayer.playerId,
        socketId: whitePlayer.socketId,
        username: whitePlayer.username,
        rating: whitePlayer.rating,
      },
      black: {
        id: blackPlayer.playerId,
        socketId: blackPlayer.socketId,
        username: blackPlayer.username,
        rating: blackPlayer.rating,
      },
    },
    timers: {
      white: tc.time,
      black: tc.time,
      increment: tc.increment,
      active: null,       // 'white' | 'black' | null
      lastTick: null,
      interval: null,
    },
    moveHistory: [],
    status: 'active',     // 'active' | 'over'
    result: null,         // '1-0' | '0-1' | '1/2-1/2'
    resultReason: null,
    createdAt: Date.now(),
  };

  games.set(id, game);
  playerGame.set(whitePlayer.playerId, id);
  playerGame.set(blackPlayer.playerId, id);

  return game;
}

function getGame(gameId) {
  return games.get(gameId);
}

function getGameByPlayer(playerId) {
  const gameId = playerGame.get(playerId);
  return gameId ? games.get(gameId) : null;
}

/**
 * Attempt to make a move. Returns { ok, game, error }.
 * Validates server-side using chess.js.
 */
function makeMove(gameId, playerId, moveData) {
  const game = games.get(gameId);
  if (!game || game.status !== 'active') {
    return { ok: false, error: 'Game not active' };
  }

  // Verify it's this player's turn
  const turn = game.chess.turn() === 'w' ? 'white' : 'black';
  if (game.players[turn].id !== playerId) {
    return { ok: false, error: 'Not your turn' };
  }

  // Attempt the move
  let result;
  try {
    result = game.chess.move(moveData);
  } catch {
    return { ok: false, error: 'Illegal move' };
  }
  if (!result) return { ok: false, error: 'Illegal move' };

  // Apply increment to the player who just moved
  if (game.timers.increment > 0) {
    game.timers[turn] += game.timers.increment;
  }

  // Record move
  game.moveHistory.push({
    san: result.san,
    from: result.from,
    to: result.to,
    promotion: result.promotion,
    fen: game.chess.fen(),
    timestamp: Date.now(),
  });

  // Switch timer to opponent
  _switchTimer(game);

  // Check end conditions
  _checkGameOver(game);

  return { ok: true, game, move: result };
}

function _switchTimer(game) {
  if (game.timers.interval) clearInterval(game.timers.interval);

  const nowTurn = game.chess.turn() === 'w' ? 'white' : 'black';
  game.timers.active = nowTurn;
  game.timers.lastTick = Date.now();

  game.timers.interval = setInterval(() => {
    if (game.status !== 'active') {
      clearInterval(game.timers.interval);
      return;
    }
    const elapsed = Date.now() - game.timers.lastTick;
    game.timers.lastTick = Date.now();
    game.timers[game.timers.active] -= elapsed;

    if (game.timers[game.timers.active] <= 0) {
      game.timers[game.timers.active] = 0;
      clearInterval(game.timers.interval);
      const loser = game.timers.active;
      const winner = loser === 'white' ? 'black' : 'white';
      _endGame(game, winner === 'white' ? '1-0' : '0-1', 'timeout');
    }
  }, 200);
}

function startTimers(game) {
  // Start white's clock at the beginning
  game.timers.active = 'white';
  game.timers.lastTick = Date.now();

  game.timers.interval = setInterval(() => {
    if (game.status !== 'active') {
      clearInterval(game.timers.interval);
      return;
    }
    const elapsed = Date.now() - game.timers.lastTick;
    game.timers.lastTick = Date.now();
    game.timers[game.timers.active] -= elapsed;

    if (game.timers[game.timers.active] <= 0) {
      game.timers[game.timers.active] = 0;
      clearInterval(game.timers.interval);
      const loser = game.timers.active;
      const winner = loser === 'white' ? 'black' : 'white';
      _endGame(game, winner === 'white' ? '1-0' : '0-1', 'timeout');
    }
  }, 200);
}

function _checkGameOver(game) {
  const chess = game.chess;
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'black' : 'white'; // side that just moved
    _endGame(game, winner === 'white' ? '1-0' : '0-1', 'checkmate');
  } else if (chess.isStalemate()) {
    _endGame(game, '1/2-1/2', 'stalemate');
  } else if (chess.isInsufficientMaterial()) {
    _endGame(game, '1/2-1/2', 'insufficient material');
  } else if (chess.isThreefoldRepetition()) {
    _endGame(game, '1/2-1/2', 'threefold repetition');
  } else if (chess.isDraw()) {
    _endGame(game, '1/2-1/2', '50-move rule');
  }
}

function _endGame(game, result, reason) {
  if (game.status === 'over') return;
  if (game.timers.interval) clearInterval(game.timers.interval);

  game.status = 'over';
  game.result = result;
  game.resultReason = reason;
  game.timers.active = null;

  // Update ELO
  const eloResult = result === '1-0' ? 1 : result === '0-1' ? 0 : 0.5;
  const newRatings = calculateElo(
    game.players.white.rating,
    game.players.black.rating,
    eloResult
  );
  game.players.white.newRating = newRatings.white;
  game.players.black.newRating = newRatings.black;

  // Archive
  recentGames.unshift({
    id: game.id,
    white: game.players.white.username,
    black: game.players.black.username,
    result: game.result,
    reason: game.resultReason,
    moves: game.moveHistory.length,
    pgn: game.chess.pgn(),
    endedAt: Date.now(),
  });
  if (recentGames.length > 50) recentGames.pop();
}

function resignGame(gameId, playerId) {
  const game = games.get(gameId);
  if (!game || game.status !== 'active') return false;

  const resigningColor =
    game.players.white.id === playerId ? 'white' : 'black';
  const result = resigningColor === 'white' ? '0-1' : '1-0';
  _endGame(game, result, 'resignation');
  return true;
}

function offerDraw(gameId, playerId) {
  const game = games.get(gameId);
  if (!game || game.status !== 'active') return false;
  // Simple: just record that this player offered draw; opponent must accept
  game.drawOffer = playerId;
  return true;
}

function acceptDraw(gameId, playerId) {
  const game = games.get(gameId);
  if (!game || game.status !== 'active') return false;
  if (!game.drawOffer || game.drawOffer === playerId) return false;
  _endGame(game, '1/2-1/2', 'mutual agreement');
  return true;
}

function updateSocketId(playerId, newSocketId) {
  const gameId = playerGame.get(playerId);
  if (!gameId) return;
  const game = games.get(gameId);
  if (!game) return;
  for (const color of ['white', 'black']) {
    if (game.players[color].id === playerId) {
      game.players[color].socketId = newSocketId;
    }
  }
}

function getRecentGames() {
  return recentGames.slice(0, 20);
}

function getTimerState(game) {
  return {
    white: game.timers.white,
    black: game.timers.black,
    active: game.timers.active,
  };
}

module.exports = {
  createGame, getGame, getGameByPlayer,
  makeMove, startTimers, resignGame,
  offerDraw, acceptDraw, updateSocketId,
  getRecentGames, getTimerState,
};
