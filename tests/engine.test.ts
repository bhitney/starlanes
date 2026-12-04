import { describe, expect, it } from 'vitest';
import { makeConfig } from '../src/engine/config';
import {
  applyFinish,
  applyPlace,
  BLACK_HOLE,
  companyTile,
  EMPTY,
  finishTurn,
  legalCells,
  nearHole,
  netWorth,
  newGame,
  OUTPOST,
  outcomeFor,
  placeTile,
  replay,
  RuleError,
  sharePrice,
  STAR,
  tradeLimits,
  type GameState,
} from '../src/engine/game';
import { encodeState } from '../src/engine/codec';
import { hashString } from '../src/engine/rng';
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

describe('black hole variant', () => {
  /** Lays company `c` on the given squares and puts the hole at `hole`. */
  function setup(c: number, cells: string[], hole: string, price = 500): GameState {
    const s = blankGame('classic', 2, { blackHole: true });
    for (const label of cells) s.board[sq(s, label)] = companyTile(c);
    s.companies[c].size = cells.length;
    s.companies[c].price = price;
    s.hole = sq(s, hole);
    s.board[s.hole] = BLACK_HOLE;
    return s;
  }

  /** Ends the second player's turn, which completes a round and forces the hole to drift. */
  function endRound(s: GameState): void {
    s.config.holeMoveChance = 1;
    s.moveNumber = 1;
    s.currentPlayer = 1;
    s.phase = 'buy';
    applyFinish(s, []);
  }

  it('places one hole on an empty square, without changing the star map', () => {
    const plain = newGame(makeConfig('classic'), 'map', ['A', 'B']);
    const holed = newGame(makeConfig('classic', 48, { blackHole: true }), 'map', ['A', 'B']);
    expect(holed.hole).not.toBeNull();
    expect(plain.hole).toBeNull();
    expect(plain.board[holed.hole!]).toBe(EMPTY);
    expect(holed.board.filter((v) => v === BLACK_HOLE)).toHaveLength(1);
    expect(holed.board.map((v, i) => (i === holed.hole ? EMPTY : v))).toEqual(plain.board);
    expect(holed.candidates).not.toContain(holed.hole);
    expect(outcomeFor(holed, holed.hole!)).toBeNull();
  });

  it('halves the share price only while a company borders the hole', () => {
    const s = setup(0, ['5E', '5F'], '5G', 700);
    s.players[0].shares[0] = 10;
    expect(nearHole(s, 0)).toBe(true);
    expect(sharePrice(s, 0)).toBe(350);
    expect(netWorth(s, 0)).toBe(s.players[0].cash + 3500);
    expect(tradeLimits(s, 0, []).max).toBe(Math.floor(s.players[0].cash / 350));
    s.board[s.hole!] = EMPTY;
    s.hole = sq(s, '9L');
    s.board[s.hole] = BLACK_HOLE;
    expect(nearHole(s, 0)).toBe(false);
    expect(sharePrice(s, 0)).toBe(700);
  });

  it('drifts, leaving empty space and shrinking the company it swallows', () => {
    // From 1A the hole can only reach 1B or 2A, both of which belong to Altair.
    const s = setup(0, ['1B', '2A', '2B', '3B'], '1A', 900);
    endRound(s);
    const [hole] = s.history[0].events.filter((e) => e.type === 'hole');
    expect(hole).toMatchObject({ from: sq(s, '1A'), swallowed: 'company', company: 0 });
    expect(s.board[sq(s, '1A')]).toBe(EMPTY);
    expect(s.board[s.hole!]).toBe(BLACK_HOLE);
    expect(s.companies[0]).toMatchObject({ size: 3, price: 800 });
  });

  it('bankrupts a company that falls below two squares', () => {
    const s = setup(0, ['1B', '2A'], '1A');
    s.players[0].shares[0] = 7;
    s.players[1].shares[0] = 3;
    endRound(s);
    expect(s.history[0].events).toContainEqual({ type: 'bankrupt', company: 0, lost: [7, 3] });
    expect(s.board.some((v) => v === companyTile(0))).toBe(false);
    expect(s.companies[0].size).toBe(0);
    expect(s.players.map((p) => p.shares[0])).toEqual([0, 0]);
  });

  it('only drifts at the end of a round', () => {
    const s = setup(0, ['1B', '2A'], '1A');
    s.config.holeMoveChance = 1;
    s.phase = 'buy';
    applyFinish(s, []);
    expect(s.hole).toBe(sq(s, '1A'));
  });

  it('closes shorts in a bankrupt company for free', () => {
    const s = setup(0, ['1B', '2A'], '1A');
    s.config.allowSelling = s.config.allowShorting = true;
    s.players[0].shares[0] = -4;
    s.players[1].shares[0] = 3;
    endRound(s);
    expect(s.history[0].events).toContainEqual({ type: 'bankrupt', company: 0, lost: [-4, 3] });
    expect(s.players.map((p) => p.shares[0])).toEqual([0, 0]);
    expect(s.players[0].cash).toBe(6000);
  });
  it('replays the same drifts from the seed', () => {
    const play = () => {
      let s = newGame(makeConfig('classic', 48, { blackHole: true }), 'drift', ['A', 'B', 'C']);
      while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
      return s;
    };
    const a = play();
    expect(a.history.flatMap((h) => h.events).filter((e) => e.type === 'hole').length).toBeGreaterThan(0);
    expect(replay(a.config, a.seed, a.players.map((p) => p.name), a.history.map((h) => ({ cell: h.cell, buys: h.buys })))).toEqual(play());
  });

  it('replays a plain black hole game exactly as before high volatility existed', () => {
    let s = newGame(
      makeConfig('classic', 48, { blackHole: true, allowSelling: true, legacyStars: true }),
      'drift',
      ['A', 'B', 'C'],
    );
    while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
    const drifts = s.history.flatMap((h) => h.events).flatMap((e) => (e.type === 'hole' ? [[e.from, e.to]] : []));
    expect(drifts).toEqual([[78, 77], [77, 76]]);
    expect(s.hole).toBe(76);
    expect(hashString(s.board.join(','))).toBe(2695464534);
    expect(hashString(encodeState(s))).toBe(3283375800);
  });

  describe('star value', () => {
    function volatile(s: GameState, collapse: number, reform: number): GameState {
      s.config.highVolatility = true;
      s.config.holeCollapseChance = collapse;
      s.config.holeReformChance = reform;
      return s;
    }
    function holeless(reform: number): GameState {
      const s = volatile(blankGame('classic', 2, { blackHole: true }), 0, reform);
      s.hole = null;
      s.board.forEach((v, i) => {
        if (v === BLACK_HOLE) s.board[i] = EMPTY;
      });
      return s;
    }

    it('counts stars beside an outpost the new company absorbs', () => {
      const s = blankGame('classic', 2);
      s.board[sq(s, '1C')] = STAR;
      s.board[sq(s, '2D')] = OUTPOST;
      s.board[sq(s, '2E')] = STAR;
      offer(s, sq(s, '2C'));
      applyPlace(s, sq(s, '2C'));
      expect(s.companies[0]).toMatchObject({ size: 2, price: 100 + 500 + 100 + 500 });
    });

    it('adds star value to bordering companies when the hole collapses', () => {
      const s = volatile(setup(0, ['1B', '2A'], '1A'), 1, 1);
      endRound(s);
      expect(s.companies[0].price).toBe(500 + 2 * 500);
    });

    it('removes star value when a star becomes a hole', () => {
      const s = holeless(1);
      s.board[sq(s, '5E')] = STAR;
      s.board[sq(s, '5D')] = s.board[sq(s, '5F')] = companyTile(0);
      s.companies[0].size = 2;
      s.companies[0].price = 1500;
      endRound(s);
      expect(s.hole).toBe(sq(s, '5E'));
      expect(s.companies[0].price).toBe(500);
    });

    it('removes star value when the hole swallows a star', () => {
      const s = setup(0, ['2B'], '1A', 1100);
      s.board[sq(s, '1B')] = STAR;
      s.board[sq(s, '2A')] = STAR;
      endRound(s);
      expect(s.companies[0].price).toBe(600);
    });

    it('removes the star value of a company square the hole swallows', () => {
      const s = setup(0, ['1B', '2A', '2B', '3B'], '1A', 1900);
      s.board[sq(s, '3A')] = STAR;
      endRound(s);
      const [hole] = s.history[0].events.filter((e) => e.type === 'hole');
      const lostStars = hole.type === 'hole' && hole.to === sq(s, '2A') ? 1 : 0;
      expect(s.companies[0].price).toBe(1900 - 100 - 500 * lostStars);
    });
  });

  describe('high volatility', () => {
    /** Turns high volatility on with forced collapse/re-form odds. */
    function volatile(s: GameState, collapse: number, reform: number): GameState {
      s.config.highVolatility = true;
      s.config.holeCollapseChance = collapse;
      s.config.holeReformChance = reform;
      return s;
    }

    /** A high volatility game whose hole has already gone. */
    function holeless(reform: number): GameState {
      const s = volatile(blankGame('classic', 2, { blackHole: true }), 0, reform);
      s.hole = null;
      return s;
    }

    it('requires the black hole and speeds up its drift by 20 points', () => {
      expect(() => makeConfig('classic', 48, { highVolatility: true })).toThrow(/black hole/);
      expect(makeConfig('classic', 48, { blackHole: true })).toMatchObject({
        highVolatility: false,
        holeMoveChance: 0.2,
        holeCollapseChance: 0,
        holeReformChance: 0,
      });
      expect(makeConfig('classic', 48, { blackHole: true, highVolatility: true })).toMatchObject({
        highVolatility: true,
        holeMoveChance: 0.4,
        holeCollapseChance: 0.1,
        holeReformChance: 0.25,
      });
      expect(makeConfig('expanded', 48, { blackHole: true, highVolatility: true }).holeMoveChance).toBe(0.4);
      expect(makeConfig('huge', 48, { blackHole: true, highVolatility: true }).holeMoveChance).toBe(0.5);
    });

    it('collapses the hole into a star instead of drifting', () => {
      const s = volatile(setup(0, ['1B', '2A'], '1A'), 1, 1);
      endRound(s);
      expect(s.hole).toBeNull();
      expect(s.board[sq(s, '1A')]).toBe(STAR);
      expect(s.board).not.toContain(BLACK_HOLE);
      expect(s.companies[0].size).toBe(2);
      const events = s.history[0].events;
      expect(events).toContainEqual({ type: 'collapse', cell: sq(s, '1A') });
      expect(events.some((e) => e.type === 'hole' || e.type === 'reform')).toBe(false);
      expect(nearHole(s, 0)).toBe(false);
    });

    it('drifts as usual when the hole does not collapse', () => {
      const s = volatile(setup(0, ['1B', '2A', '2B', '3B'], '1A', 900), 0, 1);
      endRound(s);
      expect(s.history[0].events.filter((e) => e.type === 'hole')).toHaveLength(1);
      expect(s.board[s.hole!]).toBe(BLACK_HOLE);
    });

    it('re-forms the hole from an existing star in a later round', () => {
      const s = holeless(1);
      s.board[sq(s, '5E')] = STAR;
      endRound(s);
      expect(s.hole).toBe(sq(s, '5E'));
      expect(s.board[sq(s, '5E')]).toBe(BLACK_HOLE);
      expect(s.board.filter((v) => v === BLACK_HOLE)).toHaveLength(1);
      expect(s.history[0].events).toContainEqual({ type: 'reform', cell: sq(s, '5E') });
    });

    it('stays without a hole when there are no stars, or the re-form roll fails', () => {
      const noStars = holeless(1);
      endRound(noStars);
      expect(noStars.hole).toBeNull();
      expect(noStars.history[0].events).toEqual([]);

      const unlucky = holeless(0);
      unlucky.board[sq(unlucky, '5E')] = STAR;
      endRound(unlucky);
      expect(unlucky.hole).toBeNull();
      expect(unlucky.board[sq(unlucky, '5E')]).toBe(STAR);
    });

    it('plays deterministically from the seed, collapsing and re-forming', () => {
      const play = () => {
        let s = newGame(makeConfig('classic', 48, { blackHole: true, highVolatility: true }), 'hv1', ['A', 'B']);
        while (s.phase !== 'over') s = finishTurn(placeTile(s, s.candidates[0] ?? null), []);
        return s;
      };
      const a = play();
      const types = a.history.flatMap((h) => h.events).map((e) => e.type);
      expect(types).toContain('collapse');
      expect(types).toContain('reform');
      expect(replay(a.config, a.seed, ['A', 'B'], a.history.map((h) => ({ cell: h.cell, buys: h.buys })))).toEqual(play());
    });
  });
});

describe('short selling variant', () => {
  const SHORTING = { allowSelling: true, blackHole: true, allowShorting: true };

  /** Ann founds Altair ($600, 5 shares) holding `betelgeuse` shares of Betelgeuse ($1,000); the hole is far away. */
  function shortGame(betelgeuse = 0): GameState {
    const s = blankGame('classic', 2, SHORTING);
    s.hole = sq(s, '9L');
    s.board[s.hole] = BLACK_HOLE;
    s.board[sq(s, '4E')] = STAR;
    s.board[sq(s, '7C')] = companyTile(1);
    s.companies[1] = { size: 1, price: 1000 };
    s.players[0].shares[1] = betelgeuse;
    offer(s, sq(s, '4F'));
    applyPlace(s, sq(s, '4F'));
    return s;
  }

  it('needs both selling and the black hole', () => {
    expect(() => makeConfig('classic', 48, { allowShorting: true, allowSelling: true })).toThrow();
    expect(() => makeConfig('classic', 48, { allowShorting: true, blackHole: true })).toThrow();
    expect(makeConfig('classic', 48, SHORTING).allowShorting).toBe(true);
  });

  it('sells shares you do not own, up to your net worth', () => {
    const s = shortGame(); // Ann: $6,150 cash + 5 Altair at $600 = $9,150.
    expect(tradeLimits(s, 1, [])).toEqual({ min: -9, max: 6 });
    // Selling all 5 Altair and shorting 5 more uses $3,000 of the room and raises $6,000 to spend.
    expect(tradeLimits(s, 1, [-10])).toEqual({ min: -6, max: 12 });
    const next = finishTurn(s, [0, -9]);
    expect(next.players[0].shares[1]).toBe(-9);
    expect(next.players[0].cash).toBe(6150 + 9000);
    expect(next.history[0].events).toContainEqual({ type: 'sell', player: 0, company: 1, qty: 9, proceeds: 9000 });
    expect(() => finishTurn(s, [0, -10])).toThrow(/net worth/);
    expect(() => finishTurn(s, [0, 0, -1])).toThrow(/inactive company/);
  });

  it('still rejects selling more than you own without the option', () => {
    const s = shortGame();
    s.config.allowShorting = false;
    expect(tradeLimits(s, 0, []).min).toBe(-5);
    expect(() => finishTurn(s, [-6])).toThrow(/more shares than you own/);
  });

  it('charges dividends on shorts, and lets an over-the-cap short be kept or covered but not grown', () => {
    const s = shortGame(-10);
    // 5% of 5 × $600 earned, minus 5% of 10 × $1,000 owed.
    expect(s.pendingEvents).toContainEqual({ type: 'dividend', player: 0, amount: 150 - 500 });
    expect(s.players[0].cash).toBe(6000 - 350);
    expect(netWorth(s, 0)).toBe(5650 + 3000 - 10000);
    expect(tradeLimits(s, 1, [])).toEqual({ min: 0, max: 5 });
    expect(() => finishTurn(s, [0, -1])).toThrow(/net worth/);
    expect(finishTurn(s, []).players[0].shares[1]).toBe(-10);
    expect(finishTurn(s, [0, 3]).players[0].shares[1]).toBe(-7);
    expect(finishTurn(s, [-1]).players[0].shares).toEqual([4, -10, 0, 0, 0]);
  });

  it('lets a player in debt sell or short, but not buy', () => {
    const s = shortGame();
    s.players[0].cash = -500;
    expect(tradeLimits(s, 0, []).max).toBe(0);
    expect(() => finishTurn(s, [1])).toThrow(/Not enough cash/);
    expect(finishTurn(s, [-2]).players[0].cash).toBe(-500 + 1200);
  });

  it('closes a short in a merged-away company at the converted value, with no bonus', () => {
    const s = blankGame('classic', 3, SHORTING);
    s.hole = sq(s, '9L');
    s.board[s.hole] = BLACK_HOLE;
    for (const l of ['5C', '5D', '5E']) s.board[sq(s, l)] = companyTile(0);
    for (const l of ['5G', '6G', '7G', '7F']) s.board[sq(s, l)] = companyTile(1);
    s.companies[0] = { size: 3, price: 1000 };
    s.companies[1] = { size: 4, price: 600 };
    s.players[0].shares = [10, 3, 0, 0, 0];
    s.players[1].shares = [0, 6, 0, 0, 0];
    s.players[2].shares = [-9, 0, 0, 0, 0];
    offer(s, sq(s, '5F'));
    applyPlace(s, sq(s, '5F'));
    expect(s.companies[1].price).toBe(1600);
    // The whole 10 × $1,000 bonus goes to the only long holder.
    expect(s.players[0].shares).toEqual([0, 8, 0, 0, 0]);
    expect(s.players[0].cash).toBe(6000 + 10000 + 640);
    // −9 converts to −5 (rounded up), bought back at $1,600; cash may go negative.
    expect(s.players[2].shares).toEqual([0, 0, 0, 0, 0]);
    expect(s.players[2].cash).toBe(6000 - 8000);
    expect(s.pendingEvents).toContainEqual(
      expect.objectContaining({ type: 'merge', bonuses: [10000, 0, 0], converted: [5, 0, 0], covered: [0, 0, 8000] }),
    );
  });

  it('doubles a short when the company splits', () => {
    const s = blankGame('classic', 2, SHORTING);
    s.hole = sq(s, '9L');
    s.board[s.hole] = BLACK_HOLE;
    s.board[sq(s, '2B')] = companyTile(0);
    s.board[sq(s, '2D')] = STAR;
    s.companies[0] = { size: 1, price: 2600 };
    s.players[1].shares[0] = -7;
    offer(s, sq(s, '2C'));
    applyPlace(s, sq(s, '2C'));
    expect(s.players[1].shares[0]).toBe(-14);
  });
});
