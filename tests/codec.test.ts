import { describe, expect, it } from 'vitest';
import { decodeSpec, decodeState, encodeSpec, encodeState, findDivergence, CodecError } from '../src/engine/codec';
import { makeConfig } from '../src/engine/config';
import { playCpuTurn } from '../src/engine/ai';
import { finishTurn, newGame, placeTile, RuleError, type GameState } from '../src/engine/game';

function playSome(turns: number): GameState {
  let s = newGame(makeConfig('expanded', 84), 'k3x9q2ab', ['Ann', 'Bob.~-é', 'Zoë']);
  for (let t = 0; t < turns; t++) {
    s = placeTile(s, s.candidates[t % s.candidates.length] ?? null);
    const active = s.companies.findIndex((c) => c.size > 0);
    const buys: number[] = [];
    if (active >= 0 && s.players[s.currentPlayer].cash >= s.companies[active].price) buys[active] = 1;
    s = finishTurn(s, buys);
  }
  return s;
}

describe('game links', () => {
  it('round-trips a game, including awkward player names', () => {
    const s = playSome(20);
    const link = encodeState(s);
    expect(link).toMatch(/^3\.e84\.k3x9q2ab\./);
    expect(link).not.toMatch(/[^A-Za-z0-9.~%-]/);
    const back = decodeState('#' + link);
    expect(back.players.map((p) => p.name)).toEqual(['Ann', 'Bob.~-é', 'Zoë']);
    expect(back.board).toEqual(s.board);
    expect(back.players).toEqual(s.players);
    expect(back.candidates).toEqual(s.candidates);
  });

  it('round-trips a finished Huge game with a faster-drifting black hole', () => {
    let s = newGame(makeConfig('huge', 120, { blackHole: true }), 'huge1', ['A', 'B'], ['normal', 'easy']);
    expect([s.config.rows, s.config.cols, s.config.holeMoveChance]).toEqual([20, 16, 0.3]);
    while (s.phase !== 'over') s = playCpuTurn(s);
    const link = encodeState(s);
    expect(link).toMatch(/^3\.u120h\.huge1\./);
    const back = decodeState('#' + link);
    expect(back.board).toEqual(s.board);
    expect(back.players).toEqual(s.players);
  });

  it('encodes a new game with an empty move list', () => {
    const s = newGame(makeConfig('classic'), 'abc', ['A', 'B']);
    expect(encodeState(s)).toBe('3.c48.abc.A~B.');
    expect(decodeState(encodeState(s)).moveNumber).toBe(0);
  });

  it('reads version 2 links without star accounting and writes them back as version 2', () => {
    const old = decodeState('2.c48.abc.A~B.');
    expect(old.config.starAccounting).toBe(false);
    expect(encodeState(old)).toBe('2.c48.abc.A~B.');
    expect(decodeState('3.c48.abc.A~B.').config.starAccounting).toBe(true);
    expect(decodeState('1.c48.abc.A~B.').config.starAccounting).toBe(false);
  });

  it('lets player 1 start, and keeps that choice in the link', () => {
    const names = ['A', 'B', 'C', 'D'];
    const seed = ['s1', 's2', 's3', 's4', 's5'].find((x) => newGame(makeConfig('classic'), x, names).firstPlayer !== 0)!;
    expect(seed).toBeDefined();
    const s = newGame(makeConfig('classic', 48, { randomStart: false }), seed, names);
    expect(s.firstPlayer).toBe(0);
    expect(s.currentPlayer).toBe(0);
    expect(encodeState(s)).toBe(`3.c48o.${seed}.A~B~C~D.`);
    const back = decodeState(encodeState(s));
    expect(back.config.randomStart).toBe(false);
    expect(back.firstPlayer).toBe(0);
    // Links without the suffix (including older ones) keep the random first player.
    expect(decodeState(`1.c48.${seed}.A~B~C~D.`).firstPlayer).not.toBe(0);
  });

  it('replays version 1 links with the old pricing and keeps writing version 1 for them', () => {
    const link = encodeState(playSome(84));
    const v1 = '1' + link.slice(1);
    const legacy = decodeState(v1);
    expect(legacy.config.tileBonus).toBe(0);
    expect(legacy.config.allowSelling).toBe(false);
    expect(encodeState(legacy)).toBe(v1);
    const current = decodeState(link);
    expect(current.config.tileBonus).toBe(100);
    expect(current.companies.map((c) => c.price)).not.toEqual(legacy.companies.map((c) => c.price));
    expect(() => decodeSpec('1.c48s.abc.A~B.')).toThrow(CodecError);
  });

  it('round-trips selling, as an "s" option and k–t sell codes', () => {
    let s = newGame(makeConfig('classic', 48, { allowSelling: true }), 'sellseed', ['A', 'B']);
    let sold = false;
    for (let t = 0; t < 40 && !sold; t++) {
      s = placeTile(s, s.candidates[0] ?? null);
      const p = s.players[s.currentPlayer];
      const held = p.shares.findIndex((q, i) => q > 0 && s.companies[i].size > 0);
      const buys: number[] = [];
      if (held >= 0 && t > 10) {
        buys[held] = -1;
        sold = true;
      } else {
        const co = s.companies.findIndex((c) => c.size > 0);
        if (co >= 0 && p.cash >= s.companies[co].price) buys[co] = 1;
      }
      s = finishTurn(s, buys);
    }
    expect(sold).toBe(true);
    const link = encodeState(s);
    expect(link).toMatch(/^3\.c48s\./);
    expect(link).toMatch(/-[0-9a-z]{2}[k-t]1(-|$)/);
    const back = decodeState(link);
    expect(back.config.allowSelling).toBe(true);
    expect(back.players).toEqual(s.players);
    // The same moves are invalid in a game without selling.
    expect(() => decodeState(link.replace('c48s', 'c48'))).toThrow(/Selling is not allowed/);
  });

  it('round-trips the black hole as an "h" option, including its drifts', () => {
    let s = newGame(makeConfig('classic', 48, { allowSelling: true, blackHole: true }), 'holeseed', ['A', 'B']);
    while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
    expect(s.history.some((h) => h.events.some((e) => e.type === 'hole'))).toBe(true);
    const link = encodeState(s);
    expect(link).toMatch(/^3\.c48sh\./);
    const back = decodeState(link);
    expect(back.config.blackHole).toBe(true);
    expect(back.hole).toBe(s.hole);
    expect(back.board).toEqual(s.board);
    expect(back.players).toEqual(s.players);
    expect(decodeState('2.c48s.holeseed.A~B.').hole).toBeNull();
    expect(() => decodeSpec('1.c48h.abc.A~B.')).toThrow(CodecError);
  });

  it('round-trips short selling as an "x" option, and needs selling and the black hole', () => {
    const config = makeConfig('classic', 48, { allowSelling: true, blackHole: true, allowShorting: true });
    let s = newGame(config, 'shortseed', ['A', 'B'], ['aggressive', 'aggressive']);
    let shorted = false;
    while (s.phase !== 'over') {
      s = playCpuTurn(s);
      shorted ||= s.players.some((p) => p.shares.some((n) => n < 0));
    }
    expect(shorted).toBe(true);
    const link = encodeState(s);
    expect(link).toMatch(/^3\.c48shx\./);
    const back = decodeState(link);
    expect(back.config.allowShorting).toBe(true);
    expect(back.players).toEqual(s.players);
    expect(decodeSpec('2.c48sh.abc.A~B.').config.allowShorting).toBe(false);
    expect(() => decodeSpec('2.c48x.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('2.c48sx.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('2.c48hx.abc.A~B.')).toThrow(CodecError);
  });

  it('round-trips high volatility as a "v" option, and needs the black hole', () => {
    let s = newGame(makeConfig('classic', 48, { blackHole: true, highVolatility: true }), 'hv1', ['A', 'B']);
    while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
    const events = s.history.flatMap((h) => h.events).map((e) => e.type);
    expect(events).toContain('collapse');
    expect(events).toContain('reform');
    const link = encodeState(s);
    expect(link).toMatch(/^3\.c48hv\./);
    const back = decodeState(link);
    expect(back.config.highVolatility).toBe(true);
    expect(back.hole).toBe(s.hole);
    expect(back.board).toEqual(s.board);
    expect(back.history).toEqual(s.history);
    expect(decodeSpec('2.c48shxv.abc.A~B.').config).toMatchObject({ allowShorting: true, highVolatility: true });
    expect(decodeSpec('2.c48h.abc.A~B.').config.highVolatility).toBe(false);
    expect(() => decodeSpec('2.c48v.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('2.c48vh.abc.A~B.')).toThrow(CodecError);
  });
  it('marks computer players with a name prefix, and leaves human names alone', () => {
    const s = newGame(makeConfig('classic'), 'abc', ['Ann', 'Vega', '$*Bob!', 'Rigel'], [null, 'aggressive', null, 'easy']);
    const link = encodeState(s);
    expect(link).toBe('3.c48.abc.Ann~$Vega~%24%2ABob%21~!Rigel.');
    const back = decodeState(link);
    expect(back.players.map((p) => p.name)).toEqual(['Ann', 'Vega', '$*Bob!', 'Rigel']);
    expect(back.players.map((p) => p.cpu ?? null)).toEqual([null, 'aggressive', null, 'easy']);
    expect(decodeState('3.c48.abc.Ann~^Vega.').players[1].cpu).toBe('normal');
    const old = decodeState('2.c48.abc.Ann~*Vega~!Rigel.');
    expect(old.players.map((p) => [p.name, p.cpu ?? null])).toEqual([['Ann', null], ['Vega', 'aggressive'], ['Rigel', 'easy']]);
    expect(decodeSpec('2.c48.abc.A~B.').cpu).toBeUndefined();
    // Version 1 links predate computer players, so a leading marker is just part of the name.
    const v1 = decodeState('1.c48.abc.*A~B.');
    expect(v1.players[0]).toMatchObject({ name: '*A' });
    expect(v1.players[0].cpu).toBeUndefined();
    expect(() => encodeState(v1)).not.toThrow();
    const live =
      '1.e48o.v8mbhtf1.Dad~Leah~Sav.2e-1b-1ga2-3wa5-1ia4b4-1qa1b1-1ya2-0nc1-2ya1b1c1-2fd8-4re1-22d2-1aa4-2ig1-39c1d2-1ta2-3tf1-1nd1-1la3-1xi1-27f1g1-2zd32-41j1';
    const game = decodeState(live);
    expect(game.players.every((p) => !p.cpu)).toBe(true);
    expect(encodeState(game)).toBe(live);
  });

  it('accepts lengths in steps of 12, and still opens older 64-move links', () => {
    expect(decodeState('2.c12.abc.A~B.').config.totalMoves).toBe(12);
    expect(decodeState('2.e96.abc.A~B.').config.totalMoves).toBe(96);
    const old = '2.e64.abc.A~B.';
    expect(encodeState(decodeState(old))).toBe(old);
    expect(() => decodeSpec('2.c64.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('2.c13.abc.A~B.')).toThrow(CodecError);
  });

  it('stays short enough to text', () => {
    const link = encodeState(playSome(84));
    expect(link.length).toBeLessThan(800);
  });

  it('rejects malformed links', () => {
    expect(() => decodeSpec('hello')).toThrow(CodecError);
    expect(() => decodeSpec('4.c48.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('1.x48.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('1.c50.abc.A~B.')).toThrow(CodecError);
    expect(() => decodeSpec('1.c48.abc.A~B.4f!')).toThrow(CodecError);
    expect(() => decodeSpec('1.c48.abc.A~B.4fj1')).toThrow(CodecError);
    expect(() => decodeSpec('1.c48.abc.A~%20.')).toThrow(CodecError);
    expect(() => decodeSpec(`1.c48.abc.A~${'x'.repeat(25)}.`)).toThrow(CodecError);
  });

  it('rejects tampered moves by replaying them', () => {
    const s = playSome(6);
    const link = encodeState(s);
    const turns = link.split('.')[4].split('-');
    turns[3] = turns[3].slice(0, 2) + 'a9999';
    const tampered = link.split('.').slice(0, 4).join('.') + '.' + turns.join('-');
    expect(() => decodeState(tampered)).toThrow(RuleError);
    expect(() => decodeState(tampered)).toThrow(/Invalid move 4/);
  });
});

describe('spotting changed history', () => {
  const spec = (s: GameState) => decodeSpec(encodeState(s));

  it('accepts a link that simply continues, or lags behind, the saved game', () => {
    const early = spec(playSome(6));
    const later = spec(playSome(12));
    expect(findDivergence(early, later)).toBeNull();
    expect(findDivergence(later, early)).toBeNull();
    expect(findDivergence(later, decodeSpec(encodeSpec(later)))).toBeNull();
  });

  it('points at the first past move that was rewritten', () => {
    const saved = spec(playSome(8));
    const edited = spec(playSome(12));
    edited.turns[5] = { ...edited.turns[5], buys: edited.turns[5].buys.map(() => 0) };
    expect(saved.turns[5].buys.some((q) => q !== 0)).toBe(true);
    expect(findDivergence(saved, edited)).toEqual({ kind: 'move', index: 5 });
  });

  it('notices changed settings or players', () => {
    const saved = spec(playSome(8));
    const shorter = { ...saved, config: makeConfig('expanded', 60) };
    expect(findDivergence(saved, shorter)).toEqual({ kind: 'settings' });
    const asCpu = { ...saved, cpu: [null, 'normal' as const, null] };
    expect(findDivergence(saved, asCpu)).toEqual({ kind: 'players' });
  });
});
