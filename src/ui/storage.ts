import { encodeState } from '../engine/codec';
import type { PresetId } from '../engine/config';
import type { GameState } from '../engine/game';

/** Games this device has seen, so players can find them again and spot stale links. */
export interface SavedGame {
  seed: string;
  hash: string;
  names: string[];
  preset: PresetId;
  moveNumber: number;
  totalMoves: number;
  nextName: string;
  over: boolean;
  updatedAt: number;
}

const KEY = 'starlanes.games.v1';

function readAll(): Record<string, SavedGame> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SavedGame>) : {};
  } catch {
    return {};
  }
}

function writeAll(all: Record<string, SavedGame>): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(all));
  } catch {
    // Storage may be unavailable (private browsing); the link itself is still the save.
  }
}

export function saveGame(state: GameState): void {
  const all = readAll();
  all[state.seed] = {
    seed: state.seed,
    hash: encodeState(state),
    names: state.players.map((p) => p.name),
    preset: state.config.preset,
    moveNumber: state.moveNumber,
    totalMoves: state.config.totalMoves,
    nextName: state.players[state.currentPlayer].name,
    over: state.phase === 'over',
    updatedAt: Date.now(),
  };
  writeAll(all);
}

export const getSaved = (seed: string): SavedGame | null => readAll()[seed] ?? null;

export const listSaved = (): SavedGame[] => Object.values(readAll()).sort((a, b) => b.updatedAt - a.updatedAt);

export function removeSaved(seed: string): void {
  const all = readAll();
  delete all[seed];
  writeAll(all);
}
