{
  const assert = require('node:assert/strict');
  const { buildIndex, HISTORY_SPAN, nearest, targetLabel } =
    require('../lib/equipment/pump-sessions.ts') as typeof import('../lib/equipment/pump-sessions');

  const event = (t: number, kind: string, target: number | null = -42, unit = 'F') =>
    ({ time: new Date(t), kind, target, unit });
  const off = 'liquid_pump_off';
  const on = 'liquid_pump_on';

  // A repeated command must not synthesize an On or close a broken run.
  const rows = [
    event(1, on), event(2, off), event(3, on), event(4, on), event(5, off),
    event(6, off), event(7, on), event(8, 'reached_temperature', -35, '°F'),
    event(9, off), event(10, on), event(11, off), event(12, on)
  ];
  const index = buildIndex(rows, 12, false);
  assert.deepEqual(index.sessions, [
    { start: 9, on: 10, end: 11, targets: [-42] },
    { start: 6, on: 7, end: 9, targets: [-42, -35] }
  ]);
  assert.equal(index.repeated, 2);
  assert.equal(targetLabel(index.sessions[1].targets), 'Changed');
  assert.equal(targetLabel(index.sessions[0].targets), '-42°F');
  assert.equal(buildIndex(rows, 9, false).sessions.length, 1);
  const next = buildIndex(rows, 9 + HISTORY_SPAN, true);
  assert.deepEqual(next.sessions, [index.sessions[0]]);
  assert.equal(next.older, true);
  const missing = buildIndex([event(2,off,null), event(3,on,-5,'C'), event(4,off,null)], 4, false);
  assert.equal(targetLabel(missing.sessions[0].targets), 'Unknown');

  assert.deepEqual(nearest([[1000,-4],[16000,0]], 1300), [1000,-4]);
  assert.deepEqual(nearest([[1000,-4],[16000,0]], 14900), [16000,0]);
  assert.equal(nearest([[1000, 3], [2000, null]], 1900), null);
  assert.equal(nearest([[1000, 3]], 20000), null);
  assert.equal(nearest([], 0), null);
  console.log('GoldDrop pump sessions: segmentation, targets, cutoff and cursor checks passed.');
}
