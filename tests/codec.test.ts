import { describe, expect, it } from 'vitest';
import { decodeSpec, decodeState, encodeState, CodecError } from '../src/engine/codec';
import { makeConfig } from '../src/engine/config';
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
    expect(link).toMatch(/^1\.e84\.k3x9q2ab\./);
    expect(link).not.toMatch(/[^A-Za-z0-9.~%-]/);
    const back = decodeState('#' + link);
    expect(back.players.map((p) => p.name)).toEqual(['Ann', 'Bob.~-é', 'Zoë']);
    expect(back.board).toEqual(s.board);
    expect(back.players).toEqual(s.players);
    expect(back.candidates).toEqual(s.candidates);
  });

  it('encodes a new game with an empty move list', () => {
    const s = newGame(makeConfig('classic'), 'abc', ['A', 'B']);
    expect(encodeState(s)).toBe('1.c48.abc.A~B.');
    expect(decodeState(encodeState(s)).moveNumber).toBe(0);
  });

  it('stays short enough to text', () => {
    const link = encodeState(playSome(84));
    expect(link.length).toBeLessThan(800);
  });

  it('rejects malformed links', () => {
    expect(() => decodeSpec('hello')).toThrow(CodecError);
    expect(() => decodeSpec('2.c48.abc.A~B.')).toThrow(CodecError);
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
