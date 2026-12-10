import type { GameConfig } from './config';
import { rngFor } from './rng';

export const EMPTY = 0;
export const OUTPOST = 1;
export const STAR = 2;
export const BLACK_HOLE = 3;
const COMPANY_BASE = 10;

export const companyTile = (company: number): number => COMPANY_BASE + company;
/** Company index for a board value, or -1 if the square is not a company tile. */
export const tileCompany = (value: number): number => (value >= COMPANY_BASE ? value - COMPANY_BASE : -1);

export interface Company {
  size: number;
  price: number;
}

/** Computer player strength; human players have no level. */
export type CpuLevel = 'easy' | 'normal' | 'aggressive';

export interface Player {
  name: string;
  cash: number;
  shares: number[];
  /** Set when this seat is played by the computer. */
  cpu?: CpuLevel;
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
      /** Cash each player paid to close a short in the absorbed company (0 if none); absent in older games' events. */
      covered?: number[];
    }
  | { type: 'split'; company: number; price: number }
  | { type: 'dividend'; player: number; amount: number }
  | { type: 'buy'; player: number; company: number; qty: number; cost: number }
  | { type: 'sell'; player: number; company: number; qty: number; proceeds: number }
  /** The black hole drifted from `from` to `to`, swallowing what was there (`company` is -1 unless a company square). */
  | { type: 'hole'; from: number; to: number; swallowed: 'nothing' | 'star' | 'outpost' | 'company'; company: number }
  /** High Volatility: the black hole at `cell` collapsed into a star. */
  | { type: 'collapse'; cell: number }
  /** High Volatility: the star at `cell` collapsed into a new black hole. */
  | { type: 'reform'; cell: number }
  /** A company shrank below the minimum size; `lost` is each player's now-worthless share count. */
  | { type: 'bankrupt'; company: number; lost: number[] };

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
  /** Square holding the black hole, when that variant is on. */
  hole: number | null;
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

export function newGame(
  config: GameConfig,
  seed: string,
  names: string[],
  cpu: readonly (CpuLevel | null | undefined)[] = [],
): GameState {
  if (names.length < config.minPlayers || names.length > config.maxPlayers) {
    throw new RuleError(`Need ${config.minPlayers}-${config.maxPlayers} players`);
  }
  const mapRng = rngFor(seed, 'map');
  const board: number[] = [];
  for (let i = 0; i < config.rows * config.cols; i++) {
    board.push(mapRng() < config.starChance ? STAR : EMPTY);
  }
  const hole = config.blackHole ? placeHole(config, seed, board) : null;
  const firstPlayer = config.randomStart ? Math.floor(rngFor(seed, 'first')() * names.length) : 0;
  const state: GameState = {
    config,
    seed,
    board,
    hole,
    companies: Array.from({ length: config.companyCount }, () => ({ size: 0, price: config.startPrice })),
    players: names.map((name, i) => ({
      name,
      cash: config.startingCash,
      shares: new Array(config.companyCount).fill(0),
      ...(cpu[i] ? { cpu: cpu[i] } : {}),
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

/** Seeded starting square for the black hole: away from the edge and stars when possible. */
function placeHole(config: GameConfig, seed: string, board: number[]): number {
  const empty = board.map((_, i) => i).filter((i) => board[i] === EMPTY);
  const open = empty.filter((i) => {
    const near = neighbors(config, i);
    return near.length === 4 && near.every((n) => board[n] === EMPTY);
  });
  const pool = open.length > 0 ? open : empty;
  const cell = pool[Math.floor(rngFor(seed, 'hole')() * pool.length)];
  board[cell] = BLACK_HOLE;
  return cell;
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

/** True while any of the company's squares borders the black hole. */
export function nearHole(state: GameState, company: number): boolean {
  if (state.hole === null) return false;
  const tile = companyTile(company);
  return neighbors(state.config, state.hole).some((n) => state.board[n] === tile);
}

/** Price shares actually trade at: the base price, discounted while the company borders the black hole. */
export function sharePrice(state: GameState, company: number): number {
  const base = state.companies[company].price;
  return nearHole(state, company) ? Math.floor((base * (100 - state.config.holePenaltyPercent)) / 100) : base;
}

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
      if (state.config.starAccounting) {
        for (const m of neighbors(state.config, n)) {
          if (state.board[m] === STAR) co.price += state.config.starBonus;
        }
      }
    }
  }
  return { stars, outposts };
}

/** Company squares bordering `cell`, one entry per bordering square (so a company can appear more than once). */
function bordering(state: GameState, cell: number): number[] {
  return neighbors(state.config, cell)
    .map((n) => tileCompany(state.board[n]))
    .filter((c) => c >= 0);
}

/** A star appeared (+) or disappeared (-) at `cell`: adjust every bordering company by $500 per bordering square. */
function starChanged(state: GameState, cell: number, sign: 1 | -1, events: GameEvent[]): void {
  if (!state.config.starAccounting) return;
  for (const c of bordering(state, cell)) {
    const co = state.companies[c];
    co.price = Math.max(state.config.startPrice, co.price + sign * state.config.starBonus);
  }
  for (const c of new Set(bordering(state, cell))) checkSplit(state, c, events);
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
  // Only long holders share the bonus and convert; shorts are closed below at the converted value.
  const totalLoserShares = state.players.reduce((sum, p) => sum + Math.max(0, p.shares[loser]), 0);
  const loserPrice = sharePrice(state, loser);
  const bonuses = state.players.map((p) =>
    p.shares[loser] > 0
      ? Math.floor((state.config.mergerBonusMultiple * p.shares[loser] * loserPrice) / totalLoserShares)
      : 0,
  );
  const converted = state.players.map((p) => (p.shares[loser] > 0 ? Math.floor((p.shares[loser] + 1) / 2) : 0));
  const owed = state.players.map((p) => (p.shares[loser] < 0 ? Math.floor((1 - p.shares[loser]) / 2) : 0));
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
  const coverPrice = sharePrice(state, survivor);
  const covered = owed.map((n) => n * coverPrice);
  state.players.forEach((p, i) => (p.cash -= covered[i]));
  events.push({ type: 'merge', cell, survivor, loser, bonuses, converted, covered });
  checkSplit(state, survivor, events);
}

function payDividends(state: GameState, events: GameEvent[]): void {
  const player = state.players[state.currentPlayer];
  let amount = 0;
  state.companies.forEach((co, i) => {
    if (co.size > 0) {
      // Truncating keeps a short's payment the mirror image of a long's dividend.
      amount += Math.trunc((player.shares[i] * sharePrice(state, i) * state.config.dividendPercent) / 100);
    }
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
  return buys.reduce((sum, q, i) => sum + (i < state.companies.length ? q * sharePrice(state, i) : 0), 0);
}

/** Once per round there is a chance the black hole drifts one square, swallowing whatever is there. */
function driftHole(state: GameState, moveNumber: number, events: GameEvent[]): void {
  if (state.hole === null) return;
  const rng = rngFor(state.seed, 'hole', moveNumber);
  if (rng() >= state.config.holeMoveChance) return;
  const options = neighbors(state.config, state.hole);
  const from = state.hole;
  const to = options[Math.floor(rng() * options.length)];
  const value = state.board[to];
  const company = tileCompany(value);
  state.board[from] = EMPTY;
  state.board[to] = BLACK_HOLE;
  state.hole = to;
  const swallowed = company >= 0 ? 'company' : value === STAR ? 'star' : value === OUTPOST ? 'outpost' : 'nothing';
  events.push({ type: 'hole', from, to, swallowed, company });
  if (value === STAR) {
    starChanged(state, to, -1, events);
    return;
  }
  if (company < 0) return;
  const co = state.companies[company];
  co.size -= 1;
  const starsLost = state.config.starAccounting
    ? neighbors(state.config, to).filter((n) => state.board[n] === STAR).length
    : 0;
  co.price = Math.max(state.config.startPrice, co.price - state.config.tileBonus - starsLost * state.config.starBonus);
  if (co.size >= state.config.holeMinSize) return;
  const lost = state.players.map((p) => p.shares[company]);
  for (const p of state.players) p.shares[company] = 0;
  const tile = companyTile(company);
  for (let i = 0; i < state.board.length; i++) {
    if (state.board[i] === tile) state.board[i] = EMPTY;
  }
  co.size = 0;
  co.price = state.config.startPrice;
  events.push({ type: 'bankrupt', company, lost });
}

/**
 * The black hole's once-per-round step. Without High Volatility it only drifts. With it, the hole may
 * first collapse into a star (and then doesn't drift), or, while there is no hole, a random star may
 * become one. Collapse and re-formation use their own random streams so other games replay unchanged.
 */
export function roundHole(state: GameState, moveNumber: number, events: GameEvent[]): void {
  if (!state.config.highVolatility) {
    driftHole(state, moveNumber, events);
    return;
  }
  if (state.hole !== null) {
    if (rngFor(state.seed, 'collapse', moveNumber)() < state.config.holeCollapseChance) {
      const cell = state.hole;
      state.board[cell] = STAR;
      state.hole = null;
      events.push({ type: 'collapse', cell });
      starChanged(state, cell, 1, events);
      return;
    }
    driftHole(state, moveNumber, events);
    return;
  }
  const rng = rngFor(state.seed, 'reform', moveNumber);
  if (rng() >= state.config.holeReformChance) return;
  const stars: number[] = [];
  state.board.forEach((v, i) => {
    if (v === STAR) stars.push(i);
  });
  if (stars.length === 0) return;
  const cell = stars[Math.floor(rng() * stars.length)];
  state.board[cell] = BLACK_HOLE;
  state.hole = cell;
  events.push({ type: 'reform', cell });
  starChanged(state, cell, -1, events);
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
    if (q < 0 && !isActive(state, i)) throw new RuleError('Cannot sell shares in an inactive company');
    if (q < 0 && -q > player.shares[i] && !state.config.allowShorting) {
      throw new RuleError('Cannot sell more shares than you own');
    }
  });
  const adding = buys.some((q, i) => player.shares[i] + q < Math.min(player.shares[i], 0));
  if (adding && shortValue(state, player.shares.map((n, i) => n + buys[i])) > netWorth(state, state.currentPlayer)) {
    throw new RuleError('Short positions cannot be worth more than your net worth');
  }
  // Purchases (including buying back a short) must be paid for; a player in debt can still sell.
  const cost = purchaseCost(state, buys);
  if (buys.some((q) => q > 0) && cost > player.cash) throw new RuleError('Not enough cash');
  const events = state.pendingEvents;
  buys.forEach((q, i) => {
    if (q < 0) {
      const proceeds = -q * sharePrice(state, i);
      player.shares[i] += q;
      player.cash += proceeds;
      events.push({ type: 'sell', player: state.currentPlayer, company: i, qty: -q, proceeds });
    }
  });
  buys.forEach((q, i) => {
    if (q > 0) {
      const c = q * sharePrice(state, i);
      player.shares[i] += q;
      player.cash -= c;
      events.push({ type: 'buy', player: state.currentPlayer, company: i, qty: q, cost: c });
    }
  });
  const completed = state.moveNumber + 1;
  if (completed < state.config.totalMoves && completed % state.players.length === 0) {
    roundHole(state, completed, events);
  }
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
  const price = sharePrice(state, company);
  const others = plannedBuys.reduce(
    (sum, q, i) => (i === company ? sum : sum + q * sharePrice(state, i)),
    0,
  );
  const shares = player.shares[company];
  let min = state.config.allowSelling ? -shares : 0;
  if (state.config.allowShorting) {
    // Total short value may not exceed net worth; an existing short over the cap can be kept but not grown.
    const after = player.shares.map((n, i) => (i === company ? 0 : n + (plannedBuys[i] ?? 0)));
    const room = netWorth(state, state.currentPlayer) - shortValue(state, after);
    min = Math.min(0, -Math.floor(Math.max(0, room) / price) - shares);
  }
  let max = Math.floor((player.cash - others) / price);
  // In debt with nothing else to pay for: no purchase is possible, but no sale is required either.
  if (max < 0 && !plannedBuys.some((q, i) => i !== company && q > 0)) max = 0;
  return { min, max: Math.max(min, max) };
}

/** Value of the short (negative) positions in `shares` at current trading prices. */
export function shortValue(state: GameState, shares: readonly number[]): number {
  return state.companies.reduce(
    (sum, co, i) => (co.size > 0 && shares[i] < 0 ? sum - shares[i] * sharePrice(state, i) : sum),
    0,
  );
}

/** Most shares of `company` the current player can afford alongside the other planned trades. */
export function maxAffordable(state: GameState, company: number, plannedBuys: readonly number[]): number {
  return Math.max(0, tradeLimits(state, company, plannedBuys).max);
}

export function netWorth(state: GameState, player: number): number {
  const p = state.players[player];
  return p.cash + state.companies.reduce((sum, co, i) => sum + (co.size > 0 ? p.shares[i] * sharePrice(state, i) : 0), 0);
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

/** Per-move snapshots for the final-screen charts; index 0 is the start, then one entry per move. */
export interface GameHistory {
  /** Net worth per player. */
  worth: number[][];
  /** Trading share price per company; null while the company doesn't exist. */
  price: (number | null)[][];
  /** Share price × shares held by players, per company; null while the company doesn't exist. */
  cap: (number | null)[][];
  /** Move numbers at which each company split. */
  splits: number[][];
}

/** Rebuild the per-move chart history from the move log. */
export function gameHistory(state: GameState): GameHistory {
  const s = newGame(
    state.config,
    state.seed,
    state.players.map((p) => p.name),
    state.players.map((p) => p.cpu),
  );
  const companies = s.companies.map((_, i) => i);
  const h: GameHistory = {
    worth: s.players.map(() => []),
    price: companies.map(() => []),
    cap: companies.map(() => []),
    splits: companies.map(() => []),
  };
  const snapshot = () => {
    h.worth.forEach((points, i) => points.push(netWorth(s, i)));
    for (const c of companies) {
      const price = s.companies[c].size > 0 ? sharePrice(s, c) : null;
      const held = s.players.reduce((sum, p) => sum + Math.max(0, p.shares[c]), 0);
      h.price[c].push(price);
      h.cap[c].push(price === null ? null : price * held);
    }
  };
  snapshot();
  state.history.forEach((t, m) => {
    applyPlace(s, t.cell);
    applyFinish(s, t.buys);
    for (const e of t.events) if (e.type === 'split') h.splits[e.company].push(m + 1);
    snapshot();
  });
  return h;
}

/** Rebuild a game from its move log, validating every move. */
export function replay(
  config: GameConfig,
  seed: string,
  names: string[],
  turns: readonly TurnInput[],
  cpu: readonly (CpuLevel | null | undefined)[] = [],
): GameState {
  const state = newGame(config, seed, names, cpu);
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
