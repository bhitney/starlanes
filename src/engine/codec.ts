import { makeConfig, PRESETS, type GameConfig, type PresetId } from './config';
import { replay, type CpuLevel, type GameState, type TurnInput } from './game';

/**
 * Game links keep the whole game in the URL fragment:
 *
 *   #2.c48.k3x9q2ab.Ann~Bob.4f-0ca3-1zb2c10m4
 *    |  |     |        |       └ turns: 2-char base36 square ("zz" = no square), then trades:
 *    |  |     |        |         buys like "a3" (company A × 3), sells like "m4" (k–t = sell A–J; company C × 4)
 *    |  |     |        └ player names, "~" separated, percent-encoded; a leading raw "$" marks a
 *    |  |     |          Aggressive computer player, "^" a Normal one and "!" an Easy one
 *    |  |     |          Older links used "*" for Normal, which email clients turn into italics.
 *    |  |     └ seed
 *    |  └ preset code + game length, then "o" if players go in listed order (no suffix = random first player),
 *    |    then "s" if selling is allowed, "h" if the black hole variant is on, "x" if short selling is on
 *    |    and "v" if High Volatility is on (needs "h"; links without it replay with it off)
 *    └ format version. Version 1 links predate the $100-per-tile price rule and replay without it;
 *      version 2 links predate star accounting (stars beside absorbed outposts, collapsing and re-forming stars).
 */
export const FORMAT_VERSION = '3';
const PRE_STAR_VERSION = '2';
const LEGACY_VERSION = '1';
const SKIP = 'zz';
const COMPANY_CODES = 'abcdefghij';
const SELL_CODES = 'klmnopqrst';
const MAX_NAME_LENGTH = 24;

export class CodecError extends Error {}

export interface GameSpec {
  config: GameConfig;
  seed: string;
  names: string[];
  turns: TurnInput[];
  /** Computer level per seat (null = human); omitted when everyone is human. */
  cpu?: (CpuLevel | null)[];
}

/** "$" was the original Normal AI, now called Aggressive, so old links replay unchanged. */
const CPU_MARKS: Record<CpuLevel, string> = { aggressive: '$', normal: '^', easy: '!' };
/** Still read so links shared before the switch to "$" keep their computer players. */
const OLD_CPU_MARKS: Record<string, CpuLevel> = { '*': 'aggressive' };

function encodeName(name: string): string {
  return encodeURIComponent(name).replace(
    /[.~!*'()-]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function encodeTurn(t: TurnInput): string {
  let out = t.cell === null ? SKIP : t.cell.toString(36).padStart(2, '0');
  t.buys.forEach((q, i) => {
    if (q < 0) out += SELL_CODES[i] + -q;
  });
  t.buys.forEach((q, i) => {
    if (q > 0) out += COMPANY_CODES[i] + q;
  });
  return out;
}

function decodeTurn(token: string, companyCount: number): TurnInput {
  const m = /^([0-9a-z]{2})((?:[a-t]\d+)*)$/.exec(token);
  if (!m) throw new CodecError(`Bad turn "${token}"`);
  const cell = m[1] === SKIP ? null : parseInt(m[1], 36);
  const buys = new Array(companyCount).fill(0);
  for (const b of m[2].matchAll(/([a-t])(\d+)/g)) {
    const sell = SELL_CODES.includes(b[1]);
    const idx = sell ? SELL_CODES.indexOf(b[1]) : COMPANY_CODES.indexOf(b[1]);
    if (idx >= companyCount) throw new CodecError(`Unknown company "${b[1]}"`);
    const qty = Number(b[2]);
    if (!Number.isSafeInteger(qty)) throw new CodecError('Share count too large');
    buys[idx] += sell ? -qty : qty;
  }
  return { cell, buys };
}

export function encodeSpec(spec: GameSpec): string {
  const preset = PRESETS[spec.config.preset];
  const legacy = spec.config.tileBonus === 0;
  if (legacy && spec.config.allowSelling) throw new CodecError('Legacy games cannot allow selling');
  if (legacy && spec.config.blackHole) throw new CodecError('Legacy games cannot have a black hole');
  if (legacy && spec.cpu?.some(Boolean)) throw new CodecError('Legacy games cannot have computer players');
  return [
    legacy ? LEGACY_VERSION : spec.config.starAccounting ? FORMAT_VERSION : PRE_STAR_VERSION,
    preset.code +
      spec.config.totalMoves +
      (spec.config.randomStart ? '' : 'o') +
      (spec.config.allowSelling ? 's' : '') +
      (spec.config.blackHole ? 'h' : '') +
      (spec.config.allowShorting ? 'x' : '') +
      (spec.config.highVolatility ? 'v' : ''),
    spec.seed,
    spec.names.map((n, i) => (spec.cpu?.[i] ? CPU_MARKS[spec.cpu[i]!] : '') + encodeName(n)).join('~'),
    spec.turns.map(encodeTurn).join('-'),
  ].join('.');
}

export function decodeSpec(fragment: string): GameSpec {
  const text = fragment.replace(/^#/, '').trim();
  const parts = text.split('.');
  if (parts.length !== 5) throw new CodecError('Not a Star Lanes game link');
  const [version, configCode, seed, namesPart, turnsPart] = parts;
  const legacy = version === LEGACY_VERSION;
  if (version !== FORMAT_VERSION && version !== PRE_STAR_VERSION && !legacy) {
    throw new CodecError(`Unsupported link version ${version}`);
  }
  const cm = (legacy ? /^([a-z])(\d+)(o?)()()()()$/ : /^([a-z])(\d+)(o?)(s?)(h?)(x?)(v?)$/).exec(configCode);
  const preset = cm && (Object.keys(PRESETS) as PresetId[]).find((id) => PRESETS[id].code === cm[1]);
  if (!cm || !preset) throw new CodecError('Unknown game type');
  let config: GameConfig;
  try {
    config = makeConfig(preset, Number(cm[2]), {
      randomStart: cm[3] !== 'o',
      allowSelling: cm[4] === 's',
      blackHole: cm[5] === 'h',
      allowShorting: cm[6] === 'x',
      highVolatility: cm[7] === 'v',
      legacyPricing: legacy,
      legacyStars: version === PRE_STAR_VERSION,
    });
  } catch (e) {
    throw new CodecError((e as Error).message);
  }
  if (!/^[0-9a-z]{1,32}$/.test(seed)) throw new CodecError('Bad seed');
  let names: string[];
  const cpu: (CpuLevel | null)[] = [];
  try {
    names = namesPart.split('~').map((raw) => {
      const level = legacy
        ? undefined
        : ((Object.keys(CPU_MARKS) as CpuLevel[]).find((l) => raw.startsWith(CPU_MARKS[l])) ??
          OLD_CPU_MARKS[raw[0]]);
      cpu.push(level ?? null);
      return decodeURIComponent(level ? raw.slice(1) : raw);
    });
  } catch {
    throw new CodecError('Bad player names');
  }
  if (names.some((n) => n.trim() === '' || n.length > MAX_NAME_LENGTH)) throw new CodecError('Bad player names');
  const turns = turnsPart === '' ? [] : turnsPart.split('-').map((t) => decodeTurn(t, config.companyCount));
  return cpu.some(Boolean) ? { config, seed, names, turns, cpu } : { config, seed, names, turns };
}

export function specFromState(state: GameState): GameSpec {
  const spec: GameSpec = {
    config: state.config,
    seed: state.seed,
    names: state.players.map((p) => p.name),
    turns: state.history.map((h) => ({ cell: h.cell, buys: h.buys })),
  };
  if (state.players.some((p) => p.cpu)) spec.cpu = state.players.map((p) => p.cpu ?? null);
  return spec;
}

/** The first way two links for the same game disagree, if one isn't simply further along than the other. */
export type Divergence = { kind: 'settings' } | { kind: 'players' } | { kind: 'move'; index: number };

export function findDivergence(a: GameSpec, b: GameSpec): Divergence | null {
  const [va, ca, sa, na] = encodeSpec({ ...a, turns: [] }).split('.');
  const [vb, cb, sb, nb] = encodeSpec({ ...b, turns: [] }).split('.');
  if (va !== vb || ca !== cb || sa !== sb) return { kind: 'settings' };
  if (na !== nb) return { kind: 'players' };
  const shared = Math.min(a.turns.length, b.turns.length);
  for (let i = 0; i < shared; i++) {
    if (encodeTurn(a.turns[i]) !== encodeTurn(b.turns[i])) return { kind: 'move', index: i };
  }
  return null;
}

export function encodeState(state: GameState): string {
  return encodeSpec(specFromState(state));
}

/** Decode a fragment and replay it; throws CodecError or RuleError on a bad link. */
export function decodeState(fragment: string): GameState {
  const spec = decodeSpec(fragment);
  return replay(spec.config, spec.seed, spec.names, spec.turns, spec.cpu);
}
