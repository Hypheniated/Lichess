// board.js — Board rendering, drag-drop, click-to-move

(function () {
  const PIECE_UNICODE = {
    wK: '♔', wQ: '♕', wR: '♖', wB: '♗', wN: '♘', wP: '♙',
    bK: '♚', bQ: '♛', bR: '♜', bB: '♝', bN: '♞', bP: '♟',
  };

  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

  let boardEl = null;
  let chess = null;
  let playerColor = 'white'; // 'white' | 'black'
  let flipped = false;
  let selectedSquare = null;
  let legalMoves = [];
  let lastMove = null;
  let onMoveCallback = null;
  let pendingPromotion = null;
  let interactable = true;

  function init(containerEl, chessInstance, color, onMove) {
    boardEl = containerEl;
    chess = chessInstance;
    playerColor = color || 'white';
    flipped = color === 'black';
    onMoveCallback = onMove;
    render();
    bindEvents();
  }

  function setChess(chessInstance) {
    chess = chessInstance;
  }

  function setInteractable(val) {
    interactable = val;
  }

  function setFlipped(val) {
    flipped = val;
    render();
  }

  function setLastMove(from, to) {
    lastMove = { from, to };
  }

  function render() {
    if (!boardEl) return;
    boardEl.innerHTML = '';

    const ranks = flipped
      ? [1, 2, 3, 4, 5, 6, 7, 8]
      : [8, 7, 6, 5, 4, 3, 2, 1];
    const files = flipped
      ? ['h', 'g', 'f', 'e', 'd', 'c', 'b', 'a']
      : ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

    for (const rank of ranks) {
      for (const file of files) {
        const sq = file + rank;
        const cell = document.createElement('div');
        cell.className = 'square';
        cell.dataset.sq = sq;

        // Color
        const fileIdx = FILES.indexOf(file);
        const isDark = (fileIdx + rank) % 2 === 0;
        cell.classList.add(isDark ? 'dark' : 'light');

        // Highlights
        if (lastMove && (sq === lastMove.from || sq === lastMove.to)) {
          cell.classList.add('last-move');
        }
        if (selectedSquare === sq) cell.classList.add('selected');
        if (legalMoves.includes(sq)) cell.classList.add('legal-move');

        // Check highlight
        if (chess) {
          const board = chess.board();
          const piece = getPieceAt(sq);
          if (piece && piece.type === 'k' && chess.inCheck()) {
            const turn = chess.turn();
            if (piece.color === turn) cell.classList.add('in-check');
          }
        }

        // Piece
        const piece = chess ? getPieceAt(sq) : null;
        if (piece) {
          const pieceEl = document.createElement('div');
          pieceEl.className = 'piece';
          pieceEl.dataset.sq = sq;
          const key = piece.color + piece.type.toUpperCase();
          pieceEl.textContent = PIECE_UNICODE[key] || '';
          pieceEl.draggable = true;
          cell.appendChild(pieceEl);
        }

        // Coordinates
        if (file === (flipped ? 'h' : 'a')) {
          const coord = document.createElement('span');
          coord.className = 'coord rank-coord';
          coord.textContent = rank;
          cell.appendChild(coord);
        }
        if (rank === (flipped ? 8 : 1)) {
          const coord = document.createElement('span');
          coord.className = 'coord file-coord';
          coord.textContent = file;
          cell.appendChild(coord);
        }

        boardEl.appendChild(cell);
      }
    }
  }

  function getPieceAt(sq) {
    if (!chess) return null;
    return chess.get(sq);
  }

  function bindEvents() {
    boardEl.addEventListener('click', handleClick);
    boardEl.addEventListener('dragstart', handleDragStart);
    boardEl.addEventListener('dragover', handleDragOver);
    boardEl.addEventListener('drop', handleDrop);
    boardEl.addEventListener('dragend', handleDragEnd);
  }

  function handleClick(e) {
    if (!interactable) return;
    const sq = e.target.dataset.sq || e.target.closest('[data-sq]')?.dataset.sq;
    if (!sq) return;

    if (pendingPromotion) return; // block moves during promotion dialog

    if (selectedSquare) {
      if (legalMoves.includes(sq)) {
        attemptMove(selectedSquare, sq);
      } else {
        // Select new square if it has our piece
        const piece = getPieceAt(sq);
        const myColor = playerColor === 'white' ? 'w' : 'b';
        if (piece && piece.color === myColor) {
          selectSquare(sq);
        } else {
          clearSelection();
        }
      }
    } else {
      const piece = getPieceAt(sq);
      const myColor = playerColor === 'white' ? 'w' : 'b';
      if (piece && piece.color === myColor && chess.turn() === myColor) {
        selectSquare(sq);
      }
    }
  }

  function selectSquare(sq) {
    selectedSquare = sq;
    legalMoves = chess.moves({ square: sq, verbose: true }).map((m) => m.to);
    render();
  }

  function clearSelection() {
    selectedSquare = null;
    legalMoves = [];
    render();
  }

  function attemptMove(from, to) {
    // Check for promotion
    const piece = getPieceAt(from);
    const isPromotion =
      piece &&
      piece.type === 'p' &&
      ((piece.color === 'w' && to[1] === '8') ||
        (piece.color === 'b' && to[1] === '1'));

    if (isPromotion) {
      showPromotionDialog(from, to, piece.color);
    } else {
      executeMove(from, to);
    }
  }

  function executeMove(from, to, promotion) {
    clearSelection();
    const moveData = { from, to };
    if (promotion) moveData.promotion = promotion;

    // Optimistic local move (will be validated server-side)
    if (onMoveCallback) onMoveCallback(moveData);
  }

  function showPromotionDialog(from, to, color) {
    pendingPromotion = { from, to };

    const pieces = color === 'w'
      ? [['q', '♕'], ['r', '♖'], ['b', '♗'], ['n', '♘']]
      : [['q', '♛'], ['r', '♜'], ['b', '♝'], ['n', '♞']];

    const dialog = document.createElement('div');
    dialog.id = 'promotion-dialog';
    dialog.innerHTML = `<div class="promotion-title">Promote to:</div>`;

    pieces.forEach(([type, symbol]) => {
      const btn = document.createElement('button');
      btn.className = 'promo-btn';
      btn.textContent = symbol;
      btn.onclick = () => {
        document.getElementById('promotion-dialog')?.remove();
        const { from: f, to: t } = pendingPromotion;
        pendingPromotion = null;
        clearSelection();
        executeMove(f, t, type);
      };
      dialog.appendChild(btn);
    });

    document.body.appendChild(dialog);
  }

  // ── Drag & Drop ──────────────────────────────────────────────────────────

  let dragFrom = null;

  function handleDragStart(e) {
    if (!interactable) { e.preventDefault(); return; }
    const sq = e.target.dataset.sq;
    if (!sq) return;
    const piece = getPieceAt(sq);
    const myColor = playerColor === 'white' ? 'w' : 'b';
    if (!piece || piece.color !== myColor || chess.turn() !== myColor) {
      e.preventDefault();
      return;
    }
    dragFrom = sq;
    selectSquare(sq);
    e.dataTransfer.effectAllowed = 'move';
    e.target.classList.add('dragging');
  }

  function handleDragOver(e) {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }

  function handleDrop(e) {
    e.preventDefault();
    const sq = e.target.dataset.sq || e.target.closest('[data-sq]')?.dataset.sq;
    if (sq && dragFrom && legalMoves.includes(sq)) {
      attemptMove(dragFrom, sq);
    } else {
      clearSelection();
    }
    dragFrom = null;
  }

  function handleDragEnd(e) {
    e.target.classList.remove('dragging');
    if (dragFrom) {
      dragFrom = null;
      clearSelection();
    }
  }

  // ── Captured Pieces ──────────────────────────────────────────────────────

  function getCapturedPieces(chessInstance) {
    if (!chessInstance) return { white: [], black: [] };
    const history = chessInstance.history({ verbose: true });
    const captured = { white: [], black: [] }; // pieces captured BY each color
    for (const move of history) {
      if (move.captured) {
        const capturingColor = move.color === 'w' ? 'white' : 'black';
        captured[capturingColor].push(move.captured);
      }
    }
    return captured;
  }

  function renderCapturedPieces(containerId, pieces) {
    const el = document.getElementById(containerId);
    if (!el) return;
    const order = ['q', 'r', 'b', 'n', 'p'];
    const colorForPiece = containerId.includes('black') ? 'b' : 'w';
    el.innerHTML = pieces
      .sort((a, b) => order.indexOf(a) - order.indexOf(b))
      .map(p => {
        const key = colorForPiece + p.toUpperCase();
        return `<span class="captured-piece">${PIECE_UNICODE[key] || ''}</span>`;
      })
      .join('');
  }

  // ── Public API ────────────────────────────────────────────────────────────

  function applyMove(chessInstance, from, to) {
    chess = chessInstance;
    lastMove = { from, to };
    selectedSquare = null;
    legalMoves = [];
    render();
  }

  function flipBoard() {
    flipped = !flipped;
    render();
  }

  window.ChessBoard = {
    init, render, applyMove, setChess,
    setLastMove, setInteractable, flipBoard, setFlipped,
    getCapturedPieces, renderCapturedPieces,
  };
})();
