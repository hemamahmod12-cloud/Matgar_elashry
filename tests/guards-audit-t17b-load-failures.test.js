/* ت-17ب: فشل التحميل الصامت يُميَّز عن الفراغ. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const app = fs.readFileSync(path.resolve(__dirname, '..', 'src/app.js'), 'utf8');

function extract(name, nextMarker) {
  const start = app.indexOf(`async function ${name}(`);
  assert.ok(start >= 0, name);
  return app.slice(start, app.indexOf(nextMarker, start));
}

test('ت-17ب: loadAutoBackups يرجع null عند الفشل لا قائمة فارغة', async () => {
  const src = extract('loadAutoBackups', '\n/* ---------------- نسخة احتياطية أسبوعية');
  const failing = { db: {}, MatgarUtils: { withTimeout: p => p }, backupsCollection: () => { throw new Error('down'); }, recordHealthError: () => {}, console };
  vm.createContext(failing);
  vm.runInContext(src + '\nthis.fn = loadAutoBackups;', failing);
  assert.equal(await failing.fn(15), null);
  const empty = {
    db: {}, recordHealthError: () => {}, console, MatgarUtils: { withTimeout: p => p },
    backupsCollection: () => ({ orderBy: () => ({ limit: () => ({ get: async () => ({ docs: [] }) }) }) })
  };
  vm.createContext(empty);
  vm.runInContext(src + '\nthis.fn = loadAutoBackups;', empty);
  assert.deepEqual([...await empty.fn(15)], []);
  assert.match(app, /backups === null/);
  assert.match(app, /تعذر تحميل النسخ السحابية/);
});

test('ت-17ب: فشل تحديث الحركات يُعلَّم ويُعلَن ولا يبتلع', async () => {
  const src = extract('maybeRefreshMoves', '\nfunction activeView()');
  const toasts = []; const health = [];
  const ctx = {
    COLLECTIONS_BACKEND_ENABLED: true, db: {},
    currentUser: { role: 'admin' }, navigator: { onLine: true },
    lastMovesFetchAt: 0, historyWindowStartMs: 0, movesRefreshFailed: false, movesLoaded: false,
    state: { moves: [{ id: 'old' }] },
    MatgarCollections: { fetchMovesWindow: async () => { throw new Error('down'); }, MOVES_HISTORY_LIMIT: 6000 },
    mergeHistoryItems: (a, b) => [...b, ...a],
    activeView: () => 'reports', renderStockView: () => {},
    toast: m => toasts.push(m), recordHealthError: (s, e) => health.push(s),
    console
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.fn = maybeRefreshMoves;', ctx);
  await ctx.fn();
  assert.equal(ctx.movesRefreshFailed, true);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0], /تعذر تحديث حركات المخزون/);
  assert.equal(health.length, 1);
  assert.deepEqual([...ctx.state.moves.map(m => m.id)], ['old']);
  assert.match(app, /movesRefreshFailed \?/);
});

test('ت-17ب: فشل تجديد الورديات يُعلَّم على الشارة ويُسجَّل', async () => {
  const src = extract('refreshOwnShifts', '\n// م-18:');
  const health = []; let badgeUpdates = 0;
  const ctx = {
    db: {}, currentUser: { id: 'u1' },
    COLLECTIONS_BACKEND_ENABLED: true, navigator: { onLine: true },
    shiftsRefreshFailed: false, state: { shifts: [{ id: 's1' }] },
    MatgarUtils: { withTimeout: p => p, mergeOwnShifts: (a, b) => b },
    MatgarCollections: { readOwnShifts: async () => { throw new Error('down'); } },
    updateShiftBadge: () => { badgeUpdates++; },
    recordHealthError: s => health.push(s), console
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.fn = refreshOwnShifts;', ctx);
  assert.equal(await ctx.fn(), false);
  assert.equal(ctx.shiftsRefreshFailed, true);
  assert.equal(health.length, 1);
  assert.ok(badgeUpdates >= 1);
  assert.match(app, /shiftsRefreshFailed \? ' ⚠'/);
});
