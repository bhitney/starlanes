import { decodeSpec, decodeState, encodeState, findDivergence, specFromState } from '../engine/codec';
import { cellLabel, COLUMN_LETTERS, COMPANIES, makeConfig, PRESETS, type PresetId } from '../engine/config';
import {
  BLACK_HOLE,
  finishTurn,
  nearHole,
  netWorth,
  newGame,
  OUTPOST,
  placeTile,
  purchaseCost,
  replay,
  sharePrice,
  STAR,
  standings,
  tileCompany,
  tradeLimits,
  gameHistory,
  type CpuLevel,
  type GameState,
} from '../engine/game';
import { playCpuTurn } from '../engine/ai';
import { randomSeed } from '../engine/rng';
import { coLabel, describeEvents, describeOutcome, describeTurn, esc, money } from './format';
import { canShareNative, copyText, gameUrl, mailHref, shareNative, smsHref } from './share';
import { getSaved, listSaved, removeSaved, saveGame, type SavedGame } from './storage';

interface SetupView {
  name: 'setup';
  preset: PresetId;
  length: number;
  names: string[];
  /** Computer level per seat; null for a human. */
  cpu: (CpuLevel | null)[];
  randomStart: boolean;
  allowSelling: boolean;
  blackHole: boolean;
  /** Only takes effect with both selling and the black hole on. */
  allowShorting: boolean;
  /** Only takes effect with the black hole on. */
  highVolatility: boolean;
}

interface GameView {
  name: 'game';
  /** Live state; may be mid-turn ('buy' phase), which is never put in the link. */
  state: GameState;
  selected: number | null;
  buys: number[];
  /**
   * 'handoff' = turn just finished on this device; show the send/pass options.
   * 'cpu' = computer players are taking their turns.
   */
  mode: 'play' | 'handoff' | 'cpu';
  recapOpen: boolean;
  newer: SavedGame | null;
  /** Set when the link rewrites history this device already saw; play waits until the player chooses. */
  changed: { saved: SavedGame; what: string } | null;
  /** Which history chart the final screen shows. */
  chart: ChartKind;
  /** Final screen: number of moves shown by the move browser. */
  at: number;
  /** Final screen: move browser is stepping forward automatically. */
  playing: boolean;
}

type ChartKind = 'worth' | 'cap' | 'price';

type View = { name: 'home' } | SetupView | GameView | { name: 'error'; detail: string };

const MAX_NAME = 16;
const CPU_NAMES = ['Vega', 'Rigel', 'Sirius', 'Polaris'];
/** Pause before each computer move so people can follow along. */
const CPU_DELAY = 1000;
let view: View = { name: 'home' };
let toast: string | null = null;
let toastTimer = 0;
let cpuTimer = 0;
let root: HTMLElement;

export function start(el: HTMLElement): void {
  root = el;
  window.addEventListener('hashchange', route);
  root.addEventListener('click', (e) => void onClick(e));
  root.addEventListener('change', onChange);
  route();
}

function route(): void {
  clearTimeout(cpuTimer);
  clearTimeout(replayTimer);
  const hash = location.hash.slice(1);
  if (!hash) {
    view = { name: 'home' };
  } else {
    try {
      const state = decodeState(hash);
      const stored = getSaved(state.seed);
      const changed = stored ? describeChange(stored, state) : null;
      const newer = !changed && stored && stored.moveNumber > state.moveNumber ? stored : null;
      if (!newer && !changed) saveGame(state);
      const v = gameView(state, 'play', newer);
      v.changed = changed && stored ? { saved: stored, what: changed } : null;
      view = v;
      if (!newer && !changed) runCpu(v, null);
    } catch (e) {
      view = { name: 'error', detail: (e as Error).message };
    }
  }
  render(true);
}

/** What a link changed in a game this device has already seen, or null if it just continues it. */
function describeChange(saved: SavedGame, s: GameState): string | null {
  let d;
  try {
    d = findDivergence(decodeSpec(saved.hash), specFromState(s));
  } catch {
    return null;
  }
  if (!d) return null;
  if (d.kind === 'settings') return 'The game settings have changed';
  if (d.kind === 'players') return 'The players have changed';
  return `Move ${d.index + 1} (${s.players[s.history[d.index].player].name}’s turn) has changed`;
}

function gameView(state: GameState, mode: GameView['mode'], newer: SavedGame | null = null): GameView {
  return {
    name: 'game',
    state,
    selected: null,
    buys: new Array(state.config.companyCount).fill(0),
    mode,
    recapOpen: true,
    newer,
    changed: null,
    chart: 'worth',
    at: state.history.length,
    playing: false,
  };
}

const REPLAY_DELAY = 1000;
let replayTimer = 0;

/** Board and market as they stood after `v.at` moves (final screen only). */
function shownState(v: GameView): GameState {
  const s = v.state;
  if (s.phase !== 'over' || v.at >= s.history.length) return s;
  const r = replay(
    s.config,
    s.seed,
    s.players.map((p) => p.name),
    s.history.slice(0, v.at),
    s.players.map((p) => p.cpu),
  );
  // Not a live turn: no candidate squares or "current player" highlight.
  return { ...r, phase: 'over', candidates: [] };
}

function stepReplay(v: GameView): void {
  clearTimeout(replayTimer);
  if (!v.playing) return;
  replayTimer = window.setTimeout(() => {
    if (view !== v || !v.playing) return;
    v.at = Math.min(v.state.history.length, v.at + 1);
    if (v.at >= v.state.history.length) v.playing = false;
    stepReplay(v);
    render();
  }, REPLAY_DELAY);
}

/**
 * Plays any computer turns that are due, one per CPU_DELAY, saving and updating the link
 * after each. `by` is the seat that just ended a turn on this device (null when a game
 * was just opened or started). The caller renders.
 */
function runCpu(v: GameView, by: number | null): void {
  clearTimeout(cpuTimer);
  const s = v.state;
  if (s.phase === 'place' && s.players[s.currentPlayer].cpu) {
    v.mode = 'cpu';
    cpuTimer = window.setTimeout(() => {
      if (view !== v || v.state !== s) return;
      v.state = playCpuTurn(s);
      saveGame(v.state);
      history.replaceState(null, '', '#' + encodeState(v.state));
      runCpu(v, by);
      render();
    }, CPU_DELAY);
    return;
  }
  // Pass the device on only when a different person plays next.
  const humans = s.players.filter((p) => !p.cpu).length;
  v.mode = s.phase !== 'over' && by !== null && humans > 1 && s.currentPlayer !== by ? 'handoff' : 'play';
}

function goHome(): void {
  clearTimeout(cpuTimer);
  clearTimeout(replayTimer);
  history.pushState(null, '', location.pathname + location.search);
  view = { name: 'home' };
  render(true);
}

function showToast(message: string): void {
  toast = message;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast = null;
    render();
  }, 2200);
  render();
}

// ---------------------------------------------------------------- rendering

function render(scrollTop = false): void {
  const y = window.scrollY;
  let html: string;
  switch (view.name) {
    case 'home':
      html = renderHome();
      break;
    case 'setup':
      html = renderSetup(view);
      break;
    case 'game':
      html = renderGame(view);
      break;
    case 'error':
      html = renderError(view.detail);
      break;
  }
  root.innerHTML = html + (toast ? `<div class="toast" role="status">${esc(toast)}</div>` : '');
  window.scrollTo(0, scrollTop ? 0 : y);
}

const topBar = (right = ''): string => `
  <header class="bar">
    <button class="link" data-action="home">◂ Home</button>
    <span class="bar-title">STAR LANES</span>
    <span class="bar-right">${right}</span>
  </header>`;

function renderHome(): string {
  const saved = listSaved();
  const list = saved.length
    ? `<section class="panel"><h3>Your games</h3><ul class="saved">${saved
        .map(
          (g) => `<li>
            <a href="#${esc(g.hash)}">
              <b>${g.names.map(esc).join(', ')}</b>
              <span class="muted">${PRESETS[g.preset]?.label ?? ''} · ${
                g.over ? 'finished' : `move ${g.moveNumber + 1} of ${g.totalMoves} · ${esc(g.nextName)}’s turn`
              }</span>
            </a>
            <button class="link danger" data-action="delete-saved" data-seed="${esc(g.seed)}" aria-label="Forget this game">✕</button>
          </li>`,
        )
        .join('')}</ul></section>`
    : '';
  return `
  <main class="screen home">
    <h1 class="logo">STAR&nbsp;LANES</h1>
    <p class="tagline">An interstellar trading game · after the 1977 classic</p>
    <button class="btn primary big" data-action="new">New game</button>
    ${list}
    <details class="panel rules">
      <summary>How to play</summary>
      <p>Everyone starts with $6,000. The richest player (cash + shares) after the last move wins.
      Each turn: <b>place a tile</b> on one of up to 5 offered squares, <b>collect 5% dividends</b> on your shares, then <b>buy shares</b>.</p>
      <ul>
        <li>Next to a star <span class="glyph star">*</span> or outpost <span class="glyph">+</span>: you <b>found a company</b> and get 5 free shares.
          It starts at $100 a share, plus $500 per adjacent star and $100 per outpost absorbed (stars beside that outpost count too).</li>
        <li>Alone in empty space: it becomes an <b>outpost</b>.</li>
        adding $100 a share, plus $500 per adjacent star and $100 per outpost absorbed (stars beside that outpost count too).</li>
        <li>Between companies: a <b>merger</b>. The biggest survives and adds the absorbed company’s price to its own.
          Holders of the absorbed company share a cash bonus of 10× its price, and their shares convert <b>2-for-1</b>.</li>
        <li>At $3,000 a share, a company <b>splits</b>: the price halves and everyone’s shares double.</li>
        <li>Selling is off in the 1977 original; you can turn it on (at the current price) when you set up a game.</li>
      </ul>
      <h4>Basic strategy</h4>
      <ul>
        <li><b>Keep your money working.</b> Cash earns nothing; shares pay 5% every turn and rise as companies grow.</li>
        <li><b>Grow what you own</b>, especially toward stars (+$500). Don’t grow a rival’s company for them.</li>
        <li><b>Play the merger.</b> Buy cheap shares in a small company next to a big one, then join them: your shares convert into the expensive company and you collect the bonus.</li>
        <li><b>Watch the 5 choices.</b> Sometimes the best square is the one that helps everyone else least.</li>
      </ul>
      <h4>Optional: black hole</h4>
      <ul>
        <li>One black hole <span class="glyph hole">@</span> sits on the map. Its square can’t be played.</li>
        <li>While a company borders it, that company’s shares trade at <b>half price</b> (dividends and net worth too). The penalty lifts when the hole moves away.</li>
        <li>At the end of each round there’s a <b>20% chance</b> (30% in a Huge galaxy) it drifts one square up, down, left or right, swallowing whatever is there.</li>
        <li>A swallowed company square costs that company a square and $100 a share. A company left with fewer than 2 squares <b>goes bankrupt</b>: its shares become worthless and it leaves the map.</li>
        <li>Tip: grow your rivals’ companies toward it, and keep yours away.</li>
      </ul>
      <h4>Optional: high volatility</h4>
      <ul>
        <li>Needs the black hole. Its chance of drifting each round goes up by 20 points (40%, or 50% in a Huge galaxy).</li>
        <li>Each round there’s also a <b>10% chance</b> the black hole <b>collapses into a star</b> <span class="glyph star">*</span> where it stands instead of drifting.</li>
        <li>While there’s no black hole, each later round has a <b>25% chance</b> a random star collapses into a new one. Companies bordering it trade at half price again.</li>
      </ul>
      <h4>Optional: short selling</h4>
      <ul>
        <li>Needs both selling and the black hole. Sell shares you don’t own: you get the cash now and your holding goes <b>negative</b>. Buy them back (cover) later, hopefully cheaper.</li>
        <li>Your shorts together can’t be worth more than your net worth when you open or add to one.</li>
        <li>While short, you <b>pay</b> the 5% dividend instead of collecting it, and a split doubles your short.</li>
        <li>If the company is merged away, your short is closed at the converted value: half the shares (rounded up) at the survivor’s price. No bonus.</li>
        <li>If it goes bankrupt, your short is closed for free.</li>
        <li>Cash can go negative. While it is, you can sell or short but not buy.</li>
      </ul>
      <h4>Computer players</h4>
      <p>Any seat can be a computer 🤖 — play solo against one to three, or add one to a texted game.
      <b>Easy</b> plays loosely; <b>Normal</b> plays to win while spreading its risk; <b>Aggressive</b> plays to win and bets big.
      <h4>Playing by text</h4>
      <p>The whole game lives in the link. When you finish your turn, text the link to the next player.
      They play and text it on. Use the newest link each time — older links still work, but they rewind the game.</p>
    </details>
  </main>`;
}

function renderSetup(v: SetupView): string {
  const preset = PRESETS[v.preset];
  const presets = Object.values(PRESETS)
    .map(
      (p) => `<label class="option ${p.id === v.preset ? 'on' : ''}">
        <input type="radio" name="preset" value="${p.id}" ${p.id === v.preset ? 'checked' : ''}>
        <span><b>${p.label}</b><br><span class="muted">${p.description}</span></span>
      </label>`,
    )
    .join('');
  const perPlayer = (l: number): string => {
    const each = l / v.names.length;
    return Number.isInteger(each) ? ` (${each} each)` : '';
  };
  const lengths = `<label class="field">Game length
      <select name="length">${preset.lengths
        .map(
          (l) =>
            `<option value="${l}" ${l === v.length ? 'selected' : ''}>${l} moves${perPlayer(l)}${
              l === preset.defaultLength ? ' — standard' : ''
            }</option>`,
        )
        .join('')}</select>
    </label>`;
  const players = v.names
    .map(
      (n, i) => `<div class="player-row">
        <input type="text" data-name="${i}" maxlength="${MAX_NAME}" placeholder="${
          v.cpu[i] ? cpuName(v, i) : `Player ${i + 1}`
        }" value="${esc(n)}" autocomplete="off">
        <select data-cpu="${i}" aria-label="Player ${i + 1} is">
          <option value="" ${v.cpu[i] ? '' : 'selected'}>Human</option>
          <option value="easy" ${v.cpu[i] === 'easy' ? 'selected' : ''}>🤖 Easy</option>
          <option value="normal" ${v.cpu[i] === 'normal' ? 'selected' : ''}>🤖 Normal</option>
          <option value="aggressive" ${v.cpu[i] === 'aggressive' ? 'selected' : ''}>🤖 Aggressive</option>
        </select>
        ${v.names.length > 2 ? `<button class="link danger" data-action="remove-player" data-i="${i}" aria-label="Remove player">✕</button>` : ''}
      </div>`,
    )
    .join('');
  return `
  ${topBar()}
  <main class="screen">
    <h2>New game</h2>
    <section class="panel"><h3>Galaxy</h3>${presets}${lengths}</section>
    <section class="panel"><h3>Players</h3>${players}
      ${v.names.length < 4 ? '<button class="btn" data-action="add-player">+ Add player</button>' : ''}
      <p class="muted">Computer players (🤖) take their turns automatically on whichever device has the game open.</p>
      <h3>Who goes first</h3>
      <label class="option ${v.randomStart ? '' : 'on'}">
        <input type="radio" name="starter" value="first" ${v.randomStart ? '' : 'checked'}>
        <span><b>Player 1</b> <span class="muted">(top of the list)</span></span>
      </label>
      <label class="option ${v.randomStart ? 'on' : ''}">
        <input type="radio" name="starter" value="random" ${v.randomStart ? 'checked' : ''}>
        <span><b>Random player</b></span>
      </label>
      <p class="muted">Play then continues down the list.</p>
    </section>
    <section class="panel"><h3>Stock rules</h3>
      <label class="option ${v.allowSelling ? '' : 'on'}">
        <input type="radio" name="selling" value="no" ${v.allowSelling ? '' : 'checked'}>
        <span><b>Buy only</b> <span class="muted">(the 1977 original)</span></span>
      </label>
      <label class="option ${v.allowSelling ? 'on' : ''}">
        <input type="radio" name="selling" value="yes" ${v.allowSelling ? 'checked' : ''}>
        <span><b>Allow selling</b> <span class="muted">(at the current share price, as in later versions)</span></span>
      </label>
    </section>
    <section class="panel"><h3>Hazards</h3>
      <label class="option ${v.blackHole ? '' : 'on'}">
        <input type="radio" name="hazard" value="none" ${v.blackHole ? '' : 'checked'}>
        <span><b>None</b> <span class="muted">(the 1977 original — prices only go up)</span></span>
      </label>
      <label class="option ${v.blackHole ? 'on' : ''}">
        <input type="radio" name="hazard" value="hole" ${v.blackHole ? 'checked' : ''}>
        <span><b>Black hole</b> <span class="muted">(drifts now and then, swallowing squares; bordering companies trade at half price and can go bankrupt)</span></span>
      </label>
      <label class="option ${volatileOn(v) ? 'on' : ''}">
        <input type="checkbox" name="volatility" ${volatileOn(v) ? 'checked' : ''} ${v.blackHole ? '' : 'disabled'}>
        <span><b>High volatility</b> <span class="muted">${
          v.blackHole
            ? '(the hole drifts more often, can collapse into a star and re-form from another star)'
            : '(needs Black hole)'
        }</span></span>
      </label>
    </section>
    <section class="panel"><h3>Short selling</h3>
      <label class="option ${shortingOn(v) ? 'on' : ''}">
        <input type="checkbox" name="shorting" ${shortingOn(v) ? 'checked' : ''} ${canShort(v) ? '' : 'disabled'}>
        <span><b>Allow shorting</b> <span class="muted">${
          canShort(v)
            ? '(sell shares you don’t own and buy them back later; profits when a company falls into the black hole)'
            : '(needs Allow selling and Black hole)'
        }</span></span>
      </label>
    </section>
    <button class="btn primary big" data-action="start">Launch</button>
  </main>`;
}

function canShort(v: SetupView): boolean {
  return v.allowSelling && v.blackHole;
}

function shortingOn(v: SetupView): boolean {
  return canShort(v) && v.allowShorting;
}

function volatileOn(v: SetupView): boolean {
  return v.blackHole && v.highVolatility;
}

/** Default name for a computer seat: the first star name no other seat is using. */
function cpuName(v: SetupView, i: number): string {
  const taken = new Set(
    v.names.map((n, j) => (j === i ? '' : n.trim() || (v.cpu[j] && j < i ? cpuName(v, j) : ''))).filter(Boolean),
  );
  return CPU_NAMES.find((n) => !taken.has(n)) ?? `Computer ${i + 1}`;
}

function renderError(detail: string): string {
  return `
  ${topBar()}
  <main class="screen">
    <section class="panel">
      <h2>That link didn’t work</h2>
      <p>The game link is damaged or incomplete — text messages sometimes cut long links.
      Ask for it to be sent again, or copy the whole link.</p>
      <p class="muted">Details: ${esc(detail)}</p>
      <button class="btn primary" data-action="home">Go home</button>
    </section>
  </main>`;
}

function renderGame(v: GameView): string {
  const s = v.state;
  const cur = s.players[s.currentPlayer];
  const shown = shownState(v);
  const moveText =
    s.phase === 'over' ? 'Final' : `Move ${s.moveNumber + 1}/${s.config.totalMoves}`;
  let status: string;
  if (s.phase === 'over') status = 'Game over';
  else if (v.mode === 'cpu') status = `<span class="thinking">🤖 ${esc(cur.name)} is thinking…</span>`;
  else if (v.mode === 'handoff') status = `Up next: ${esc(cur.name)}`;
  else status = `${esc(cur.name)}’s turn`;

  const above = v.changed
    ? ''
    : s.phase === 'over'
      ? renderOver(v)
      : v.mode === 'handoff'
        ? renderHandoff(v)
        : '';
  const below =
    v.changed || s.phase === 'over' || v.mode !== 'play' ? '' : s.phase === 'place' ? renderPlace(v) : renderBuy(v);
  const changed = v.changed
    ? `<div class="banner">
        <span><b>⚠ This game doesn’t match the copy saved on this device.</b>
        ${esc(v.changed.what)} since this device last saw this game. Someone may have edited the link,
        or played on from an older one.</span>
        <a class="btn" href="#${esc(v.changed.saved.hash)}">Open my saved copy</a>
        <button class="link" data-action="accept-changed">Continue with this link</button>
      </div>`
    : '';
  const newer = v.newer
    ? `<div class="banner">
        This device has a later version of this game (move ${v.newer.moveNumber + 1} vs ${s.moveNumber + 1}).
        <a class="btn" href="#${esc(v.newer.hash)}">Open latest</a>
        <button class="link" data-action="dismiss-newer">Keep this one</button>
      </div>`
    : '';
  return `
  ${topBar(moveText)}
  <main class="screen game">
    ${changed}
    ${newer}
    <h2 class="status">${status}</h2>
    ${s.phase === 'place' && (v.mode === 'play' || s.players.some((p) => p.cpu)) ? renderRecap(v) : ''}
    ${above}
    ${renderBoard(v, shown)}
    ${below}
    ${renderMarket(shown)}
  </main>`;
}

function renderRecap(v: GameView): string {
  const s = v.state;
  const n = s.players.length - 1;
  const recent = s.history.slice(-n);
  if (!recent.length) return '';
  const title = s.history.length > n ? `Since ${esc(s.players[s.currentPlayer].name)}’s last turn` : 'So far';
  return `<details class="panel recap" ${v.recapOpen ? 'open' : ''}>
    <summary data-action="toggle-recap">${title}</summary>
    <ul>${recent.map((r) => `<li>${describeTurn(s, r)}</li>`).join('')}</ul>
  </details>`;
}

function renderBoard(v: GameView, s: GameState = v.state): string {
  const { rows, cols } = s.config;
  const choosing = s.phase === 'place' && v.mode === 'play';
  const last = s.phase === 'buy' ? s.pendingCell : (s.history.at(-1)?.cell ?? null);
  let html = `<div class="board-wrap"><div class="board" style="--cols:${cols}"><div class="hd"></div>`;
  for (let c = 0; c < cols; c++) html += `<div class="hd">${COLUMN_LETTERS[c]}</div>`;
  for (let r = 0; r < rows; r++) {
    html += `<div class="hd">${r + 1}</div>`;
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const val = s.board[i];
      const k = choosing ? s.candidates.indexOf(i) : -1;
      const lastCls = i === last ? ' last' : '';
      const label = cellLabel(s.config, i);
      if (k >= 0) {
        html += `<button class="cell cand${v.selected === i ? ' sel' : ''}" data-action="select" data-cell="${i}" aria-label="Choice ${k + 1}, square ${label}">${k + 1}</button>`;
      } else if (tileCompany(val) >= 0) {
        const co = COMPANIES[tileCompany(val)];
        html += `<div class="cell tile${lastCls}" style="--c:${co.color}" title="${label}: ${esc(co.name)}">${co.letter}</div>`;
      } else if (val === STAR) {
        html += `<div class="cell star" title="${label}: star">*</div>`;
      } else if (val === BLACK_HOLE) {
        html += `<div class="cell hole" title="${label}: black hole">@</div>`;
      } else if (val === OUTPOST) {
        html += `<div class="cell outpost${lastCls}" title="${label}: outpost">+</div>`;
      } else {
        html += `<div class="cell empty">·</div>`;
      }
    }
  }
  return `${html}</div></div>
    <p class="board-legend muted">* star &nbsp; + outpost${
      s.hole !== null ? ' &nbsp; @ black hole' : s.config.blackHole ? ' &nbsp; (no black hole right now)' : ''
    }</p>`;
}

function renderPlace(v: GameView): string {
  const s = v.state;
  const name = esc(s.players[s.currentPlayer].name);
  if (!s.candidates.length) {
    return `<section class="panel">
      <p>No legal squares are left, so ${name} must pass.</p>
      <button class="btn primary" data-action="place">Pass</button>
    </section>`;
  }
  const choices = s.candidates
    .map(
      (c, k) => `<button class="choice${v.selected === c ? ' sel' : ''}" data-action="select" data-cell="${c}">
        <span class="num">${k + 1}</span><span class="sq">${cellLabel(s.config, c)}</span>
        <span class="what">${describeOutcome(s, c)}</span>
      </button>`,
    )
    .join('');
  const sel = v.selected;
  return `<section class="panel">
    <h3>${name}, choose a square</h3>
    <div class="choices">${choices}</div>
    <button class="btn primary big" data-action="place" ${sel === null ? 'disabled' : ''}>
      ${sel === null ? 'Pick a square' : `Place at ${cellLabel(s.config, sel)}`}
    </button>
  </section>`;
}

function renderBuy(v: GameView): string {
  const s = v.state;
  const p = s.players[s.currentPlayer];
  const events = describeEvents(s, s.pendingEvents);
  const active = s.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
  const cost = purchaseCost(s, v.buys);
  const selling = s.config.allowSelling;
  const shorting = s.config.allowShorting;
  const rows = active
    .map((i) => {
      const { min, max } = tradeLimits(s, i, v.buys);
      const q = v.buys[i];
      const held = p.shares[i];
      const note = tradeNote(held, q);
      const short = held < 0;
      return `<div class="buy-row">
        <span class="buy-co">${coLabel(i)}</span>
        <span class="buy-price">${priceTag(s, i)}<br><span class="${short ? 'short' : 'muted'}">${
          short ? `short ${-held}` : `own ${held}`
        }</span>${note ? `<br><span class="sell-note">${note}</span>` : ''}</span>
        <span class="stepper">
          <button class="btn small" data-action="buy-dec" data-co="${i}" ${q <= min ? 'disabled' : ''} aria-label="${
            selling ? 'One fewer (sell)' : 'Buy one fewer'
          }">−</button>
          <input type="number" inputmode="numeric" min="${min}" step="1" value="${q}" data-co="${i}" aria-label="${
            selling ? 'Shares to buy (negative to sell)' : 'Shares to buy'
          }">
          <button class="btn small" data-action="buy-inc" data-co="${i}" ${q >= max ? 'disabled' : ''} aria-label="Buy one more">+</button>
          <button class="btn small" data-action="buy-max" data-co="${i}">Max</button>
          ${
            short
              ? `<button class="btn small" data-action="cover" data-co="${i}" ${max > 0 ? '' : 'disabled'}>Cover</button>`
              : selling
                ? `<button class="btn small" data-action="sell-all" data-co="${i}" ${held > 0 ? '' : 'disabled'}>Sell all</button>`
                : ''
          }
        </span>
      </div>`;
    })
    .join('');
  const cashLine =
    cost > 0
      ? ` − ${money(cost)} = <b>${money(p.cash - cost)}</b>`
      : cost < 0
        ? ` + ${money(-cost)} = <b>${money(p.cash - cost)}</b>`
        : '';
  return `<section class="panel">
    ${events.length ? `<ul class="events">${events.map((e) => `<li>${e}</li>`).join('')}</ul>` : ''}
    <h3>${selling ? 'Buy or sell shares' : 'Buy shares'}</h3>
    ${
      selling && rows
        ? `<p class="muted">Go below zero to sell at the current price${
            shorting ? ', or past what you own to short' : ''
          }. Sales are settled before purchases.</p>`
        : ''
    }
    ${rows || '<p class="muted">No companies to invest in yet.</p>'}
    <p class="cash-line">Cash ${money(p.cash)}${cashLine}</p>
    <button class="btn primary big" data-action="end-turn">End turn</button>
  </section>`;
}

/** Describes a planned trade of `q` shares by someone holding `held`. */
function tradeNote(held: number, q: number): string {
  if (q < 0) {
    const sold = Math.min(-q, Math.max(0, held));
    const shorted = -q - sold;
    return [sold ? `selling ${sold}` : '', shorted ? `shorting ${shorted}` : ''].filter(Boolean).join(', ');
  }
  if (q > 0 && held < 0) {
    const covered = Math.min(q, -held);
    return `covering ${covered}${q > covered ? `, buying ${q - covered}` : ''}`;
  }
  return '';
}

function shareInfo(s: GameState): { subject: string; text: string; url: string } {
  const url = gameUrl(encodeState(s));
  if (s.phase === 'over') {
    const top = standings(s)[0];
    return {
      subject: 'Star Lanes — final results',
      text: `Star Lanes is over: ${top.name} wins with ${money(top.worth)}!`,
      url,
    };
  }
  const next = s.players[s.currentPlayer].name;
  return {
    subject: `Star Lanes — your move, ${next}`,
    text: `Star Lanes: your move, ${next}! (move ${s.moveNumber + 1} of ${s.config.totalMoves})`,
    url,
  };
}

function shareButtons(s: GameState): string {
  const { subject, text, url } = shareInfo(s);
  return `<div class="share-row">
    ${canShareNative() ? '<button class="btn primary" data-action="share-native">Share…</button>' : ''}
    <a class="btn ${canShareNative() ? '' : 'primary'}" href="${esc(smsHref(`${text} ${url}`))}">Text</a>
    <a class="btn" href="${esc(mailHref(subject, `${text}\n\n${url}`))}">Email</a>
    <button class="btn" data-action="copy">Copy link</button>
  </div>`;
}

function renderHandoff(v: GameView): string {
  const s = v.state;
  const next = esc(s.players[s.currentPlayer].name);
  const humanMoved = s.history.some((h) => !s.players[h.player].cpu);
  return `<section class="panel handoff">
    <h3>${humanMoved ? 'Turn complete' : 'Game ready'} — send the game to ${next}</h3>
    ${shareButtons(v.state)}
    <p class="or">or, if ${next} is right here:</p>
    <button class="btn big" data-action="play-here">${next} plays on this device</button>
  </section>`;
}

function renderOver(v: GameView): string {
  const s = v.state;
  const rows = standings(s)
    .map(
      (r, k) => `<li class="${k === 0 ? 'winner' : ''}"><span class="rank">${k === 0 ? '★' : k + 1}</span>
        <b>${esc(r.name)}</b><span class="worth">${money(r.worth)}</span></li>`,
    )
    .join('');
  const chart = historyChart(v);
  return `<section class="panel over">
    <ol class="standings">${rows}</ol>
  </section>
  <section class="panel over">
    <h3>Share the results</h3>
    ${shareButtons(s)}
    <button class="btn big" data-action="rematch">Rematch</button>
  </section>
  ${chart ? `<section class="panel over">${chart}</section>` : ''}
  ${renderBrowser(v)}`;
}

function renderBrowser(v: GameView): string {
  const s = v.state;
  const total = s.history.length;
  if (!total) return '';
  const at = v.at;
  const rec = at > 0 ? s.history[at - 1] : null;
  const note = rec
    ? `Move ${at}: ${describeTurn(s, rec)}`
    : 'Start of the game';
  const btn = (action: string, label: string, text: string, off: boolean): string =>
    `<button class="btn small" data-action="${action}" aria-label="${label}" title="${label}" ${off ? 'disabled' : ''}>${text}</button>`;
  return `<section class="panel over browser">
    <h3>Replay the game</h3>
    <div class="browser-controls">
      ${btn('rp-first', 'Back to start', '⏮', at === 0)}
      ${btn('rp-back10', 'Back 10 moves', '−10', at === 0)}
      ${btn('rp-back', 'Back one move', '◀', at === 0)}
      ${btn('rp-play', v.playing ? 'Pause' : 'Auto-play', v.playing ? '⏸' : '▶', false)}
      ${btn('rp-fwd', 'Forward one move', '▶|', at === total)}
      ${btn('rp-fwd10', 'Forward 10 moves', '+10', at === total)}
      ${btn('rp-last', 'Jump to final', '⏭', at === total)}
    </div>
    <p class="browser-pos">Move ${at} of ${total}</p>
    <p class="browser-note muted">${note}</p>
  </section>`;
}

const LINE_COLORS = ['#39ff88', '#5ab0ff', '#ffb347', '#ff6b9d', '#c792ea', '#f5e663'];

const shortMoney = (n: number): string =>
  n >= 1e6
    ? `$${+(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`
    : n >= 1e3
      ? `$${+(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`
      : `$${n}`;

interface ChartSeries {
  label: string;
  color: string;
  /** One value per move; null leaves a gap. */
  points: (number | null)[];
  /** Moves to flag with a marker (share splits). */
  marks?: number[];
}

const CHART_TABS: { kind: ChartKind; label: string; caption: string }[] = [
  { kind: 'worth', label: 'Net worth', caption: 'Each player’s cash plus shares, by move' },
  { kind: 'cap', label: 'Market cap', caption: 'Share price × shares owned, by move' },
  { kind: 'price', label: 'Share price', caption: 'Share price by move · ○ marks a split' },
];

/** Final-screen chart with a toggle between net worth, market cap and share price. */
function historyChart(v: GameView): string {
  const s = v.state;
  if (!s.history.length) return '';
  const h = gameHistory(s);
  const companies = (values: (number | null)[][], marks?: number[][]): ChartSeries[] =>
    values
      .map((points, c) => ({ label: COMPANIES[c].name, color: COMPANIES[c].color, points, marks: marks?.[c] }))
      .filter((sr) => sr.points.some((p) => p !== null));
  const series =
    v.chart === 'worth'
      ? s.players.map((p, i) => ({ label: p.name, color: LINE_COLORS[i % LINE_COLORS.length], points: h.worth[i] }))
      : v.chart === 'cap'
        ? companies(h.cap)
        : companies(h.price, h.splits);
  const tab = CHART_TABS.find((t) => t.kind === v.chart)!;
  const tabs = CHART_TABS.map(
    (t) =>
      `<button class="tab${t.kind === v.chart ? ' sel' : ''}" data-action="chart" data-kind="${t.kind}" aria-pressed="${t.kind === v.chart}">${t.label}</button>`,
  ).join('');
  const legend = series.map((sr) => `<span><i style="background:${sr.color}"></i>${esc(sr.label)}</span>`).join('');
  return `<figure class="history-chart">
    <div class="chart-tabs">${tabs}</div>
    <figcaption>${tab.caption}</figcaption>
    ${series.length ? lineChart(series, s.history.length, `${tab.label} after every move`, v.at) : '<p class="muted">No companies were formed.</p>'}
    <div class="legend">${legend}</div>
  </figure>`;
}

function lineChart(series: ChartSeries[], moves: number, label: string, cursor?: number): string {
  const [W, H, left, right, top, bottom] = [360, 190, 40, 8, 8, 18];
  const raw = Math.max(1, ...series.flatMap((sr) => sr.points.filter((p): p is number => p !== null))) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((n) => n >= raw)!;
  const ticks = Math.ceil((raw * 4) / step);
  const yMax = step * ticks;
  const x = (m: number) => (left + ((W - left - right) * m) / moves).toFixed(1);
  const y = (n: number) => (H - bottom - ((H - top - bottom) * n) / yMax).toFixed(1);
  const grid = Array.from({ length: ticks + 1 }, (_, k) => {
    const yy = y(k * step);
    return `<line x1="${left}" x2="${W - right}" y1="${yy}" y2="${yy}" class="grid"/>
      <text x="${left - 4}" y="${yy}" class="ylab">${shortMoney(k * step)}</text>`;
  }).join('');
  const every = moves <= 24 ? 6 : 12;
  const xlabs = Array.from({ length: Math.floor(moves / every) + 1 }, (_, k) => k * every)
    .map((m) => `<text x="${x(m)}" y="${H - 4}" class="xlab">${m}</text>`)
    .join('');
  const lines = series
    .map((sr) => {
      // Split into unbroken runs so a company that vanishes (or a reused letter) doesn't draw a joining line.
      const runs: number[][] = [[]];
      sr.points.forEach((p, m) => {
        if (p === null) runs.push([]);
        else runs[runs.length - 1].push(m);
      });
      const paths = runs
        .filter((r) => r.length)
        .map((r) =>
          r.length === 1
            ? `<circle cx="${x(r[0])}" cy="${y(sr.points[r[0]]!)}" r="1.5" fill="${sr.color}"/>`
            : `<polyline points="${r.map((m) => `${x(m)},${y(sr.points[m]!)}`).join(' ')}" stroke="${sr.color}"/>`,
        )
        .join('');
      const marks = (sr.marks ?? [])
        .filter((m) => sr.points[m] !== null)
        .map((m) => `<circle cx="${x(m)}" cy="${y(sr.points[m]!)}" r="3" class="mark" stroke="${sr.color}"/>`)
        .join('');
      return paths + marks;
    })
    .join('');
  const marker =
    cursor === undefined
      ? ''
      : `<line x1="${x(cursor)}" x2="${x(cursor)}" y1="${top}" y2="${H - bottom}" class="cursor"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}">${grid}${xlabs}${lines}${marker}</svg>`;
}

/** Current trading price, flagged when the black hole has halved it. */
function priceTag(s: GameState, company: number): string {
  const price = money(sharePrice(s, company));
  return nearHole(s, company)
    ? `<span class="hazard" title="Half price while bordering the black hole (normally ${money(
        s.companies[company].price,
      )})">⚠ ${price}</span>`
    : price;
}

function renderMarket(s: GameState): string {
  const active = s.companies.map((c, i) => (c.size > 0 ? i : -1)).filter((i) => i >= 0);
  // Equal widths keep the player columns evenly spaced instead of the last one taking the slack.
  const width = `${(100 / s.players.length).toFixed(2)}%`;
  const head = s.players
    .map(
      (p, i) =>
        `<th style="width:${width}" class="${i === s.currentPlayer && s.phase !== 'over' ? 'me' : ''}">${p.cpu ? '<span title="Computer player">🤖</span> ' : ''}${esc(p.name)}</th>`,
    )
    .join('');
  const rows = active
    .map(
      (i) => `<tr><th>${coLabel(i)}</th><td>${priceTag(s, i)}</td>${s.players
        .map((p) => (p.shares[i] < 0 ? `<td class="short">${p.shares[i]}</td>` : `<td>${p.shares[i] || '·'}</td>`))
        .join('')}</tr>`,
    )
    .join('');
  return `<section class="panel market">
    <h3>Market</h3>
    ${active.length ? '' : '<p class="muted">No companies yet. Place next to a star (*) or outpost (+) to found one.</p>'}
    <div class="table-wrap"><table>
      <thead><tr><th><abbr title="Company">Co.</abbr></th><th>Price</th>${head}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><th colspan="2">Cash</th>${s.players.map((p) => `<td>${money(p.cash)}</td>`).join('')}</tr>
        <tr><th colspan="2">Net worth</th>${s.players.map((_, i) => `<td><b>${money(netWorth(s, i))}</b></td>`).join('')}</tr>
      </tfoot>
    </table></div>
  </section>`;
}

// ---------------------------------------------------------------- events

function syncSetupNames(v: SetupView): void {
  root.querySelectorAll<HTMLInputElement>('input[data-name]').forEach((el) => {
    v.names[Number(el.dataset.name)] = el.value;
  });
}

async function onClick(e: MouseEvent): Promise<void> {
  const target = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!target || (target as HTMLButtonElement).disabled) return;
  const action = target.dataset.action;
  const v = view;

  switch (action) {
    case 'home':
      goHome();
      return;
    case 'new':
      view = {
        name: 'setup',
        preset: 'classic',
        length: PRESETS.classic.defaultLength,
        names: ['', ''],
        cpu: [null, null],
        randomStart: false,
        allowSelling: false,
        blackHole: false,
        allowShorting: false,
        highVolatility: false,
      };
      render(true);
      return;
    case 'delete-saved':
      if (confirm('Forget this game on this device? Anyone with the link can still open it.')) {
        removeSaved(target.dataset.seed!);
        render();
      }
      return;
  }

  if (v.name === 'setup') {
    syncSetupNames(v);
    if (action === 'add-player' && v.names.length < 4) {
      v.names.push('');
      v.cpu.push(null);
    }
    if (action === 'remove-player' && v.names.length > 2) {
      v.names.splice(Number(target.dataset.i), 1);
      v.cpu.splice(Number(target.dataset.i), 1);
    }
    if (action === 'start') {
      if (v.cpu.every((c) => c)) {
        showToast('At least one player must be human');
        return;
      }
      const names = v.names.map(
        (n, i) => n.trim().slice(0, MAX_NAME) || (v.cpu[i] ? cpuName(v, i) : `Player ${i + 1}`),
      );
      const config = makeConfig(v.preset, v.length, {
        randomStart: v.randomStart,
        allowSelling: v.allowSelling,
        blackHole: v.blackHole,
        allowShorting: shortingOn(v),
        highVolatility: volatileOn(v),
      });
      const state = newGame(config, randomSeed(8), names, v.cpu);
      saveGame(state);
      history.pushState(null, '', '#' + encodeState(state));
      const g = gameView(state, 'play');
      view = g;
      // Whoever set the game up is taken to be the first human listed; if someone else
      // moves first, offer to send them the link instead of starting their turn here.
      runCpu(g, v.cpu.findIndex((c) => !c));
      render(true);
      return;
    }
    render();
    return;
  }

  if (v.name !== 'game') return;
  const s = v.state;
  switch (action) {
    case 'toggle-recap':
      e.preventDefault();
      v.recapOpen = !v.recapOpen;
      break;
    case 'chart':
      v.chart = target.dataset.kind as ChartKind;
      break;
    case 'rp-first':
    case 'rp-back10':
    case 'rp-back':
    case 'rp-fwd':
    case 'rp-fwd10':
    case 'rp-last': {
      const n = s.history.length;
      const d = { 'rp-first': -n, 'rp-back10': -10, 'rp-back': -1, 'rp-fwd': 1, 'rp-fwd10': 10, 'rp-last': n }[action];
      v.at = Math.max(0, Math.min(n, v.at + d));
      v.playing = false;
      stepReplay(v);
      break;
    }
    case 'rp-play':
      v.playing = !v.playing;
      if (v.playing && v.at >= s.history.length) v.at = 0;
      stepReplay(v);
      break;
    case 'dismiss-newer':
      v.newer = null;
      runCpu(v, null);
      break;
    case 'accept-changed':
      v.changed = null;
      saveGame(s);
      runCpu(v, null);
      break;
    case 'select':
      v.selected = Number(target.dataset.cell);
      break;
    case 'place':
      v.state = placeTile(s, v.selected);
      v.selected = null;
      v.buys.fill(0);
      break;
    case 'buy-inc':
    case 'buy-dec':
    case 'buy-max':
    case 'sell-all':
    case 'cover': {
      const i = Number(target.dataset.co);
      const { min, max } = tradeLimits(s, i, v.buys);
      const held = s.players[s.currentPlayer].shares[i];
      if (action === 'buy-inc') v.buys[i] = Math.min(max, v.buys[i] + 1);
      if (action === 'buy-dec') v.buys[i] = Math.max(min, v.buys[i] - 1);
      if (action === 'buy-max') v.buys[i] = max;
      if (action === 'sell-all') v.buys[i] = Math.max(min, -held);
      if (action === 'cover') v.buys[i] = Math.min(max, -held);
      break;
    }
    case 'end-turn': {
      const next = finishTurn(s, v.buys);
      saveGame(next);
      history.replaceState(null, '', '#' + encodeState(next));
      const g = gameView(next, 'handoff');
      view = g;
      runCpu(g, s.currentPlayer);
      render(true);
      return;
    }
    case 'play-here':
      view = gameView(s, 'play');
      render(true);
      return;
    case 'share-native': {
      const { subject, text, url } = shareInfo(s);
      await shareNative(subject, text, url);
      return;
    }
    case 'copy': {
      const ok = await copyText(shareInfo(s).url);
      showToast(ok ? 'Link copied' : 'Couldn’t copy — copy it from the address bar');
      return;
    }
    case 'rematch': {
      const preset = PRESETS[s.config.preset];
      view = {
        name: 'setup',
        preset: s.config.preset,
        length: preset.lengths.includes(s.config.totalMoves) ? s.config.totalMoves : preset.defaultLength,
        names: s.players.map((p) => p.name),
        cpu: s.players.map((p) => p.cpu ?? null),
        randomStart: s.config.randomStart,
        allowSelling: s.config.allowSelling,
        blackHole: s.config.blackHole,
        allowShorting: s.config.allowShorting,
        highVolatility: s.config.highVolatility,
      };
      render(true);
      return;
    }
    default:
      return;
  }
  render();
}

function onChange(e: Event): void {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  const v = view;
  if (v.name === 'setup') {
    syncSetupNames(v);
    if (el.name === 'preset') {
      v.preset = el.value as PresetId;
      v.length = PRESETS[v.preset].defaultLength;
    } else if (el.name === 'length') {
      v.length = Number(el.value);
    } else if (el.name === 'starter') {
      v.randomStart = el.value === 'random';
    } else if (el.name === 'selling') {
      v.allowSelling = el.value === 'yes';
    } else if (el.name === 'hazard') {
      v.blackHole = el.value === 'hole';
    } else if (el.name === 'shorting') {
      v.allowShorting = (el as HTMLInputElement).checked;
    } else if (el.name === 'volatility') {
      v.highVolatility = (el as HTMLInputElement).checked;
    } else if (el.dataset.cpu !== undefined) {
      v.cpu[Number(el.dataset.cpu)] = (el.value || null) as CpuLevel | null;
    } else {
      return;
    }
    render();
  } else if (v.name === 'game' && el.dataset.co !== undefined) {
    const i = Number(el.dataset.co);
    const wanted = Math.trunc(Number(el.value)) || 0;
    const { min, max } = tradeLimits(v.state, i, v.buys);
    v.buys[i] = Math.max(min, Math.min(wanted, max));
    render();
  }
}
