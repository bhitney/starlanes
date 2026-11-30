import type { GameConfig } from './config';
import { rngFor } from './rng';

export const EMPTY = 0;
export const OUTPOST = 1;
export const STAR = 2;
const COMPANY_BASE = 10;

export const companyTile = (company: number): number => COMPANY_BASE + company;
/** Company index for a board value, or -1 if the square is not a company tile. */
export const tileCompany = (value: number): number => (value >= COMPANY_BASE ? value - COMPANY_BASE : -1);

export interface Company {
  size: number;
  price: number;
}

export interface Player {
  name: string;
  cash: number;
  shares: number[];
}

export type Outcome =
  | { kind: 'outpost' }
  | { kind: 'extend'; company: number }
  | { kind: 'form'; company: number }
  /** Companies in adjacency order (up, down, right, left); survivor first. */
  | { kind: 'merge'; companies: number[] };

export type GameEvent =
  | { type: 'outpost'; cell: number }
  | { type: 'skip' }
  | { type: 'extend'; cell: number; company: number; stars: number; outposts: number }
  | { type: 'form'; cell: number; company: number; player: number; stars: number; outposts: number }
  | {
      type: 'merge';
      cell: number;
      survivor: number;
      loser: number;
      bonuses: number[];
      converted: number[];
    }
  | { type: 'split'; company: number; price: number }
  | { type: 'dividend'; player: number; amount: number }
  | { type: 'buy'; player: number; company: number; qty: number; cost: number }
  | { type: 'sell'; player: number; company: number; qty: number; proceeds: number };

export interface TurnInput {
  /** Chosen square, or null when no legal square was available. */
  cell: number | null;
  /** Shares traded per company index (length = companyCount); negative = sold, when selling is allowed. */
  buys: number[];
}

export interface TurnRecord extends TurnInput {
  player: number;
  events: GameEvent[];
}

export type Phase = 'place' | 'buy' | 'over';

export interface GameState {
  config: GameConfig;
  seed: string;
  board: number[];
  companies: Company[];
  players: Player[];
  firstPlayer: number;
  currentPlayer: number;
  /** Completed turns. */
  moveNumber: number;
  phase: Phase;
  candidates: number[];
  /** Placement made this turn, while in the 'buy' phase. */
  pendingCell: number | null;
  pendingEvents: GameEvent[];
  history: TurnRecord[];
}

export class RuleError extends Error {}

export function newGame(config: GameConfig, seed: string, names: string[]): GameState {
  if (names.length < config.minPlayers || names.length > config.maxPlayers) {
    throw new RuleError(`Need ${config.minPlayers}-${config.maxPlayers} players`);
  }
  const mapRng = rngFor(seed, 'map');
  const board: number[] = [];
  for (let i = 0; i < config.rows * config.cols; i++) {
    board.push(mapRng() < config.starChance ? STAR : EMPTY);
  }
  const firstPlayer = config.randomStart ? Math.floor(rngFor(seed, 'first')() * names.length) : 0;
  const state: GameState = {
    config,
    seed,
    board,
    companies: Array.from({ length: config.companyCount }, () => ({ size: 0, price: config.startPrice })),
    players: names.map((name) => ({
      name,
      cash: config.startingCash,
      shares: new Array(config.companyCount).fill(0),
    })),
    firstPlayer,
    currentPlayer: firstPlayer,
    moveNumber: 0,
    phase: 'place',
    candidates: [],
    pendingCell: null,
    pendingEvents: [],
    history: [],
  };
  state.candidates = drawCandidates(state);
  return state;
}

export function cloneState(state: GameState): GameState {
  return structuredClone(state);
}

/** Orthogonal neighbours in the original's check order: up, down, right, left. */
export function neighbors(config: GameConfig, cell: number): number[] {
  const row = Math.floor(cell / config.cols);
  const col = cell % config.cols;
  const out: number[] = [];
  if (row > 0) out.push(cell - config.cols);
  if (row < config.rows - 1) out.push(cell + config.cols);
  if (col < config.cols - 1) out.push(cell + 1);
  if (col > 0) out.push(cell - 1);
  return out;
}

export const isActive = (state: GameState, company: number): boolean => state.companies[company].size > 0;

function firstFreeCompany(state: GameState): number {
  return state.companies.findIndex((c) => c.size === 0);
}

/**
 * What placing on `cell` would do, or null if the square cannot be offered:
 * it is occupied, or it would found a company while every company slot is taken.
 */
export function outcomeFor(state: GameState, cell: number): Outcome | null {
  if (state.board[cell] !== EMPTY) return null;
  const adjacent: number[] = [];
  let nearFeature = false;
  for (const n of neighbors(state.config, cell)) {
    const v = state.board[n];
    const c = tileCompany(v);
    if (c >= 0 && !adjacent.includes(c)) adjacent.push(c);
    if (v === STAR || v === OUTPOST) nearFeature = true;
  }
  if (adjacent.length >= 2) {
    const survivor = pickSurvivor(state, adjacent);
    return { kind: 'merge', companies: [survivor, ...adjacent.filter((c) => c !== survivor)] };
  }
  if (adjacent.length === 1) return { kind: 'extend', company: adjacent[0] };
  if (nearFeature) {
    const free = firstFreeCompany(state);
    return free >= 0 ? { kind: 'form', company: free } : null;
  }
  return { kind: 'outpost' };
}

/** Largest company survives; ties go to the first in adjacency order. */
function pickSurvivor(state: GameState, adjacent: number[]): number {
  let best = adjacent[0];
  for (const c of adjacent) {
    if (state.companies[c].size > state.companies[best].size) best = c;
  }
  return best;
}

export function legalCells(state: GameState): number[] {
  const out: number[] = [];
  for (let i = 0; i < state.board.length; i++) {
    if (outcomeFor(state, i)) out.push(i);
  }
  return out;
}

/** The turn's random choices, derived only from the seed, turn number and board. */
export function drawCandidates(state: GameState): number[] {
  const pool = legalCells(state);
  const rng = rngFor(state.seed, 'turn', state.moveNumber);
  const take = Math.min(state.config.candidateCount, pool.length);
  for (let i = 0; i < take; i++) {
    const j = i + Math.floor(rng() * (pool.length - i));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, take).sort((a, b) => a - b);
}

/** Absorb adjacent stars and outposts into `company` around `cell`. */
function absorb(state: GameState, cell: number, company: number): { stars: number; outposts: number } {
  const co = state.companies[company];
  let stars = 0;
  let outposts = 0;
  for (const n of neighbors(state.config, cell)) {
    if (state.board[n] === STAR) {
      co.price += state.config.starBonus;
      stars++;
    } else if (state.board[n] === OUTPOST) {
      state.board[n] = companyTile(company);
      co.size += 1;
      co.price += state.config.outpostBonus;
      outposts++;
    }
  }
  return { stars, outposts };
}

function checkSplit(state: GameState, company: number, events: GameEvent[]): void {
  const co = state.companies[company];
  while (co.price >= state.config.splitPrice) {
    co.price = Math.floor(co.price / 2);
    for (const p of state.players) p.shares[company] *= 2;
    events.push({ type: 'split', company, price: co.price });
  }
}

function merge(state: GameState, cell: number, survivor: number, loser: number, events: GameEvent[]): void {
  const s = state.companies[survivor];
  const l = state.companies[loser];
  const totalLoserShares = state.players.reduce((sum, p) => sum + p.shares[loser], 0);
  const bonuses = state.players.map((p) =>
    totalLoserShares > 0
      ? Math.floor((state.config.mergerBonusMultiple * p.shares[loser] * l.price) / totalLoserShares)
      : 0,
  );
  const converted = state.players.map((p) => Math.floor((p.shares[loser] + 1) / 2));
  state.players.forEach((p, i) => {
    p.cash += bonuses[i];
    p.shares[survivor] += converted[i];
    p.shares[loser] = 0;
  });
  s.size += l.size;
  s.price += l.price;
  const loserTile = companyTile(loser);
  for (let i = 0; i < state.board.length; i++) {
    if (state.board[i] === loserTile) state.board[i] = companyTile(survivor);
  }
  l.size = 0;
  l.price = state.config.startPrice;
  events.push({ type: 'merge', cell, survivor, loser, bonuses, converted });
  checkSplit(state, survivor, events);
}

function payDividends(state: GameState, events: GameEvent[]): void {
  const player = state.players[state.currentPlayer];
  let amount = 0;
  state.companies.forEach((co, i) => {
    if (co.size > 0) amount += Math.floor((player.shares[i] * co.price * state.config.dividendPercent) / 100);
  });
  player.cash += amount;
  events.push({ type: 'dividend', player: state.currentPlayer, amount });
}

/** Mutating placement; use `placeTile` for an immutable update. */
export function applyPlace(state: GameState, cell: number | null): void {
  if (state.phase !== 'place') throw new RuleError('Not in placement phase');
  const events: GameEvent[] = [];
  if (cell === null) {
    if (state.candidates.length > 0) throw new RuleError('A square must be chosen');
    events.push({ type: 'skip' });
  } else {
    if (!state.candidates.includes(cell)) throw new RuleError('That square is not one of this turn’s choices');
    const outcome = outcomeFor(state, cell);
    if (!outcome) throw new RuleError('Illegal square');
    switch (outcome.kind) {
      case 'outpost':
        state.board[cell] = OUTPOST;
        events.push({ type: 'outpost', cell });
        break;
      case 'extend': {
        const c = outcome.company;
        state.board[cell] = companyTile(c);
        state.companies[c].size += 1;
        state.companies[c].price += state.config.tileBonus;
        const { stars, outposts } = absorb(state, cell, c);
        events.push({ type: 'extend', cell, company: c, stars, outposts });
        checkSplit(state, c, events);
        break;
      }
      case 'form': {
        const c = outcome.company;
        const co = state.companies[c];
        co.size = 1;
        co.price = state.config.startPrice;
        state.board[cell] = companyTile(c);
        state.players[state.currentPlayer].shares[c] += state.config.founderShares;
        const { stars, outposts } = absorb(state, cell, c);
        events.push({ type: 'form', cell, company: c, player: state.currentPlayer, stars, outposts });
        checkSplit(state, c, events);
        break;
      }
      case 'merge': {
        const [survivor, ...losers] = outcome.companies;
        losers.sort((a, b) => state.companies[b].size - state.companies[a].size);
        for (const loser of losers) merge(state, cell, survivor, loser, events);
        state.board[cell] = companyTile(survivor);
        state.companies[survivor].size += 1;
        const { stars, outposts } = absorb(state, cell, survivor);
        if (stars || outposts) events.push({ type: 'extend', cell, company: survivor, stars, outposts });
        checkSplit(state, survivor, events);
        break;
      }
    }
  }
  payDividends(state, events);
  state.pendingCell = cell;
  state.pendingEvents = events;
  state.phase = 'buy';
}

export function placeTile(state: GameState, cell: number | null): GameState {
  const next = cloneState(state);
  applyPlace(next, cell);
  return next;
}

export function normalizeBuys(state: GameState, buys: readonly number[]): number[] {
  const out = new Array(state.config.companyCount).fill(0);
  buys.forEach((q, i) => {
    if (i < out.length) out[i] = q;
  });
  return out;
}

export function purchaseCost(state: GameState, buys: readonly number[]): number {
  return buys.reduce((sum, q, i) => sum + q * (state.companies[i]?.price ?? 0), 0);
}

/** Mutating end-of-turn trading; use `finishTurn` for an immutable update. Sales settle before purchases. */
export function applyFinish(state: GameState, rawBuys: readonly number[]): void {
  if (state.phase !== 'buy') throw new RuleError('Not in buying phase');
  if (rawBuys.length > state.config.companyCount) throw new RuleError('Too many companies in purchase');
  const buys = normalizeBuys(state, rawBuys);
  const player = state.players[state.currentPlayer];
  buys.forEach((q, i) => {
    if (!Number.isInteger(q)) throw new RuleError('Share counts must be whole numbers');
    if (q > 0 && !isActive(state, i)) throw new RuleError('Cannot buy shares in an inactive company');
    if (q < 0 && !state.config.allowSelling) throw new RuleError('Selling is not allowed in this game');
    if (q < 0 && -q > player.shares[i]) throw new RuleError('Cannot sell more shares than you own');
  });
  const cost = purchaseCost(state, buys);
  if (cost > player.cash) throw new RuleError('Not enough cash');
  const events = state.pendingEvents;
  buys.forEach((q, i) => {
    if (q < 0) {
      const proceeds = -q * state.companies[i].price;
      player.shares[i] += q;
      player.cash += proceeds;
      events.push({ type: 'sell', player: state.currentPlayer, company: i, qty: -q, proceeds });
    }
  });
  buys.forEach((q, i) => {
    if (q > 0) {
      const c = q * state.companies[i].price;
      player.shares[i] += q;
      player.cash -= c;
      events.push({ type: 'buy', player: state.currentPlayer, company: i, qty: q, cost: c });
    }
  });
  state.history.push({ player: state.currentPlayer, cell: state.pendingCell, buys, events });
  state.pendingCell = null;
  state.pendingEvents = [];
  state.moveNumber += 1;
  if (state.moveNumber >= state.config.totalMoves) {
    state.phase = 'over';
    state.candidates = [];
  } else {
    state.currentPlayer = (state.currentPlayer + 1) % state.players.length;
    state.phase = 'place';
    state.candidates = drawCandidates(state);
  }
}

export function finishTurn(state: GameState, buys: readonly number[]): GameState {
  const next = cloneState(state);
  applyFinish(next, buys);
  return next;
}

/**
 * Allowed trade range for `company` alongside the other planned trades:
 * `min` is the most that can be sold (as a negative number), `max` the most that can be bought.
 * `max` is negative when the other planned purchases rely on selling this company.
 */
export function tradeLimits(
  state: GameState,
  company: number,
  plannedBuys: readonly number[],
): { min: number; max: number } {
  if (!isActive(state, company)) return { min: 0, max: 0 };
  const player = state.players[state.currentPlayer];
  const others = plannedBuys.reduce(
    (sum, q, i) => (i === company ? sum : sum + q * state.companies[i].price),
    0,
  );
  const min = state.config.allowSelling ? -player.shares[company] : 0;
  const max = Math.floor((player.cash - others) / state.companies[company].price);
  return { min, max: Math.max(min, max) };
}

/** Most shares of `company` the current player can afford alongside the other planned trades. */
export function maxAffordable(state: GameState, company: number, plannedBuys: readonly number[]): number {
  return Math.max(0, tradeLimits(state, company, plannedBuys).max);
}

export function netWorth(state: GameState, player: number): number {
  const p = state.players[player];
  return p.cash + state.companies.reduce((sum, co, i) => sum + (co.size > 0 ? p.shares[i] * co.price : 0), 0);
}

export interface Standing {
  player: number;
  name: string;
  worth: number;
}

export function standings(state: GameState): Standing[] {
  return state.players
    .map((p, i) => ({ player: i, name: p.name, worth: netWorth(state, i) }))
    .sort((a, b) => b.worth - a.worth);
}

/** Rebuild a game from its move log, validating every move. */
export function replay(config: GameConfig, seed: string, names: string[], turns: readonly TurnInput[]): GameState {
  const state = newGame(config, seed, names);
  turns.forEach((t, i) => {
    try {
      applyPlace(state, t.cell);
      applyFinish(state, t.buys);
    } catch (e) {
      throw new RuleError(`Invalid move ${i + 1}: ${(e as Error).message}`);
    }
  });
  return state;
}
