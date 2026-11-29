import { makeConfig, PRESETS, type GameConfig, type PresetId } from './config';
import { replay, type GameState, type TurnInput } from './game';

/**
 * Game links keep the whole game in the URL fragment:
 *
 *   #1.c48.k3x9q2ab.Ann~Bob.4f-0ca3-1zb2c10
 *    |  |     |        |       └ turns: 2-char base36 square ("zz" = no square), then buys like "a3" (company A × 3)
 *    |  |     |        └ player names, "~" separated, percent-encoded
 *    |  |     └ seed
 *    |  └ preset code + game length, then "o" if players go in listed order (no suffix = random first player)
 *    └ format version
 */
export const FORMAT_VERSION = '1';
const SKIP = 'zz';
const COMPANY_CODES = 'abcdefghij';
const MAX_NAME_LENGTH = 24;

export class CodecError extends Error {}

export interface GameSpec {
  config: GameConfig;
  seed: string;
  names: string[];
  turns: TurnInput[];
}

function encodeName(name: string): string {
  return encodeURIComponent(name).replace(
    /[.~!*'()-]/g,
    (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

function encodeTurn(t: TurnInput): string {
  let out = t.cell === null ? SKIP : t.cell.toString(36).padStart(2, '0');
  t.buys.forEach((q, i) => {
    if (q > 0) out += COMPANY_CODES[i] + q;
  });
  return out;
}

function decodeTurn(token: string, companyCount: number): TurnInput {
  const m = /^([0-9a-z]{2})((?:[a-j]\d+)*)$/.exec(token);
  if (!m) throw new CodecError(`Bad turn "${token}"`);
  const cell = m[1] === SKIP ? null : parseInt(m[1], 36);
  const buys = new Array(companyCount).fill(0);
  for (const b of m[2].matchAll(/([a-j])(\d+)/g)) {
    const idx = COMPANY_CODES.indexOf(b[1]);
    if (idx >= companyCount) throw new CodecError(`Unknown company "${b[1]}"`);
    const qty = Number(b[2]);
    if (!Number.isSafeInteger(qty)) throw new CodecError('Share count too large');
    buys[idx] += qty;
  }
  return { cell, buys };
}

export function encodeSpec(spec: GameSpec): string {
  const preset = PRESETS[spec.config.preset];
  return [
    FORMAT_VERSION,
    preset.code + spec.config.totalMoves + (spec.config.randomStart ? '' : 'o'),
    spec.seed,
    spec.names.map(encodeName).join('~'),
    spec.turns.map(encodeTurn).join('-'),
  ].join('.');
}

export function decodeSpec(fragment: string): GameSpec {
  const text = fragment.replace(/^#/, '').trim();
  const parts = text.split('.');
  if (parts.length !== 5) throw new CodecError('Not a Star Lanes game link');
  const [version, configCode, seed, namesPart, turnsPart] = parts;
  if (version !== FORMAT_VERSION) throw new CodecError(`Unsupported link version ${version}`);
  const cm = /^([a-z])(\d+)(o?)$/.exec(configCode);
  const preset = cm && (Object.keys(PRESETS) as PresetId[]).find((id) => PRESETS[id].code === cm[1]);
  if (!cm || !preset) throw new CodecError('Unknown game type');
  let config: GameConfig;
  try {
    config = makeConfig(preset, Number(cm[2]), cm[3] !== 'o');
  } catch (e) {
    throw new CodecError((e as Error).message);
  }
  if (!/^[0-9a-z]{1,32}$/.test(seed)) throw new CodecError('Bad seed');
  let names: string[];
  try {
    names = namesPart.split('~').map((n) => decodeURIComponent(n));
  } catch {
    throw new CodecError('Bad player names');
  }
  if (names.some((n) => n.trim() === '' || n.length > MAX_NAME_LENGTH)) throw new CodecError('Bad player names');
  const turns = turnsPart === '' ? [] : turnsPart.split('-').map((t) => decodeTurn(t, config.companyCount));
  return { config, seed, names, turns };
}

export function specFromState(state: GameState): GameSpec {
  return {
    config: state.config,
    seed: state.seed,
    names: state.players.map((p) => p.name),
    turns: state.history.map((h) => ({ cell: h.cell, buys: h.buys })),
  };
}

export function encodeState(state: GameState): string {
  return encodeSpec(specFromState(state));
}

/** Decode a fragment and replay it; throws CodecError or RuleError on a bad link. */
export function decodeState(fragment: string): GameState {
  const spec = decodeSpec(fragment);
  return replay(spec.config, spec.seed, spec.names, spec.turns);
}
