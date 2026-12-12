// One game's PGN text: the explorer's filters (lila-openingexplorer, trees-spec section 4) and its first moves.

export const GROUPS = [0, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500, 2800, 3200];
export const SPEEDS = ['blitz', 'rapid', 'classical'];

/** The explorer's speed of a TimeControl `s+i` (total s + 40 i), or null for none ('-') or a malformed one. */
export function speedOf(tc) {
  const m = /^(\d+)\+(\d+)$/.exec(tc ?? '');
  if (!m) return null;
  const t = Number(m[1]) + 40 * Number(m[2]);
  return t < 30 ? 'ultraBullet' : t < 180 ? 'bullet' : t < 480 ? 'blitz' : t < 1500 ? 'rapid' : t < 21600 ? 'classical' : 'correspondence';
}

/** Index into GROUPS of the midpoint of two ratings, rounded down (i32::midpoint for positive ratings). */
export function groupOf(white, black) {
  const mid = Math.floor((white + black) / 2);
  let g = 0;
  while (g + 1 < GROUPS.length && mid >= GROUPS[g + 1]) g++;
  return g;
}

function tag(head, name) {
  const key = `[${name} "`;
  let i = 0;
  if (!head.startsWith(key)) {
    i = head.indexOf('\n' + key);
    if (i < 0) return undefined;
    i += 1;
  }
  const a = i + key.length, b = head.indexOf('"', a);
  return b < 0 ? undefined : head.slice(a, b);
}

const RESULT = { '1-0': 0, '1/2-1/2': 1, '0-1': 2 };
const rating = v => /^\d+$/.test(v ?? '') ? Number(v) : null;

/** {skip: reason} or {result (0 white, 1 draw, 2 black), white, black (ratings), group, speed, sans (at most
 * `limit`), plies (at least the sans; whether the game has 2 plies is what matters)}. Reasons: 'speed',
 * 'result', 'bot', 'rating', 'short'. */
export function parseGame(text, limit = 16) {
  let end = text.indexOf('\n\n');
  if (end < 0) end = text.length;
  const head = text.slice(0, end);
  const speed = speedOf(tag(head, 'TimeControl'));
  if (!SPEEDS.includes(speed)) return { skip: 'speed' };
  const result = RESULT[tag(head, 'Result')];
  if (result === undefined) return { skip: 'result' };
  if (tag(head, 'WhiteTitle') === 'BOT' || tag(head, 'BlackTitle') === 'BOT') return { skip: 'bot' };
  const white = rating(tag(head, 'WhiteElo')), black = rating(tag(head, 'BlackElo'));
  if (white === null || black === null) return { skip: 'rating' };
  const sans = sanTokens(text, end, Math.max(limit, 2));
  if (sans.length < 2) return { skip: 'short' };
  return { result, white, black, group: groupOf(white, black), speed, sans: sans.slice(0, limit) };
}

const SPACE = c => c === 32 || c === 10 || c === 13 || c === 9;

/** The movetext's SAN moves from `from`, at most `limit`: comments, variations, move numbers, NAGs and !? marks
 * dropped, + and # too; stops at the result token. */
export function sanTokens(text, from, limit) {
  const out = [], n = text.length;
  let i = from;
  while (out.length < limit && i < n) {
    const c = text.charCodeAt(i);
    if (SPACE(c)) { i++; continue; }
    if (c === 123) {                       // {comment}
      const j = text.indexOf('}', i);
      if (j < 0) break;
      i = j + 1;
      continue;
    }
    if (c === 40) {                        // (variation)
      let depth = 0;
      for (; i < n; i++) {
        const ch = text.charCodeAt(i);
        if (ch === 40) depth++;
        else if (ch === 41 && --depth === 0) { i++; break; }
        else if (ch === 123) { const j = text.indexOf('}', i); if (j < 0) { i = n; break; } i = j; }
      }
      continue;
    }
    if (c === 91 && text.startsWith('[Event "', i)) break;    // the next game (shouldn't be in this text)
    let j = i;
    while (j < n) {
      const ch = text.charCodeAt(j);
      if (SPACE(ch) || ch === 123 || ch === 40) break;
      j++;
    }
    let tok = text.slice(i, j);
    i = j;
    if (tok === '*' || tok === '1-0' || tok === '0-1' || tok === '1/2-1/2') break;
    if (tok[0] === '$') continue;
    const num = /^\d+\.+/.exec(tok);
    if (num) tok = tok.slice(num[0].length);
    tok = tok.replace(/[!?+#]+$/, '');
    if (!tok) continue;
    if (tok === '--' || tok === 'Z0') break;      // a null move: not a real game line
    out.push(tok);
  }
  return out;
}
