// matchmaking.js — Queue management and ELO calculations

const queue = []; // { socketId, playerId, rating, timeControl, joinedAt }

/**
 * Add player to matchmaking queue.
 * Returns a match if a compatible opponent is found.
 */
function joinQueue(player, timeControl) {
  // Remove any existing entry for this player
  leaveQueue(player.id);

  const entry = {
    socketId: player.socketId,
    playerId: player.id,
    username: player.username,
    rating: player.rating,
    timeControl,
    joinedAt: Date.now(),
  };

  queue.push(entry);

  // Try to find a match immediately
  return findMatch(entry);
}

function leaveQueue(playerId) {
  const idx = queue.findIndex((e) => e.playerId === playerId);
  if (idx !== -1) queue.splice(idx, 1);
}

/**
 * Find an opponent for the given entry.
 * Matches by time control; within that, try to stay within 200 ELO.
 * After 10s waiting, widen the range.
 */
function findMatch(entry) {
  const now = Date.now();
  const waited = now - entry.joinedAt;
  const ratingRange = waited > 10000 ? 500 : 200;

  for (let i = 0; i < queue.length; i++) {
    const opponent = queue[i];
    if (opponent.playerId === entry.playerId) continue;
    if (opponent.timeControl !== entry.timeControl) continue;
    if (Math.abs(opponent.rating - entry.rating) > ratingRange) continue;

    // Found a match — remove both from queue
    queue.splice(i, 1);
    const myIdx = queue.findIndex((e) => e.playerId === entry.playerId);
    if (myIdx !== -1) queue.splice(myIdx, 1);

    // Assign colors randomly
    const [white, black] =
      Math.random() < 0.5
        ? [entry, opponent]
        : [opponent, entry];

    return { white, black };
  }

  return null;
}

/**
 * Calculate new ELO ratings after a game.
 * result: 1 = white wins, 0 = black wins, 0.5 = draw
 */
function calculateElo(whiteRating, blackRating, result) {
  const K = 32;
  const expectedWhite = 1 / (1 + Math.pow(10, (blackRating - whiteRating) / 400));
  const expectedBlack = 1 - expectedWhite;

  const newWhite = Math.round(whiteRating + K * (result - expectedWhite));
  const newBlack = Math.round(blackRating + K * ((1 - result) - expectedBlack));

  return {
    white: Math.max(100, newWhite),
    black: Math.max(100, newBlack),
  };
}

function getQueueSize() {
  return queue.length;
}

module.exports = { joinQueue, leaveQueue, calculateElo, getQueueSize };
