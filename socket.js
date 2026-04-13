// socket.js — WebSocket client wrapper

let socket = null;
const handlers = {};

function connect() {
  socket = io();

  socket.onAny((event, ...args) => {
    if (handlers[event]) {
      handlers[event].forEach((fn) => fn(...args));
    }
  });

  socket.on('connect', () => {
    console.log('[Socket] Connected:', socket.id);
    if (handlers['connect']) handlers['connect'].forEach((fn) => fn());
  });

  socket.on('disconnect', () => {
    console.log('[Socket] Disconnected');
    if (handlers['disconnect']) handlers['disconnect'].forEach((fn) => fn());
  });
}

function on(event, fn) {
  if (!handlers[event]) handlers[event] = [];
  handlers[event].push(fn);
}

function off(event, fn) {
  if (!handlers[event]) return;
  handlers[event] = handlers[event].filter((h) => h !== fn);
}

function emit(event, data) {
  if (socket) socket.emit(event, data);
}

function register(username, playerId) {
  emit('register', { username, playerId });
}

function joinQueue(timeControl) {
  emit('joinQueue', { timeControl });
}

function leaveQueue() {
  emit('leaveQueue');
}

function sendMove(gameId, move) {
  emit('move', { gameId, move });
}

function resign(gameId) {
  emit('resign', { gameId });
}

function offerDraw(gameId) {
  emit('offerDraw', { gameId });
}

function acceptDraw(gameId) {
  emit('acceptDraw', { gameId });
}

function declineDraw(gameId) {
  emit('declineDraw', { gameId });
}

function sendChat(gameId, message) {
  emit('chatMessage', { gameId, message });
}

window.ChessSocket = {
  connect, on, off, emit,
  register, joinQueue, leaveQueue,
  sendMove, resign, offerDraw, acceptDraw, declineDraw,
  sendChat,
};
