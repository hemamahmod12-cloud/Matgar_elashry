/* ت-17ج: كاش العملاء يُمسح عند الخروج والنتيجة الفارغة تُخزَّن. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const app = fs.readFileSync(path.resolve(__dirname, '..', 'src/app.js'), 'utf8');

test('ت-17ج: نتيجة فارغة لا تُعاد جلبها كل بحث داخل الدقيقة', async () => {
  const start = app.indexOf('async function loadCustomers(');
  const src = app.slice(start, app.indexOf('\nfunction customerRowHtml', start));
  let fetches = 0;
  const ctx = {
    demoMode: false, demoCustomers: [], currentUser: { role: 'admin' },
    customersCache: [], customersLoadedAt: 0,
    MatgarCollections: { listCustomers: async () => { fetches++; return []; } },
    console
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.fn = loadCustomers;', ctx);
  assert.deepEqual([...await ctx.fn(false)], []);
  assert.deepEqual([...await ctx.fn(false)], []);
  assert.equal(fetches, 1);
  await ctx.fn(true);
  assert.equal(fetches, 2);
  ctx.customersLoadedAt = Date.now() - 61000;
  await ctx.fn(false);
  assert.equal(fetches, 3);
});

test('ت-17ج: الخروج يمسح كاش العملاء ووقته', () => {
  const start = app.indexOf('function logout(');
  const body = app.slice(start, app.indexOf('\n/* ---------------- حد محاولات', start));
  assert.match(body, /customersCache = \[\];/);
  assert.match(body, /customersLoadedAt = 0;/);
});
