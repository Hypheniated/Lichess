// game.js — Game state, UI updates, analysis mode

(function () {
  let currentGame = null;
  let myColor = null;
  let myPlayerId = null;
  let isAnalysisMode = false;
  let analysisMoves = [];
  let chess = null;

  // ─── Init ─────────────────────────────────────────────────────────────────

  function init() {
    chess = new Chess();
    ChessSocket.connect();

    myPlayerId = localStorage.getItem('chess_player_id');
    const myUsername = localStorage.getItem('chess_username') || promptUsername();

    ChessSocket.on('registered', ({ playerId, username, rating }) => {
      myPlayerId = playerId;
      localStorage.setItem('chess_player_id', playerId);
      localStorage.setItem('chess_username', username);
      document.getElementById('my-username').textContent = username;
      document.getElementById('my-rating').textContent = rating;
    });

    ChessSocket.register(myUsername, myPlayerId);

    const boardEl = document.getElementById('chess-board');
    ChessBoard.init(boardEl, chess, 'white', handleBoardMove);

    bindUIEvents();
    bindSocketEvents();
  }

  function promptUsername() {
    const stored = localStorage.getItem('chess_username');
    if (stored) return stored;
    let name = prompt('Choose a username:');
    if (!name || !name.trim()) name = 'Player' + Math.floor(Math.random() * 9999);
    name = name.trim().slice(0, 20);
    localStorage.setItem('chess_username', name);
    return name;
  }

  // ─── UI Bindings ──────────────────────────────────────────────────────────

  function bindUIEvents() {
    document.querySelectorAll('.time-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tc = btn.dataset.tc;
        document.querySelectorAll('.time-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        ChessSocket.joinQueue(tc);
        showScreen('lobby');
        document.getElementById('queue-status').textContent = `Finding a ${tc} game...`;
        document.getElementById('queue-status').classList.add('searching');
      });
    });

    document.getElementById('cancel-queue')?.addEventListener('click', () => {
      ChessSocket.leaveQueue();
      showScreen('home');
    });

    document.getElementById('resign-btn')?.addEventListener('click', () => {
      if (currentGame && confirm('Resign this game?')) {
        ChessSocket.resign(currentGame.gameId);
      }
    });

    document.getElementById('draw-btn')?.addEventListener('click', () => {
      if (currentGame) ChessSocket.offerDraw(currentGame.gameId);
    });

    document.getElementById('flip-btn')?.addEventListener('click', () => {
      ChessBoard.flipBoard();
    });

    document.getElementById('analysis-btn')?.addEventListener('click', enterAnalysisMode);

    document.getElementById('undo-btn')?.addEventListener('click', () => {
      if (isAnalysisMode) undoAnalysis();
    });

    document.getElementById('chat-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('chat-input');
      const msg = input.value.trim();
      if (msg && currentGame) {
        ChessSocket.sendChat(currentGame.gameId, msg);
        input.value = '';
      }
    });

    document.getElementById('export-pgn')?.addEventListener('click', exportPGN);
    document.getElementById('new-game-btn')?.addEventListener('click', () => showScreen('home'));
  }

  // ─── Socket Bindings ──────────────────────────────────────────────────────

  function bindSocketEvents() {
    ChessSocket.on('queueJoined', () => {
      document.getElementById('queue-status').textContent = 'Waiting for opponent...';
    });

    ChessSocket.on('matchFound', startGame);
    ChessSocket.on('reconnectedToGame', (d) => startGame({ ...d, reconnected: true }));

    ChessSocket.on('moveMade', ({ move, fen, moveHistory, timers, inCheck }) => {
      chess.load(fen);
      ChessBoard.applyMove(chess, move.from, move.to);
      updateMoveList(moveHistory);
      updateTimers(timers);
      updateStatus();
      updateCapturedPieces();
      if (inCheck) flashCheck();
    });

    ChessSocket.on('invalidMove', ({ error }) => {
      console.warn('Invalid move:', error);
      if (currentGame) chess.load(currentGame.lastFen || chess.fen());
      ChessBoard.setChess(chess);
      ChessBoard.render();
    });

    ChessSocket.on('timerUpdate', updateTimers);

    ChessSocket.on('gameOver', ({ result, reason, ratings }) => {
      endGame(result, reason, ratings);
    });

    ChessSocket.on('drawOffered', () => {
      if (confirm('Opponent offers a draw. Accept?')) {
        ChessSocket.acceptDraw(currentGame.gameId);
      } else {
        ChessSocket.declineDraw(currentGame.gameId);
      }
    });

    ChessSocket.on('drawDeclined', () => showToast('Draw offer declined.'));
    ChessSocket.on('chatMessage', ({ username, message }) => appendChat(username, message));
  }

  // ─── Game Flow ────────────────────────────────────────────────────────────

  function startGame(data) {
    currentGame = data;
    myColor = data.color;
    isAnalysisMode = false;

    chess = new Chess();
    if (data.fen) chess.load(data.fen);
    currentGame.lastFen = data.fen || chess.fen();

    ChessBoard.setChess(chess);
    ChessBoard.setFlipped(myColor === 'black');
    ChessBoard.setInteractable(true);
    ChessBoard.render();

    const bottom = myColor === 'white' ? data.players.white : data.players.black;
    const top    = myColor === 'white' ? data.players.black : data.players.white;
    updatePlayerDisplay('bottom', bottom.username, bottom.rating);
    updatePlayerDisplay('top',    top.username,    top.rating);

    if (data.moveHistory?.length) updateMoveList(data.moveHistory);
    else document.getElementById('move-list').innerHTML = '';

    if (data.timers) updateTimers(data.timers);

    clearCaptures();
    clearChat();
    showScreen('game');
    updateStatus();

    document.getElementById('resign-btn').disabled = false;
    document.getElementById('draw-btn').disabled = false;
    document.getElementById('new-game-btn').style.display = 'none';
    document.getElementById('export-pgn').style.display = 'none';
    document.getElementById('analysis-controls').style.display = 'none';
    document.getElementById('game-status').className = 'game-status';
  }

  function handleBoardMove(moveData) {
    if (!currentGame) return;

    if (isAnalysisMode) {
      doAnalysisMove(moveData);
      return;
    }

    const myTurn = (chess.turn() === 'w' && myColor === 'white') ||
                   (chess.turn() === 'b' && myColor === 'black');
    if (!myTurn) return;

    const result = chess.move(moveData);
    if (result) {
      currentGame.lastFen = chess.fen();
      ChessBoard.applyMove(chess, moveData.from, moveData.to);
      updateCapturedPieces();
      updateStatus();
      ChessSocket.sendMove(currentGame.gameId, moveData);
    }
  }

  function endGame(result, reason, ratings) {
    if (currentGame) currentGame.lastFen = chess.fen();
    ChessBoard.setInteractable(false);

    const msgs = {
      checkmate:               result === '1-0' ? '♔ White wins by checkmate!' : '♚ Black wins by checkmate!',
      timeout:                 result === '1-0' ? 'White wins on time!' : 'Black wins on time!',
      resignation:             result === '1-0' ? 'Black resigned. White wins!' : 'White resigned. Black wins!',
      stalemate:               'Stalemate — Draw!',
      'insufficient material': 'Draw — Insufficient material',
      'threefold repetition':  'Draw — Threefold repetition',
      '50-move rule':          'Draw — 50-move rule',
      'mutual agreement':      'Draw by agreement',
    };

    const statusEl = document.getElementById('game-status');
    statusEl.textContent = msgs[reason] || `Game over: ${result}`;
    statusEl.className = 'game-status over';

    if (ratings && myColor) {
      const r = ratings[myColor];
      if (r) {
        const diff = r.new - r.old;
        showToast(`Rating: ${r.old} → ${r.new} (${diff >= 0 ? '+' : ''}${diff})`);
        document.getElementById('my-rating').textContent = r.new;
      }
    }

    document.getElementById('resign-btn').disabled = true;
    document.getElementById('draw-btn').disabled = true;
    document.getElementById('new-game-btn').style.display = 'block';
    document.getElementById('export-pgn').style.display = 'block';
  }

  // ─── Analysis Mode ────────────────────────────────────────────────────────

  function enterAnalysisMode() {
    isAnalysisMode = true;
    analysisMoves = chess.history({ verbose: true });
    ChessBoard.setInteractable(true);
    document.getElementById('analysis-controls').style.display = 'flex';
    document.getElementById('game-status').textContent = '🔍 Analysis mode';
    showToast('Analysis mode — explore freely');
  }

  function doAnalysisMove(moveData) {
    const result = chess.move(moveData);
    if (result) {
      analysisMoves.push(result);
      ChessBoard.applyMove(chess, moveData.from, moveData.to);
      updateMoveListFromSans(analysisMoves.map(m => m.san));
    }
  }

  function undoAnalysis() {
    if (!chess.history().length) return;
    chess.undo();
    analysisMoves.pop();
    ChessBoard.setChess(chess);
    ChessBoard.render();
    updateMoveListFromSans(analysisMoves.map(m => m.san));
  }

  // ─── Captured Pieces ──────────────────────────────────────────────────────

  function clearCaptures() {
    const t = document.getElementById('captured-top');
    const b = document.getElementById('captured-bottom');
    if (t) t.innerHTML = '';
    if (b) b.innerHTML = '';
  }

  function updateCapturedPieces() {
    const UNICODE = {
      wK:'♔',wQ:'♕',wR:'♖',wB:'♗',wN:'♘',wP:'♙',
      bK:'♚',bQ:'♛',bR:'♜',bB:'♝',bN:'♞',bP:'♟',
    };
    const order = ['q','r','b','n','p'];

    const history = chess.history({ verbose: true });
    const capturedByWhite = [];
    const capturedByBlack = [];
    for (const m of history) {
      if (m.captured) {
        if (m.color === 'w') capturedByWhite.push(m.captured);
        else capturedByBlack.push(m.captured);
      }
    }

    // Top = opponent's captured pieces; bottom = mine
    const topList    = myColor === 'white' ? capturedByBlack : capturedByWhite;
    const bottomList = myColor === 'white' ? capturedByWhite : capturedByBlack;
    const topColor   = myColor === 'white' ? 'b' : 'w';
    const botColor   = myColor === 'white' ? 'w' : 'b';

    function render(id, list, color) {
      const el = document.getElementById(id);
      if (!el) return;
      el.innerHTML = list
        .sort((a,b) => order.indexOf(a) - order.indexOf(b))
        .map(p => `<span class="cap-piece">${UNICODE[color + p.toUpperCase()] || ''}</span>`)
        .join('');
    }

    render('captured-top',    topList,    topColor);
    render('captured-bottom', bottomList, botColor);
  }

  // ─── UI Helpers ───────────────────────────────────────────────────────────

  function updateStatus() {
    const el = document.getElementById('game-status');
    if (!el || !chess) return;
    if (chess.isCheck()) {
      el.textContent = chess.turn() === 'w' ? '⚠ White is in check' : '⚠ Black is in check';
      el.className = 'game-status check';
    } else {
      el.textContent = (chess.turn() === 'w' ? 'White' : 'Black') + ' to move';
      el.className = 'game-status';
    }
  }

  function flashCheck() {
    const b = document.getElementById('chess-board');
    b.classList.add('check-flash');
    setTimeout(() => b.classList.remove('check-flash'), 600);
  }

  function updateTimers(timers) {
    const wEl = document.getElementById('timer-white');
    const bEl = document.getElementById('timer-black');
    if (!wEl || !bEl) return;

    wEl.textContent = fmt(timers.white);
    bEl.textContent = fmt(timers.black);
    wEl.classList.toggle('active-clock', timers.active === 'white');
    bEl.classList.toggle('active-clock', timers.active === 'black');
    wEl.classList.toggle('low-time', timers.white < 10000 && timers.active === 'white');
    bEl.classList.toggle('low-time', timers.black < 10000 && timers.active === 'black');
  }

  function fmt(ms) {
    if (ms <= 0) return '0:00';
    const s = Math.ceil(ms / 1000);
    return `${Math.floor(s/60)}:${(s%60).toString().padStart(2,'0')}`;
  }

  function updatePlayerDisplay(pos, username, rating) {
    const el = document.getElementById(`player-${pos}`);
    if (!el) return;
    el.querySelector('.player-name').textContent = username;
    el.querySelector('.player-rating').textContent = rating;
  }

  function updateMoveList(history) {
    updateMoveListFromSans(history.map(m => m.san));
  }

  function updateMoveListFromSans(sans) {
    const list = document.getElementById('move-list');
    if (!list) return;
    list.innerHTML = '';
    for (let i = 0; i < sans.length; i += 2) {
      const row = document.createElement('div');
      row.className = 'move-row';
      row.innerHTML =
        `<span class="move-num">${Math.floor(i/2)+1}.</span>` +
        `<span class="move-san">${sans[i] || ''}</span>` +
        `<span class="move-san">${sans[i+1] || ''}</span>`;
      list.appendChild(row);
    }
    list.scrollTop = list.scrollHeight;
  }

  function appendChat(username, message) {
    const el = document.getElementById('chat-messages');
    if (!el) return;
    const d = document.createElement('div');
    d.className = 'chat-msg';
    d.innerHTML = `<span class="chat-user">${esc(username)}:</span> ${esc(message)}`;
    el.appendChild(d);
    el.scrollTop = el.scrollHeight;
  }

  function clearChat() {
    const el = document.getElementById('chat-messages');
    if (el) el.innerHTML = '';
  }

  function showScreen(name) {
    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.getElementById(`screen-${name}`)?.classList.add('active');
  }

  function showToast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    setTimeout(() => t.classList.remove('show'), 3000);
  }

  function exportPGN() {
    const blob = new Blob([chess.pgn()], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'game.pgn';
    a.click();
  }

  function esc(s) {
    return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  document.addEventListener('DOMContentLoaded', init);
  window.ChessGame = { enterAnalysisMode };
})();
