import { describe, expect, it } from 'vitest';
import { cpuTurn, playCpuTurn } from '../src/engine/ai';
import { decodeState, encodeState } from '../src/engine/codec';
import { makeConfig, type ConfigOptions, type PresetId } from '../src/engine/config';
import {
  applyFinish,
  applyPlace,
  maxAffordable,
  gameHistory,
  netWorth,
  newGame,
  sharePrice,
  standings,
  type CpuLevel,
  type GameState,
} from '../src/engine/game';
import { mulberry32 } from '../src/engine/rng';

/** The simulation's random bot: random square, random slice of cash into one random company. */
function randomTurn(s: GameState, rng: () => number) {
  applyPlace(s, s.candidates.length ? s.candidates[Math.floor(rng() * s.candidates.length)] : null);
  const buys = new Array(s.config.companyCount).fill(0);
  const active = s.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
  if (active.length) {
    const pick = active[Math.floor(rng() * active.length)];
    buys[pick] = Math.floor(maxAffordable(s, pick, buys) * rng());
  }
  applyFinish(s, buys);
}

/** Win rate of one computer seat (rotating) against two random bots. */
function winRate(level: CpuLevel, preset: PresetId, length: number, games: number, options: ConfigOptions = {}) {
  let wins = 0;
  for (let g = 0; g < games; g++) {
    const seat = g % 3;
    const cpu = [null, null, null] as (CpuLevel | null)[];
    cpu[seat] = level;
    let s = newGame(makeConfig(preset, length, options), `ai${g}`, ['A', 'B', 'C'], cpu);
    const rng = mulberry32(g + 101);
    while (s.phase !== 'over') {
      if (s.players[s.currentPlayer].cpu) s = playCpuTurn(s);
      else randomTurn(s, rng);
    }
    if (standings(s)[0].player === seat) wins++;
  }
  return wins / games;
}

describe('computer player', () => {
  it('only makes legal moves, with selling and the black hole on', () => {
    for (const preset of ['classic', 'expanded'] as PresetId[]) {
      for (const level of ['easy', 'normal', 'aggressive'] as CpuLevel[]) {
        const config = makeConfig(preset, 48, { allowSelling: true, blackHole: true });
        let s = newGame(config, `legal-${preset}-${level}`, ['X', 'Y'], [level, level]);
        while (s.phase !== 'over') {
          const before = s.moveNumber;
          s = playCpuTurn(s); // throws on any illegal move
          expect(s.moveNumber).toBe(before + 1);
        }
        for (const p of s.players) expect(p.cash).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('only makes legal moves with short selling on, and opens shorts', () => {
    let shorts = 0;
    for (const preset of ['classic', 'expanded'] as PresetId[]) {
      for (const level of ['easy', 'normal', 'aggressive'] as CpuLevel[]) {
        const config = makeConfig(preset, 48, { allowSelling: true, blackHole: true, allowShorting: true });
        let s = newGame(config, `short-${preset}-${level}`, ['X', 'Y', 'Z'], [level, level, level]);
        while (s.phase !== 'over') {
          s = playCpuTurn(s); // throws on any illegal move
          shorts += s.players.filter((p) => p.shares.some((n) => n < 0)).length;
        }
      }
    }
    expect(shorts).toBeGreaterThan(0);
  });
  it('is deterministic for the same game and move', () => {
    const s = newGame(makeConfig('classic', 24), 'same', ['Me', 'Vega'], [null, 'easy']);
    expect(cpuTurn(s, 'easy')).toEqual(cpuTurn(s, 'easy'));
  });

  it('Normal usually beats random play, and Easy is weaker than Normal', () => {
    const normal = winRate('normal', 'classic', 48, 60);
    const easy = winRate('easy', 'classic', 48, 60);
    expect(normal).toBeGreaterThan(0.6);
    expect(easy).toBeGreaterThan(1 / 3);
    expect(easy).toBeLessThan(normal);
  }, 60_000);

  it('holds its own with selling and the black hole on', () => {
    expect(winRate('normal', 'expanded', 48, 30, { allowSelling: true, blackHole: true })).toBeGreaterThan(0.6);
  }, 60_000);

  it('rebuilds net worth, share prices and market caps after every move for the final charts', () => {
    let s = newGame(makeConfig('classic', 48, { allowSelling: true, blackHole: true }), 'chart', ['A', 'B', 'C'], ['normal', 'easy', 'normal']);
    while (s.phase !== 'over') s = playCpuTurn(s);
    const h = gameHistory(s);
    h.worth.forEach((points, i) => {
      expect(points).toHaveLength(s.history.length + 1);
      expect(points[0]).toBe(s.config.startingCash);
      expect(points.at(-1)).toBe(netWorth(s, i));
    });
    s.companies.forEach((co, c) => {
      expect(h.price[c][0]).toBeNull();
      const price = co.size > 0 ? sharePrice(s, c) : null;
      const held = s.players.reduce((sum, p) => sum + p.shares[c], 0);
      expect(h.price[c].at(-1)).toBe(price);
      expect(h.cap[c].at(-1)).toBe(price === null ? null : price * held);
    });
    const splits = s.history.flatMap((t, m) => t.events.flatMap((e) => (e.type === 'split' ? [[e.company, m + 1]] : [])));
    expect(splits.length).toBeGreaterThan(0);
    for (const [c, m] of splits) expect(h.splits[c]).toContain(m);
  });

  it('keeps computer seats through a shared link', () => {
    let s = newGame(makeConfig('classic', 24, { allowSelling: true, randomStart: false }), 'link', ['Me', 'Vega', 'Rigel'], [null, 'normal', 'easy']);
    applyPlace(s, s.candidates[0]);
    applyFinish(s, []);
    s = playCpuTurn(s);
    s = playCpuTurn(s);
    const back = decodeState(encodeState(s));
    expect(back.players.map((p) => p.cpu)).toEqual([undefined, 'normal', 'easy']);
    expect(back.players).toEqual(s.players);
    expect(back.board).toEqual(s.board);
    expect(back.currentPlayer).toBe(0);
  });
});
