// The finder's results to read: one opening's lines (<id>.md) and the table of all of them (summary.md).

const pc = x => `${Math.round(100 * x)}%`, pc1 = x => `${(100 * x).toFixed(1)}%`;
export const evalText = ({ pawns, mate }) => mate != null ? mate === 0 ? 'mate' : mate > 0 ? `mate in ${mate}` : `mated in ${-mate}`
  : pawns == null ? '?' : `${pawns > 0 ? '+' : ''}${pawns.toFixed(1)}`;
const STOPS = { target: 'reached the target', gain: 'the next line adds too little', max: 'the most lines allowed', none: 'no line left to add' };

/** Moves with their numbers: "1.e4 e5 2.Nf3"; `from`: the ply (from 0) of the first. */
export function numbered(sans, from = 0) {
  return sans.map((s, i) => {
    const p = from + i;
    return p % 2 === 0 ? `${p / 2 + 1}.${s}` : i === 0 ? `${(p + 1) / 2}...${s}` : s;
  }).join(' ');
}

export function openingText(r) {
  const c = r.coverage, out = [`# ${r.name} (${r.side})`, '',
    `${r.games.toLocaleString('en')} games at Lichess 1000-1599. ${r.lines.length} lines, stopped: ${STOPS[c.stop]}.`, '',
    `Covered ${pc(c.covered)} of games through the opponent's first ${r.settings.replies ?? 4} replies: on a line ${pc(c.line)}, the usual move still good ${pc(c.shadow)}, already won ${pc(c.won)}.`,
    `Through the first reply ${pc(c.through[0])}, two ${pc(c.through[1])}, three ${pc(c.through[2] ?? c.covered)}.`,
    `Not covered ${pc(c.missed)}. Can't be told: too few games ${pc(c.dry)}, replies too rare to be listed ${pc(c.unlisted)}. Of the games the data can follow: ${pc(c.followed)}.`, '',
    `Our moves in the lines through those replies: ${r.positions}, ${r.by_engine} of them from the engine alone (under 20 strong games).`, '',
    '## Coverage after each line', '', c.curve.map((x, i) => `${i + 1}: ${pc1(x)}`).join(', ') + (c.more.length ? `. With more lines than these: ${c.more.map((x, i) => `${c.curve.length + i + 1}: ${pc1(x)}`).join(', ')}` : ''), '', '## Lines', ''];
  r.lines.forEach((l, i) => {
    const at = l.show;
    out.push(`### ${i + 1}. ${numbered([l.moves[at].san], at)}${l.must ? ' (a common reply, in whatever it adds)' : ''}`, '',
      `${numbered(l.san.slice(0, at))} **${numbered(l.san.slice(at), at)}**`, '',
      `Met in ${pc1(l.met)} of games (this whole line ${pc1(l.share)}), adds ${pc1(l.adds)}. Ends ${l.end.result}: ${evalText(l.end)}, material ${l.end.material > 0 ? '+' : ''}${l.end.material}${l.end.why === 'cap' ? `, not quiet (${l.end.pending})` : ''}. By the engine alone: ${l.by_engine} of ${l.ours} moves.`);
    const theirs = l.moves.filter(m => m.by === 'them' && !m.opening && m.loses >= 8).map(m => `${numbered([m.san], m.ply - 1)} ${m.loses_pawns == null ? 'allows mate' : `loses ${m.loses_pawns}`} (best ${m.best.san})`);
    if (theirs.length) out.push(`Their mistakes: ${theirs.join('; ')}.`);
    const wrong = l.moves.filter(m => m.wrong?.length && m.ply > at).map(m => `${numbered([m.san], m.ply - 1)}, not ${m.wrong.map(w => `${w.san} (${w.refutation.slice(0, 3).join(' ')}, ${evalText(w.eval)})`).join(' or ')}`);
    if (wrong.length) out.push(`Natural but wrong: ${wrong.join('; ')}.`);
    const system = l.moves.filter(m => m.choice?.system && m.ply > at).map(m => `${numbered([m.san], m.ply - 1)} for ${m.choice.system.instead_of}, also after ${m.choice.system.also_after.join(', ')}`);
    if (system.length) out.push(`Same move elsewhere: ${system.join('; ')}.`);
    if (l.check.length) out.push(`Look at this one: ${l.check.map(d => d.san ? `${numbered([d.san], d.ply - 1)} gives away ${d.loses_pawns} (best ${d.best})` : `ends ${d.end}`).join('; ')}.`);
    out.push('');
  });
  if (r.dangers.length) {
    out.push('## Rare replies to warn about', '');
    for (const d of r.dangers) {
      out.push(`- after ${numbered(d.after, r.uci.length) || 'the opening'}: ${d.reply} (${pc1(d.share)} there${d.sound ? ', the best defence' : ''})`
        + `${d.natural ? `: ${d.natural} loses ${d.loss} win %` : ''}${d.answer ? `; play ${d.answer} (${evalText({ pawns: d.eval, mate: null })})` : ''}`);
    }
    out.push('');
  }
  if (r.missed.length) out.push('## Biggest gaps left', '', ...r.missed.map(m => `- ${pc1(m.share)}: reply ${m.reply_no}${m.reply ? ` ${m.reply}` : ''}, \`${m.fen}\``), '');
  if (r.practice_differs.length) out.push('## Where Practice shows another move', '', ...r.practice_differs.map(d => `- ${d.taught}, Practice ${d.practice}: \`${d.fen}\``), '');
  if (r.written) {
    out.push('## Against the written lines', '');
    for (const w of r.written) {
      out.push(`- ${w.id}: ${w.taught} of its ${w.moves} positions are in the lines above. ${w.differ.length ? `Differs: ${w.differ.map(d => `${numbered([d.written], d.ply - 1)}, the finder ${d.finder} (${d.source}; the written move gives away ${d.loses} win %${d.as_good ? ', as good' : ''})`).join('; ')}` : 'Same moves throughout'}.`);
    }
    out.push('');
  }
  return out.join('\n');
}

export function summaryText(all) {
  const rows = all.map(r => {
    const c = r.coverage;
    return `| ${r.name} (${r.side[0].toUpperCase()}) | ${r.lines.length} | ${pc(c.at6)} | ${pc(c.at8)} | ${pc(c.at12)} | ${pc(c.covered)} | ${pc(c.more.at(-1) ?? c.covered)} | ${pc(c.through[1])} | ${pc(c.through[2] ?? c.covered)} | ${pc(c.line)} / ${pc(c.shadow)} / ${pc(c.won)} | ${pc(c.dry)} | ${pc(c.unlisted)} | ${pc(c.followed)} | ${r.by_engine} of ${r.positions} | ${c.stop} |`;
  });
  return ['# Lines per opening', '',
    'Coverage: of games through the opponent\'s first 4 replies, those where the player knows a good move at every turn, after 6, 8, 12 and all lines. At most: had it gone on to the most lines allowed, whatever each adds. 2 and 3 replies: the same share through the first 2 and 3 replies only. Split: on a line / the usual move still good / already won. Dry: too few games to follow. Unlisted: replies under 1%, not in the data files. Followed: coverage of what is left when those two are put aside. Engine only: our positions with under 20 strong games.', '',
    '| Opening | Lines | 6 | 8 | 12 | End | At most | 2 replies | 3 replies | Split | Dry | Unlisted | Followed | Engine only | Stop |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|', ...rows, ''].join('\n');
}
