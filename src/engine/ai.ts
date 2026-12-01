import {
  applyFinish,
  applyPlace,
  cloneState,
  companyTile,
  EMPTY,
  nearHole,
  neighbors,
  OUTPOST,
  sharePrice,
  STAR,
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
      else if (board[n] === OUTPOST) gain += config.outpostBonus;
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
    if (co.size > 0 && p.shares[i] > 0) worth += p.shares[i] * outlook(state, i, ctx);
  });
  return worth;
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
    trades[pick] = Math.floor(budget / sharePrice(state, pick));
    return trades;
  }

  let cash = player.cash;
  const ranked = [...active].sort((a, b) => ratio(b) - ratio(a));
  if (state.config.allowSelling && ctx.futureTurns > 0) {
    const top = ratio(ranked[0]);
    for (const i of active) {
      if (player.shares[i] > 0 && ratio(i) < top * 0.8) {
        trades[i] = -player.shares[i];
        cash += player.shares[i] * sharePrice(state, i);
      }
    }
  }
  for (const i of ranked) {
    if (trades[i] < 0) continue;
    const qty = Math.floor(cash / sharePrice(state, i));
    trades[i] = qty;
    cash -= qty * sharePrice(state, i);
  }
  return trades;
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
