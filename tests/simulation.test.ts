import { describe, expect, it } from 'vitest';
import { decodeState, encodeState } from '../src/engine/codec';
import { makeConfig, PRESETS, type ConfigOptions, type PresetId } from '../src/engine/config';
import {
  applyFinish,
  applyPlace,
  BLACK_HOLE,
  maxAffordable,
  neighbors,
  newGame,
  standings,
  STAR,
  tileCompany,
  type GameState,
} from '../src/engine/game';
import { mulberry32 } from '../src/engine/rng';

/** Per company: how many (company square, star) adjacencies there are; each is worth $500. */
function starEdges(s: GameState): number[] {
  const edges = new Array(s.config.companyCount).fill(0);
  s.board.forEach((v, i) => {
    const c = tileCompany(v);
    if (c < 0) return;
    for (const n of neighbors(s.config, i)) if (s.board[n] === STAR) edges[c]++;
  });
  return edges;
}

/** Plays whole games with a simple random-greedy bot and checks invariants after every turn. */
function simulate(preset: PresetId, length: number, games: number, options: ConfigOptions = {}) {
  const stats = { formed: 0, merges: 0, splits: 0, skips: 0, drifts: 0, bankrupt: 0, winnerWorth: 0, activeAtEnd: 0 };
  for (let g = 0; g < games; g++) {
    const rng = mulberry32(g + 1);
    const s = newGame(makeConfig(preset, length, options), `sim${g}`, ['A', 'B', 'C']);
    while (s.phase !== 'over') {
      const cell = s.candidates.length ? s.candidates[Math.floor(rng() * s.candidates.length)] : null;
      const before = { sizes: s.companies.map((c) => c.size), prices: s.companies.map((c) => c.price), edges: starEdges(s) };
      applyPlace(s, cell);
      for (const e of s.pendingEvents) {
        if (e.type === 'form') stats.formed++;
        if (e.type === 'merge') stats.merges++;
        if (e.type === 'split') stats.splits++;
        if (e.type === 'skip') stats.skips++;
      }
      const buys = new Array(s.config.companyCount).fill(0);
      const active = s.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
      if (active.length) {
        const pick = active[Math.floor(rng() * active.length)];
        buys[pick] = Math.floor(maxAffordable(s, pick, buys) * rng());
      }
      applyFinish(s, buys);
      for (const e of s.history[s.history.length - 1].events) {
        if (e.type === 'hole') stats.drifts++;
        if (e.type === 'bankrupt') stats.bankrupt++;
      }

      // Star value: on turns with no merge/split/form/bankruptcy, price moves by $100 a square and $500 a star edge.
      const turnEvents = [...s.history[s.history.length - 1].events];
      const simple = !turnEvents.some((e) => ['merge', 'split', 'form', 'bankrupt'].includes(e.type));
      if (simple) {
        const after = starEdges(s);
        s.companies.forEach((c, i) => {
          if (before.sizes[i] === 0 || c.size === 0) return;
          if (c.price === s.config.startPrice || before.prices[i] === s.config.startPrice) return;
          const expected =
            before.prices[i] +
            s.config.tileBonus * (c.size - before.sizes[i]) +
            s.config.starBonus * (after[i] - before.edges[i]);
          expect(c.price).toBe(expected);
        });
      }

      // Invariants: board sizes match company sizes, nothing negative.
      const counts = new Array(s.config.companyCount).fill(0);
      for (const v of s.board) if (tileCompany(v) >= 0) counts[tileCompany(v)]++;
      expect(counts).toEqual(s.companies.map((c) => c.size));
      for (const p of s.players) {
        expect(p.cash).toBeGreaterThanOrEqual(0);
        p.shares.forEach((q, i) => {
          expect(q).toBeGreaterThanOrEqual(0);
          if (s.companies[i].size === 0) expect(q).toBe(0);
        });
      }
      s.companies.forEach((c) => expect(c.price).toBeLessThan(s.config.splitPrice));
      const holes = s.board.flatMap((v, i) => (v === BLACK_HOLE ? [i] : []));
      expect(holes).toEqual(s.hole === null ? [] : [s.hole]);
      expect(s.candidates).not.toContain(s.hole);
    }
    expect(s.moveNumber).toBe(length);
    const replayed = decodeState(encodeState(s));
    expect(replayed.players).toEqual(s.players);
    expect(replayed.board).toEqual(s.board);
    stats.winnerWorth += standings(s)[0].worth;
    stats.activeAtEnd += s.companies.filter((c) => c.size > 0).length;
  }
  return {
    preset: `${preset}/${length}${options.blackHole ? '/hole' : ''}`,
    formedPerGame: +(stats.formed / games).toFixed(1),
    mergesPerGame: +(stats.merges / games).toFixed(1),
    splitsPerGame: +(stats.splits / games).toFixed(1),
    activeAtEnd: +(stats.activeAtEnd / games).toFixed(1),
    skipsPerGame: +(stats.skips / games).toFixed(2),
    driftsPerGame: +(stats.drifts / games).toFixed(2),
    bankruptPerGame: +(stats.bankrupt / games).toFixed(2),
    avgWinnerWorth: Math.round(stats.winnerWorth / games),
  };
}

describe('simulation', () => {
  it('plays many full games without breaking invariants', () => {
    const rows = [];
    for (const id of Object.keys(PRESETS) as PresetId[]) {
      const lengths = PRESETS[id].lengths;
      // Shortest, standard and longest keep the run quick while covering the range.
      const sample = [...new Set([lengths[0], PRESETS[id].defaultLength, lengths[lengths.length - 1]])];
      for (const len of sample) {
        for (const blackHole of [false, true]) {
          const r = simulate(id, len, 40, { blackHole });
          expect(r.formedPerGame).toBeGreaterThan(len >= 36 ? 1 : 0.3);
          if (blackHole && len >= 48) expect(r.driftsPerGame).toBeGreaterThan(0);
          rows.push(r);
        }
      }
    }
    console.table(rows);
  }, 60_000);

  it('keeps the invariants when the black hole collapses and re-forms', () => {
    for (const id of Object.keys(PRESETS) as PresetId[]) {
      const r = simulate(id, PRESETS[id].defaultLength, 40, { blackHole: true, highVolatility: true });
      expect(r.formedPerGame).toBeGreaterThan(1);
    }
  }, 60_000);
});
