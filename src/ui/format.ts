import { cellLabel, COMPANIES } from '../engine/config';
import {
  nearHole,
  outcomeFor,
  placeTile,
  sharePrice,
  type GameEvent,
  type GameState,
  type TurnRecord,
} from '../engine/game';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

export const money = (n: number): string => (n < 0 ? '-$' : '$') + Math.abs(n).toLocaleString('en-US');

export const badge = (company: number): string =>
  `<span class="co" style="--c:${COMPANIES[company].color}">${COMPANIES[company].letter}</span>`;

export const coLabel = (company: number): string =>
  `${badge(company)}<span class="co-name"> ${esc(COMPANIES[company].name)}</span>`;

/** Short HTML phrase for one event, or null if not worth showing. */
export function describeEvent(state: GameState, e: GameEvent): string | null {
  const sq = (cell: number) => `<span class="sq">${cellLabel(state.config, cell)}</span>`;
  const name = (p: number) => `<b>${esc(state.players[p].name)}</b>`;
  switch (e.type) {
    case 'outpost':
      return `outpost at ${sq(e.cell)}`;
    case 'skip':
      return 'no legal square — passed';
    case 'form':
      return `founded ${coLabel(e.company)} at ${sq(e.cell)}`;
    case 'extend':
      return `${coLabel(e.company)} grew at ${sq(e.cell)}`;
    case 'merge': {
      const bonuses = e.bonuses
        .map((b, i) => (b > 0 ? `${name(i)} ${money(b)}` : ''))
        .filter(Boolean)
        .join(', ');
      const covered = (e.covered ?? [])
        .map((c, i) => (c > 0 ? `${name(i)} closed a short for ${money(c)}` : ''))
        .filter(Boolean)
        .join(', ');
      return `<strong>merger!</strong> ${coLabel(e.survivor)} took over ${coLabel(e.loser)} at ${sq(e.cell)}${
        bonuses ? ` — bonuses: ${bonuses}` : ''
      }${covered ? ` — ${covered}` : ''}`;
    }
    case 'split':
      return `${badge(e.company)} split 2-for-1 (now ${money(e.price)})`;
    case 'dividend':
      if (e.amount < 0) return `paid ${money(-e.amount)} in dividends on short positions`;
      return e.amount > 0 ? `earned ${money(e.amount)} in dividends` : null;
    case 'buy':
      return `bought ${e.qty} ${badge(e.company)} for ${money(e.cost)}`;
    case 'sell':
      return `sold ${e.qty} ${badge(e.company)} for ${money(e.proceeds)}`;
    case 'hole': {
      const what =
        e.swallowed === 'company'
          ? `, swallowing a square of ${coLabel(e.company)}`
          : e.swallowed === 'nothing'
            ? ''
            : `, swallowing ${e.swallowed === 'star' ? 'a star' : 'an outpost'}`;
      return `<strong>the black hole drifted</strong> from ${sq(e.from)} to ${sq(e.to)}${what}`;
    }
    case 'collapse':
      return `<strong>the black hole collapsed</strong> into a star at ${sq(e.cell)}`;
    case 'reform':
      return `<strong>a star at ${sq(e.cell)} collapsed</strong> into a new black hole`;
    case 'bankrupt': {
      const losers = e.lost
        .map((n, i) =>
          n > 0
            ? `${name(i)} lost ${n} share${n === 1 ? '' : 's'}`
            : n < 0
              ? `${name(i)}'s short of ${-n} share${n === -1 ? '' : 's'} closed for free`
              : '',
        )
        .filter(Boolean)
        .join(', ');
      return `<strong>${coLabel(e.company)} went bankrupt!</strong>${losers ? ` — ${losers}` : ''}`;
    }
  }
}

export function describeEvents(state: GameState, events: readonly GameEvent[]): string[] {
  return events.map((e) => describeEvent(state, e)).filter((x): x is string => x !== null);
}

export function describeTurn(state: GameState, record: TurnRecord): string {
  const parts = describeEvents(state, record.events);
  return `<b>${esc(state.players[record.player].name)}</b>: ${parts.join('; ')}`;
}

const hazard = (state: GameState, company: number): string =>
  nearHole(state, company) ? ' · <span class="hazard">near the black hole</span>' : '';

/** Preview of what choosing `cell` would do this turn. */
export function describeOutcome(state: GameState, cell: number): string {
  const o = outcomeFor(state, cell);
  if (!o) return 'not allowed';
  const after = placeTile(state, cell);
  const split = after.pendingEvents.some((e) => e.type === 'split') ? ' · <strong>splits!</strong>' : '';
  switch (o.kind) {
    case 'outpost':
      return 'new outpost';
    case 'form':
      return `founds ${coLabel(o.company)} at ${money(sharePrice(after, o.company))} · you get ${
        state.config.founderShares
      } shares${split}${hazard(after, o.company)}`;
    case 'extend':
      return `grows ${coLabel(o.company)} ${money(sharePrice(state, o.company))} → ${money(
        sharePrice(after, o.company),
      )}${split}${hazard(after, o.company)}`;
    case 'merge': {
      const [survivor, ...losers] = o.companies;
      return `<strong>merger:</strong> ${coLabel(survivor)} takes over ${losers.map(badge).join(' ')}${split}`;
    }
  }
}
