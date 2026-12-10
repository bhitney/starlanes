import {
  applyFinish,
  applyPlace,
  cloneState,
  companyTile,
  EMPTY,
  nearHole,
  neighbors,
  netWorth,
  OUTPOST,
  sharePrice,
  shortValue,
  STAR,
  tileCompany,
  tradeLimits,
  type CpuLevel,
  type GameState,
  type TurnInput,
} from './game';
import { rngFor } from './rng';

/**
 * A simple computer player. It looks one move ahead: it tries each offered square,
 * scores the result with a rough "what will these shares be worth by the end" estimate,
 * then spends its cash on the companies with the best outlook.
 *
 * Its choices are seeded by the game and move number, so reopening a link replays the
 * same computer move, and its moves go into the link like anyone else's. That means
 * tuning this file later never changes games already in progress.
 */

/** Chance a newly offered growth square actually gets played by someone. */
const PICK_CHANCE = 0.5;
/** Companies run out of room as the map fills, so damp the raw growth estimate. */
const GROWTH_DAMPING = 0.6;
/** Short a company whose outlook is this far behind the best one... */
const SHORT_BELOW = 0.5;
/** ...and buy it back once it has caught up this far. */
const COVER_ABOVE = 0.75;
/** Share of net worth the computer is willing to have out on short. */
const SHORT_BUDGET = 0.5;

/** How boldly a computer trades. Aggressive is the original all-in style; Normal spreads and limits risk. */
interface Risk {
  shortBelow: number;
  coverAbove: number;
  shortBudget: number;
  sellBelow: number;
  /** Most of net worth to hold in one company (Infinity = no cap). */
  maxPosition: number;
  /** Share of net worth kept back as cash. */
  reserve: number;
  /** Only buy companies expected to gain at least this much over their price. */
  minRatio: number;
}

const AGGRESSIVE: Risk = {
  shortBelow: SHORT_BELOW,
  coverAbove: COVER_ABOVE,
  shortBudget: SHORT_BUDGET,
  sellBelow: 0.8,
  maxPosition: Infinity,
  reserve: 0,
  minRatio: 0,
};
const CAUTIOUS: Risk = {
  shortBelow: 0.3,
  coverAbove: 0.9,
  shortBudget: 0.1,
  sellBelow: 0.7,
  maxPosition: 0.4,
  reserve: 0.1,
  minRatio: 1,
};

interface Context {
  futureTurns: number;
  emptyCells: number;
  bestRatio: number;
}

function context(state: GameState): Context {
  const ctx: Context = {
    futureTurns: Math.max(0, state.config.totalMoves - state.moveNumber - 1),
    emptyCells: Math.max(1, state.board.filter((v) => v === EMPTY).length),
    bestRatio: 1,
  };
  state.companies.forEach((co, i) => {
    if (co.size > 0) ctx.bestRatio = Math.max(ctx.bestRatio, outlook(state, i, ctx) / sharePrice(state, i));
  });
  return ctx;
}

/** Rough worth of one share of `company` by the end of the game, including dividends to come. */
function outlook(state: GameState, company: number, ctx: Context): number {
  const { config, board } = state;
  const co = state.companies[company];
  const price = sharePrice(state, company);
  if (co.size === 0) return 0;
  if (ctx.futureTurns === 0) return price;

  const tile = companyTile(company);
  const frontier = new Set<number>();
  let holeContacts = 0;
  for (let i = 0; i < board.length; i++) {
    if (board[i] !== tile) continue;
    for (const n of neighbors(config, i)) {
      if (board[n] === EMPTY) frontier.add(n);
      if (n === state.hole) holeContacts++;
    }
  }
  let gain = 0;
  for (const f of frontier) {
    gain += config.tileBonus;
    for (const n of neighbors(config, f)) {
      if (board[n] === STAR) gain += config.starBonus;
      else if (board[n] === OUTPOST) {
        gain += config.outpostBonus;
        for (const m of neighbors(config, n)) if (board[m] === STAR) gain += config.starBonus;
      }
    }
  }
  const avgGain = frontier.size ? gain / frontier.size : 0;
  const offered = Math.min(1, (config.candidateCount * frontier.size) / ctx.emptyCells);
  const growth = ctx.futureTurns * GROWTH_DAMPING * offered * PICK_CHANCE * avgGain;

  let value = price + growth * (price / co.price);
  const ownTurns = ctx.futureTurns / state.players.length;
  value += ((price + value) / 2) * (config.dividendPercent / 100) * ownTurns;

  if (nearHole(state, company)) {
    const rounds = ownTurns;
    // The discount lifts if the hole drifts away; meanwhile it may swallow a square.
    const recover = Math.min(0.6, 0.15 * rounds);
    value += recover * (co.price - price);
    const risk = Math.min(0.9, rounds * config.holeMoveChance * 0.25 * holeContacts);
    value = co.size <= config.holeMinSize ? value * (1 - risk) : value - risk * config.tileBonus;
  }
  return Math.max(0, value);
}

/** Estimated final worth of `player`: shares at their outlook, and cash that can be put to work. */
function evaluate(state: GameState, player: number, ctx: Context): number {
  const p = state.players[player];
  let worth = p.cash * (1 + 0.5 * (ctx.bestRatio - 1));
  state.companies.forEach((co, i) => {
    if (co.size > 0 && p.shares[i] !== 0) worth += p.shares[i] * outlook(state, i, ctx);
  });
  return worth;
}

/** Whether an empty square touches both `company` and another company, so a merger could hit it. */
function mergerRisk(state: GameState, company: number): boolean {
  const tile = companyTile(company);
  return state.board.some((v, cell) => {
    if (v !== EMPTY) return false;
    const touching = neighbors(state.config, cell).map((n) => state.board[n]);
    return touching.includes(tile) && touching.some((t) => t !== tile && tileCompany(t) >= 0);
  });
}

/** How much better off `me` is than the opposition, by estimate. */
function standing(state: GameState, me: number): number {
  const ctx = context(state);
  const worths = state.players.map((_, i) => evaluate(state, i, ctx));
  const rivals = worths.filter((_, i) => i !== me);
  const mean = rivals.reduce((a, b) => a + b, 0) / rivals.length;
  return worths[me] - (0.5 * mean + 0.5 * Math.max(...rivals));
}

/** Which offered square to play (null only when nothing is offered). */
export function chooseCell(state: GameState, level: CpuLevel = 'normal'): number | null {
  if (!state.candidates.length) return null;
  const rng = rngFor(state.seed, 'cpu', state.moveNumber, 'place');
  if (level === 'easy' && rng() < 0.4) return state.candidates[Math.floor(rng() * state.candidates.length)];
  const me = state.currentPlayer;
  let best = state.candidates[0];
  let bestScore = -Infinity;
  for (const cell of state.candidates) {
    const trial = cloneState(state);
    applyPlace(trial, cell);
    let score = standing(trial, me);
    if (level === 'easy') score *= 0.7 + 0.6 * rng();
    if (score > bestScore) {
      bestScore = score;
      best = cell;
    }
  }
  return best;
}

/** Trades for the buy phase: positive buys, negative sells (only when selling is allowed). */
export function chooseTrades(state: GameState, level: CpuLevel = 'normal'): number[] {
  const trades = new Array(state.config.companyCount).fill(0);
  const player = state.players[state.currentPlayer];
  const ctx = context(state);
  const active = state.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
  if (!active.length) return trades;
  const ratio = (i: number) => outlook(state, i, ctx) / sharePrice(state, i);
  const rng = rngFor(state.seed, 'cpu', state.moveNumber, 'trade');

  if (level === 'easy') {
    const pick = active[Math.floor(rng() * active.length)];
    const budget = player.cash * (0.3 + 0.5 * rng());
    trades[pick] = Math.max(0, Math.floor(budget / sharePrice(state, pick)));
    return trades;
  }

  const risk = level === 'aggressive' ? AGGRESSIVE : CAUTIOUS;
  let cash = player.cash;
  const ranked = [...active].sort((a, b) => ratio(b) - ratio(a));
  if (state.config.allowSelling && ctx.futureTurns > 0) {
    const top = ratio(ranked[0]);
    for (const i of active) {
      if (player.shares[i] > 0 && ratio(i) < top * risk.sellBelow) {
        trades[i] = -player.shares[i];
        cash += player.shares[i] * sharePrice(state, i);
      }
    }
  }
  cash = tradeShorts(state, trades, cash, ratio, risk);
  const worth = Math.max(0, netWorth(state, state.currentPlayer));
  cash -= Math.min(cash, risk.reserve * worth);
  for (const i of ranked) {
    if (trades[i] < 0 || player.shares[i] + trades[i] < 0) continue;
    if (ratio(i) < risk.minRatio) continue;
    const price = sharePrice(state, i);
    let afford = cash;
    if (risk.maxPosition !== Infinity) {
      const held = Math.max(0, player.shares[i] + trades[i]) * price;
      afford = Math.min(afford, Math.max(0, risk.maxPosition * worth - held));
    }
    const qty = Math.max(0, Math.floor(afford / price));
    trades[i] += qty;
    cash -= qty * sharePrice(state, i);
  }
  return trades;
}

/**
 * Short selling: buy back shorts that have caught up with the best company or could be
 * swept into a merger, and short the laggards (away from any merger) to raise cash for the leaders.
 * Updates `trades` and returns the cash left to spend.
 */
function tradeShorts(
  state: GameState,
  trades: number[],
  cash: number,
  ratio: (i: number) => number,
  risk: Risk,
): number {
  const player = state.players[state.currentPlayer];
  const active = state.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
  const top = Math.max(...active.map(ratio));
  for (const i of active) {
    if (player.shares[i] >= 0 || (ratio(i) < top * risk.coverAbove && !mergerRisk(state, i))) continue;
    const price = sharePrice(state, i);
    const qty = Math.max(0, Math.min(-player.shares[i], Math.floor(cash / price)));
    trades[i] += qty;
    cash -= qty * price;
  }
  const after = () => player.shares.map((n, j) => n + trades[j]);
  let room =
    risk.shortBudget * Math.max(0, netWorth(state, state.currentPlayer)) - shortValue(state, after());
  const laggards = active
    .filter((i) => player.shares[i] + trades[i] <= 0 && trades[i] <= 0)
    .filter((i) => ratio(i) < top * risk.shortBelow && !mergerRisk(state, i))
    .sort((a, b) => ratio(a) - ratio(b));
  for (const i of laggards) {
    const price = sharePrice(state, i);
    const qty = Math.min(Math.floor(room / price), trades[i] - tradeLimits(state, i, trades).min);
    if (qty <= 0) continue;
    trades[i] -= qty;
    cash += qty * price;
    room -= qty * price;
  }
  return cash;
}

/** The computer's whole turn from the placement phase. */
export function cpuTurn(state: GameState, level: CpuLevel = 'normal'): TurnInput {
  const cell = chooseCell(state, level);
  const trial = cloneState(state);
  applyPlace(trial, cell);
  return { cell, buys: chooseTrades(trial, level) };
}

/** Plays the current (computer) player's turn and returns the new state. */
export function playCpuTurn(state: GameState): GameState {
  const level = state.players[state.currentPlayer].cpu ?? 'normal';
  const { cell, buys } = cpuTurn(state, level);
  const next = cloneState(state);
  applyPlace(next, cell);
  applyFinish(next, buys);
  return next;
}
