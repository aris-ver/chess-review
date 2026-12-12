// The Lichess opening explorer (explorer.lichess.ovh/lichess): the moves real players make in a position, counted
// over Lichess's games and filtered by rating band and time control. The opening trainer (opening-trainer.js) uses it
// for the replies players at your level make, and for what strong players make.
//
// The explorer only answers requests carrying a Lichess API token (any personal token, no scopes). It is the user's
// own, kept in a file of its own (routes-trainer.js TOKEN_FILE) and never sent anywhere but to Lichess. It answers CORS, so
// the web build's worker asks it directly, as the desktop app does.
//
// Answers are kept in memory per (position, ratings, speeds) for the session: a drill revisits the same opening
// positions over and over. Lichess asks for one request at a time, and a minute's pause after a 429, so requests run
// one after another and a 429 blocks the next minute's.

import { fenKey } from '../core/fen.js';

export const EXPLORER_URL = 'https://explorer.lichess.ovh/lichess';
/** Lichess's rating buckets: each value is the lower bound of a band running up to the next one (2500 = 2500+). */
export const BANDS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];
export const SPEEDS = ['blitz', 'rapid', 'classical'];
export const CACHE_MAX = 5000;
export const BLOCK_MS = 60_000;
export const TIMEOUT_MS = 20_000;

/** No token set, or Lichess refused it. */
export class NoToken extends Error {}
/** Lichess unreachable, slowing us down, or answering an error. */
export class ExplorerError extends Error {}

export function bandLabel(lo) {
  const i = BANDS.indexOf(lo);
  return i === BANDS.length - 1 ? `${lo}+` : `${lo}–${BANDS[i + 1] - 1}`;
}

/** The explorer's answer as the trainer uses it: {total, moves: [{uci, san, games, share, white, draws, black,
 * avg_rating}], opening}, most-played first. `share` is the move's part of the position's games. */
export function shape(raw) {
  const n = m => (m.white ?? 0) + (m.draws ?? 0) + (m.black ?? 0);
  const total = n(raw);
  const moves = (raw.moves ?? []).map(m => ({
    uci: m.uci, san: m.san, games: n(m), share: total ? n(m) / total : 0,
    white: m.white ?? 0, draws: m.draws ?? 0, black: m.black ?? 0, avg_rating: m.averageRating ?? null,
  }));
  moves.sort((a, b) => b.games - a.games);
  return { total, moves, opening: raw.opening ?? null };
}

export class LichessExplorer {
  /** fetch: the WHATWG fetch; token: async () → the saved token or null; userAgent: sent where a header can be set. */
  constructor({ fetch, token, userAgent = null, now = () => Date.now() }) {
    Object.assign(this, { fetch, token, userAgent, now });
    this.cache = new Map();
    this.queue = Promise.resolve();
    this.blockedUntil = 0;
  }

  /** The moves played from `fen` by players in the `ratings` bands, at `speeds`. Throws NoToken / ExplorerError. */
  async moves(fen, ratings, speeds = SPEEDS) {
    const key = `${fenKey(fen)}|${[...ratings].sort((a, b) => a - b).join(',')}|${[...speeds].sort().join(',')}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const token = await this.token();
    if (!token) throw new NoToken('no Lichess API token set');
    const out = shape(await this.ask(fen, ratings, speeds, token));
    if (this.cache.size >= CACHE_MAX) this.cache.delete(this.cache.keys().next().value);
    this.cache.set(key, out);
    return out;
  }

  /** Whether a token is saved (not whether Lichess takes it). */
  async hasToken() {
    return !!(await this.token());
  }

  /** Throws unless Lichess takes `token` (one request, for the start position). */
  async check(token) {
    await this.ask('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', [1000], ['rapid'], token);
  }

  /** One request, after the ones before it. */
  ask(fen, ratings, speeds, token) {
    const run = () => this.request(fen, ratings, speeds, token);
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => {});
    return p;
  }

  async request(fen, ratings, speeds, token) {
    const wait = this.blockedUntil - this.now();
    if (wait > 0) throw new ExplorerError(`Lichess asked us to slow down; try again in ${Math.ceil(wait / 1000)} s`);
    const params = new URLSearchParams({ variant: 'standard', fen, ratings: ratings.join(','), speeds: speeds.join(','),
      moves: '12', topGames: '0', recentGames: '0' });
    const headers = { Authorization: `Bearer ${token}` };
    if (this.userAgent) headers['User-Agent'] = this.userAgent;
    let r;
    try {
      // a request that hangs would hold up every one queued behind it
      r = await this.fetch(`${EXPLORER_URL}?${params}`, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new ExplorerError(`couldn't reach the Lichess explorer: ${e?.message ?? e}`);
    }
    if (r.status === 429) {
      this.blockedUntil = this.now() + BLOCK_MS;
      throw new ExplorerError('Lichess asked us to slow down; try again in a minute');
    }
    if (r.status === 401 || r.status === 403) throw new NoToken('Lichess refused the API token');
    if (!r.ok) throw new ExplorerError(`the Lichess explorer answered ${r.status}`);
    return r.json();
  }
}
