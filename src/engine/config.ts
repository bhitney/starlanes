export type PresetId = 'classic' | 'expanded' | 'huge';

export interface GameConfig {
  preset: PresetId;
  rows: number;
  cols: number;
  companyCount: number;
  totalMoves: number;
  starChance: number;
  minPlayers: number;
  maxPlayers: number;
  startingCash: number;
  candidateCount: number;
  founderShares: number;
  startPrice: number;
  starBonus: number;
  outpostBonus: number;
  splitPrice: number;
  /** Dividend paid each turn, as a percentage of holdings value. */
  dividendPercent: number;
  /** Merger bonus pool = this multiple of the absorbed company's share price. */
  mergerBonusMultiple: number;
  /** true: a seeded random player goes first; false: the first listed player does. */
  randomStart: boolean;
  /** Share price added each time a company grows by a tile (the 1977 original adds $100). */
  tileBonus: number;
  /** House rule: players may sell shares at the current price. */
  allowSelling: boolean;
  /**
   * Variant (needs selling and the black hole): players may sell shares they don't own, going negative.
   * Total short value is capped at net worth whenever a short is opened or added to.
   */
  allowShorting: boolean;
  /**
   * Stars always count toward price: stars beside outposts a company absorbs, and stars that appear or disappear
   * beside a company. Off only when replaying version 1 and 2 links, which predate the fix.
   */
  starAccounting: boolean;
  /** Variant: one black hole drifts around the map, swallowing whatever it moves onto. */
  blackHole: boolean;
  /** Variant (needs the black hole): faster hole, which can collapse into a star and re-form from one. */
  highVolatility: boolean;
  /** Chance, at the end of each round, that the black hole drifts one square (boosted by High Volatility). */
  holeMoveChance: number;
  /** Chance, at the end of each round, that the black hole collapses into a star (High Volatility only). */
  holeCollapseChance: number;
  /** Chance, at the end of each round with no black hole, that a random star becomes one (High Volatility only). */
  holeReformChance: number;
  /** Share-price discount for a company while any of its squares borders the black hole. */
  holePenaltyPercent: number;
  /** A company left with fewer squares than this after the black hole swallows one goes bankrupt. */
  holeMinSize: number;
}

export interface ConfigOptions {
  randomStart?: boolean;
  allowSelling?: boolean;
  blackHole?: boolean;
  allowShorting?: boolean;
  highVolatility?: boolean;
  /** Links from before the per-tile price fix replay without it. */
  legacyPricing?: boolean;
  /** Links from before star accounting was fixed replay without it. */
  legacyStars?: boolean;
}

export interface CompanyInfo {
  letter: string;
  name: string;
  color: string;
}

export const COMPANIES: readonly CompanyInfo[] = [
  { letter: 'A', name: 'Altair Starways', color: '#ff5c5c' },
  { letter: 'B', name: 'Betelgeuse Ltd.', color: '#ffa630' },
  { letter: 'C', name: 'Capella Freight Co.', color: '#ffe14d' },
  { letter: 'D', name: 'Denebola Shippers', color: '#5cff7a' },
  { letter: 'E', name: 'Eridani Expediters', color: '#4dd2ff' },
  { letter: 'F', name: 'Fomalhaut Ferries', color: '#7b93ff' },
  { letter: 'G', name: 'Gacrux Galactic', color: '#c77dff' },
  { letter: 'H', name: 'Hadar Haulers', color: '#ff70c6' },
  { letter: 'I', name: 'Izar Interstellar', color: '#f2f2f2' },
  { letter: 'J', name: 'Jabbah Jetways', color: '#d49a6a' },
];

export interface PresetInfo {
  id: PresetId;
  code: string;
  label: string;
  description: string;
  rows: number;
  cols: number;
  companyCount: number;
  lengths: readonly number[];
  /** Lengths no longer offered, still accepted so older links keep working. */
  legacyLengths: readonly number[];
  defaultLength: number;
  starChance: number;
  holeMoveChance: number;
}

export const PRESETS: Record<PresetId, PresetInfo> = {
  classic: {
    id: 'classic',
    code: 'c',
    label: 'Classic',
    description: 'The 1977 original: 9×12 galaxy, 5 companies (48 moves in the original).',
    rows: 9,
    cols: 12,
    companyCount: 5,
    lengths: [12, 24, 36, 48, 60, 72],
    legacyLengths: [],
    defaultLength: 48,
    starChance: 0.05,
    holeMoveChance: 0.2,
  },
  expanded: {
    id: 'expanded',
    code: 'e',
    label: 'Expanded',
    description: 'Bigger 16×12 galaxy with 10 companies.',
    rows: 16,
    cols: 12,
    companyCount: 10,
    lengths: [12, 24, 36, 48, 60, 72, 84, 96],
    legacyLengths: [64],
    defaultLength: 72,
    starChance: 0.05,
    holeMoveChance: 0.2,
  },
  huge: {
    id: 'huge',
    code: 'u',
    label: 'Huge',
    description: 'Vast 20×16 galaxy with 10 companies, more stars and a restless black hole.',
    rows: 20,
    cols: 16,
    companyCount: 10,
    lengths: [48, 60, 72, 84, 96, 108, 120],
    legacyLengths: [],
    defaultLength: 96,
    starChance: 0.07,
    holeMoveChance: 0.3,
  },
};

/** High Volatility: extra chance each round that the black hole drifts. */
export const HV_MOVE_BOOST = 0.2;
/** High Volatility: chance each round that the black hole collapses into a star. */
export const HV_COLLAPSE_CHANCE = 0.1;
/** High Volatility: chance each round, while there's no black hole, that a star becomes one. */
export const HV_REFORM_CHANCE = 0.25;

export function makeConfig(preset: PresetId, totalMoves?: number, options: ConfigOptions = {}): GameConfig {
  const {
    randomStart = true,
    allowSelling = false,
    blackHole = false,
    allowShorting = false,
    highVolatility = false,
    legacyPricing = false,
    legacyStars = false,
  } = options;
  const p = PRESETS[preset];
  if (!p) throw new Error(`Unknown preset: ${preset}`);
  if (allowShorting && !(allowSelling && blackHole)) {
    throw new Error('Short selling needs both selling and the black hole');
  }
  if (highVolatility && !blackHole) {
    throw new Error('High volatility needs the black hole');
  }
  const moves = totalMoves ?? p.defaultLength;
  if (!p.lengths.includes(moves) && !p.legacyLengths.includes(moves)) {
    throw new Error(`Invalid game length ${moves} for ${p.label}`);
  }
  return {
    preset,
    rows: p.rows,
    cols: p.cols,
    companyCount: p.companyCount,
    totalMoves: moves,
    starChance: p.starChance,
    minPlayers: 2,
    maxPlayers: 8,
    startingCash: 6000,
    candidateCount: 5,
    founderShares: 5,
    startPrice: 100,
    starBonus: 500,
    outpostBonus: 100,
    splitPrice: 3000,
    dividendPercent: 5,
    mergerBonusMultiple: 10,
    randomStart,
    tileBonus: legacyPricing ? 0 : 100,
    starAccounting: !legacyPricing && !legacyStars,
    allowSelling,
    allowShorting,
    blackHole,
    highVolatility,
    holeMoveChance: highVolatility ? Math.round((p.holeMoveChance + HV_MOVE_BOOST) * 100) / 100 : p.holeMoveChance,
    holeCollapseChance: highVolatility ? HV_COLLAPSE_CHANCE : 0,
    holeReformChance: highVolatility ? HV_REFORM_CHANCE : 0,
    holePenaltyPercent: 50,
    holeMinSize: 2,
  };
}

export const COLUMN_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Human-readable square name, e.g. "4F" (row number then column letter, as in the original). */
export function cellLabel(config: GameConfig, cell: number): string {
  const row = Math.floor(cell / config.cols);
  const col = cell % config.cols;
  return `${row + 1}${COLUMN_LETTERS[col]}`;
}
