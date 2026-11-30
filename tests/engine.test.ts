import { describe, expect, it } from 'vitest';
import { makeConfig } from '../src/engine/config';
import {
  applyFinish,
  applyPlace,
  companyTile,
  EMPTY,
  finishTurn,
  legalCells,
  newGame,
  OUTPOST,
  outcomeFor,
  placeTile,
  replay,
  RuleError,
  STAR,
  tradeLimits,
} from '../src/engine/game';
import { blankGame, offer, sq } from './helpers';

describe('setup and candidates', () => {
  it('is fully determined by the seed', () => {
    const a = newGame(makeConfig('classic'), 'seed1', ['A', 'B']);
    const b = newGame(makeConfig('classic'), 'seed1', ['A', 'B']);
    const c = newGame(makeConfig('classic'), 'seed2', ['A', 'B']);
    expect(a.board).toEqual(b.board);
    expect(a.candidates).toEqual(b.candidates);
    expect(a.firstPlayer).toBe(b.firstPlayer);
    expect(a.board.join() + a.candidates.join()).not.toBe(c.board.join() + c.candidates.join());
  });

  it('offers 5 distinct empty squares, and replaying gives the same choices', () => {
    let s = newGame(makeConfig('expanded'), 'xyz', ['A', 'B', 'C']);
    for (let t = 0; t < 10; t++) {
      expect(new Set(s.candidates).size).toBe(5);
      for (const c of s.candidates) expect(s.board[c]).toBe(EMPTY);
      s = finishTurn(placeTile(s, s.candidates[t % 5]), []);
    }
    const again = replay(s.config, s.seed, ['A', 'B', 'C'], s.history);
    expect(again.candidates).toEqual(s.candidates);
    expect(again.board).toEqual(s.board);
  });

  it('never offers a square that would found a company when every slot is taken', () => {
    const s = blankGame();
    s.companies.forEach((c) => (c.size = 1));
    s.board[sq(s, '5F')] = STAR;
    expect(outcomeFor(s, sq(s, '5G'))).toBeNull();
    expect(legalCells(s)).not.toContain(sq(s, '5G'));
    s.companies[2].size = 0;
    expect(outcomeFor(s, sq(s, '5G'))).toEqual({ kind: 'form', company: 2 });
  });

  it('offers fewer choices, then a pass, as the board fills up', () => {
    const s = blankGame();
    s.board.fill(OUTPOST);
    s.board[0] = EMPTY;
    s.companies.forEach((c) => (c.size = 1));
    s.board[1] = companyTile(0);
    s.board[s.config.cols] = companyTile(0);
    s.phase = 'buy';
    applyFinish(s, []);
    expect(s.candidates).toEqual([0]);
    s.board[0] = OUTPOST;
    s.phase = 'buy';
    applyFinish(s, []);
    expect(s.candidates).toEqual([]);
    applyPlace(s, null);
    expect(s.pendingEvents[0]).toEqual({ type: 'skip' });
  });
});

describe('placement', () => {
  it('makes an isolated square an outpost', () => {
    const s = blankGame();
    offer(s, sq(s, '4F'));
    applyPlace(s, sq(s, '4F'));
    expect(s.board[sq(s, '4F')]).toBe(OUTPOST);
  });

  it('founds a company next to a star and outpost, awarding 5 founder shares', () => {
    const s = blankGame();
    s.board[sq(s, '4E')] = STAR;
    s.board[sq(s, '3F')] = OUTPOST;
    offer(s, sq(s, '4F'));
    applyPlace(s, sq(s, '4F'));
    expect(s.board[sq(s, '4F')]).toBe(companyTile(0));
    expect(s.board[sq(s, '3F')]).toBe(companyTile(0));
    expect(s.board[sq(s, '4E')]).toBe(STAR);
    expect(s.companies[0]).toEqual({ size: 2, price: 100 + 500 + 100 });
    expect(s.players[0].shares[0]).toBe(5);
    // Dividend: 5% of 5 × $700.
    expect(s.players[0].cash).toBe(6000 + 175);
  });

  it('extends a company, adding $100 for the square plus star bonuses', () => {
    const s = blankGame();
    s.companies[1] = { size: 1, price: 300 };
    s.board[sq(s, '2B')] = companyTile(1);
    s.board[sq(s, '2D')] = STAR;
    offer(s, sq(s, '2C'));
    applyPlace(s, sq(s, '2C'));
    expect(s.companies[1]).toEqual({ size: 2, price: 300 + 100 + 500 });
    expect(s.board[sq(s, '2C')]).toBe(companyTile(1));
  });

  it('adds nothing for the square itself under legacy (version 1) pricing', () => {
    const s = blankGame('classic', 2, { legacyPricing: true });
    s.companies[1] = { size: 1, price: 300 };
    s.board[sq(s, '2B')] = companyTile(1);
    offer(s, sq(s, '2C'));
    applyPlace(s, sq(s, '2C'));
    expect(s.companies[1]).toEqual({ size: 2, price: 300 });
  });

  it('merges: larger company survives, pays bonuses, converts shares 2:1 rounding up', () => {
    const s = blankGame('classic', 3);
    for (const l of ['5C', '5D', '5E']) s.board[sq(s, l)] = companyTile(0);
    for (const l of ['5G', '6G', '7G', '7F']) s.board[sq(s, l)] = companyTile(1);
    s.companies[0] = { size: 3, price: 1000 };
    s.companies[1] = { size: 4, price: 600 };
    s.players[0].shares = [10, 3, 0, 0, 0];
    s.players[1].shares = [0, 6, 0, 0, 0];
    s.players[2].shares = [2, 0, 0, 0, 0];
    offer(s, sq(s, '5F'));
    applyPlace(s, sq(s, '5F'));
    // Betelgeuse (size 4) absorbs Altair (size 3).
    expect(s.companies[0]).toEqual({ size: 0, price: 100 });
    expect(s.companies[1].size).toBe(4 + 3 + 1);
    expect(s.companies[1].price).toBe(1600);
    expect(s.board.filter((v) => v === companyTile(0))).toHaveLength(0);
    expect(s.board[sq(s, '5C')]).toBe(companyTile(1));
    // Bonus pool 10 × $1,000 split 10:2.
    expect(s.players[0].shares).toEqual([0, 3 + 5, 0, 0, 0]);
    expect(s.players[2].shares).toEqual([0, 1, 0, 0, 0]);
    expect(s.players[1].cash).toBe(6000);
    expect(s.players[2].cash).toBe(6000 + 1666);
    // Active player also gets the dividend on the merged holding: 5% × 8 × $1,600.
    expect(s.players[0].cash).toBe(6000 + 8333 + 640);
  });

  it('breaks merger ties by adjacency order (up, down, right, left)', () => {
    const s = blankGame();
    s.board[sq(s, '5D')] = companyTile(0);
    s.board[sq(s, '4E')] = companyTile(2);
    s.companies[0] = { size: 1, price: 100 };
    s.companies[2] = { size: 1, price: 100 };
    expect(outcomeFor(s, sq(s, '5E'))).toEqual({ kind: 'merge', companies: [2, 0] });
  });

  it('splits 2-for-1 when the price reaches $3,000', () => {
    const s = blankGame();
    s.board[sq(s, '2B')] = companyTile(0);
    s.board[sq(s, '2D')] = STAR;
    s.companies[0] = { size: 1, price: 2600 };
    s.players[1].shares[0] = 7;
    offer(s, sq(s, '2C'));
    applyPlace(s, sq(s, '2C'));
    expect(s.companies[0].price).toBe(1600);
    expect(s.players[1].shares[0]).toBe(14);
    expect(s.pendingEvents).toContainEqual({ type: 'split', company: 0, price: 1600 });
  });
});

describe('buying', () => {
  function readyToBuy() {
    const s = blankGame();
    s.board[sq(s, '4E')] = STAR;
    offer(s, sq(s, '4F'));
    applyPlace(s, sq(s, '4F'));
    return s; // Altair active at $600, Ann has $6,150.
  }

  it('deducts cost and advances to the next player', () => {
    const s = finishTurn(readyToBuy(), [10]);
    expect(s.players[0].shares[0]).toBe(15);
    expect(s.players[0].cash).toBe(150);
    expect(s.currentPlayer).toBe(1);
    expect(s.phase).toBe('place');
  });

  it('rejects overspending, inactive companies and fractional shares', () => {
    const s = readyToBuy();
    expect(() => finishTurn(s, [11])).toThrow(RuleError);
    expect(() => finishTurn(s, [0, 1])).toThrow(RuleError);
    expect(() => finishTurn(s, [1.5])).toThrow(RuleError);
    expect(() => finishTurn(s, [-1])).toThrow(/Selling is not allowed/);
  });

  it('sells at the current price when the game allows it, settling sales before purchases', () => {
    const s = blankGame('classic', 2, { allowSelling: true });
    s.board[sq(s, '4E')] = STAR;
    s.board[sq(s, '7B')] = STAR;
    s.board[sq(s, '7C')] = companyTile(1);
    s.companies[1] = { size: 1, price: 1000 };
    s.players[0].shares[1] = 4;
    offer(s, sq(s, '4F'));
    applyPlace(s, sq(s, '4F')); // Altair at $600; Ann has $6,000 + $150 + $200 dividends.
    expect(tradeLimits(s, 1, [])).toEqual({ min: -4, max: 6 });
    // Selling 4 Betelgeuse ($4,000) pays for 16 Altair ($9,600) alongside the $6,350 cash.
    expect(tradeLimits(s, 0, [0, -4])).toEqual({ min: -5, max: 17 });
    // With 17 Altair planned, Betelgeuse must be sold to fund it.
    expect(tradeLimits(s, 1, [17])).toEqual({ min: -4, max: -4 });
    const next = finishTurn(s, [16, -4]);
    expect(next.players[0].shares).toEqual([21, 0, 0, 0, 0]);
    expect(next.players[0].cash).toBe(6350 + 4000 - 9600);
    expect(next.history[0].events).toContainEqual({ type: 'sell', player: 0, company: 1, qty: 4, proceeds: 4000 });
    expect(() => finishTurn(s, [0, -5])).toThrow(/more shares than you own/);
    expect(() => finishTurn(s, [18, -4])).toThrow(/Not enough cash/);
  });

  it('ends after the configured number of moves', () => {
    let s = newGame(makeConfig('classic'), 'end', ['A', 'B']);
    while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
    expect(s.moveNumber).toBe(48);
    expect(() => placeTile(s, null)).toThrow(RuleError);
  });

  it('rejects a square that was not offered', () => {
    const s = newGame(makeConfig('classic'), 'q', ['A', 'B']);
    const notOffered = s.board.findIndex((v, i) => v === EMPTY && !s.candidates.includes(i));
    expect(() => placeTile(s, notOffered)).toThrow(RuleError);
  });
});
