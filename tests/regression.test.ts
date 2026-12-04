import { expect, it } from 'vitest';
import { decodeState, encodeState } from '../src/engine/codec';

/** The first High Volatility game shared; it predates star accounting, so it is a version 2 link. */
const MOVES =
  'e84oshxv.nayp7ag4.Player%201~!Vega~$Rigel.41a5-35a2-1sb10-2gc2-54b5-0fb1-2pa1-1pb1-2wp5b6-2yc2-3of1-43o15s5b20-0eh2-0td1-0l-40j15-2ng3-0sa1-0dc4-1zd2-0bj1-2hr8b26-10g3-16j1-0wa3-2sh1-19j1-3aa4-3sj1-27j1-1di4-59i2-0za1-3ba4-2ab2-4hj1-1rc5-0ue1-1ul42e15j43-1ia3-46j4-1wj3-0hd18-49i3-3ik7n92i1j52-2kn23b16-2uj2-3ks1f2-0va3-4dd4-38f2-17a3-28g3-2vn14f5-25f5-4fi4-0rn126f36-2rf7-3tg2-26k300o180d232j3241-3lg45-4yd10-3he58j1-15k10i59-1na2-3wf369-2lj54-1gi9-45t3242f13598-0qb23-37c5-4bf662-44b31-3yg7-4xe115f5-13a8b20-0oi51-20e7f687-4vj26-4th3-3rf767-2tb64-2ob13-3ea100c1f1';

it('still replays the original version 2 High Volatility game, and keeps it version 2', () => {
  const link = '2.' + MOVES;
  const s = decodeState(link);
  expect(s.config.starAccounting).toBe(false);
  expect(s.phase).toBe('over');
  expect(encodeState(s)).toBe(link);
});
