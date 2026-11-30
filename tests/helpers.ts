import { makeConfig, type ConfigOptions, type PresetId } from '../src/engine/config';
import { EMPTY, newGame, type GameState } from '../src/engine/game';

/** Classic game with an empty board, so tests can lay out squares explicitly. */
export function blankGame(preset: PresetId = 'classic', players = 2, options: ConfigOptions = {}): GameState {
  const state = newGame(makeConfig(preset, undefined, options), 'test', ['Ann', 'Bob', 'Cy', 'Di'].slice(0, players));
  state.board.fill(EMPTY);
  state.currentPlayer = 0;
  return state;
}

/** Square index from a label like "4F". */
export function sq(state: GameState, label: string): number {
  const m = /^(\d+)([A-Z])$/.exec(label)!;
  return (Number(m[1]) - 1) * state.config.cols + (m[2].charCodeAt(0) - 65);
}

/** Force the current turn's choices so a specific square can be played. */
export function offer(state: GameState, ...cells: number[]): void {
  state.candidates = cells;
}
