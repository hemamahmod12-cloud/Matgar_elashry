/* خطوة 2 (بند 7): متجر واحد main فقط.
   العميل يتجاهل ?store= وأي __MATGAR_STORE_ID__ — المسار دائمًا
   stores/main. والقواعد تطابق stores/main حرفيًا فلا متجر آخر
   يُنشأ أو يُقرأ (التنفيذي في محاكي CI). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const repoSrc = fs.readFileSync(path.join(root, 'src/collections-repository.js'), 'utf8');

function loadRepo(extra) {
  const paths = [];
  const fakeDb = {
    collection(name) {
      return {
        doc(id) {
          return {
            collection(sub) {
              const p = `${name}/${id}/${sub}`;
              paths.push(p);
              return { path: p, doc: docId => ({ path: `${p}/${docId}` }) };
            }
          };
        }
      };
    }
  };
  const win = {
    location: { search: '' },
    firebase: { firestore: () => fakeDb },
    console,
    setTimeout,
    clearTimeout,
    URLSearchParams,
    ...extra
  };
  win.window = win;
  vm.runInNewContext(repoSrc, { window: win, console, setTimeout, clearTimeout, URLSearchParams });
  return { win, paths };
}

test('?store=evil لا يغيّر مسار العميل عن stores/main', () => {
  const { win, paths } = loadRepo({ location: { search: '?store=evil' } });
  win.MatgarCollections.collection('products');
  assert.deepEqual(paths, ['stores/main/products']);
});

test('__MATGAR_STORE_ID__ لا يغيّر مسار العميل عن stores/main', () => {
  const { win, paths } = loadRepo({ __MATGAR_STORE_ID__: 'evil2' });
  win.MatgarCollections.collection('sales');
  assert.deepEqual(paths, ['stores/main/sales']);
});

test('بلا أي معامل: المسار stores/main كما كان (بيانات قديمة)', () => {
  const { win, paths } = loadRepo({});
  win.MatgarCollections.collection('users');
  assert.deepEqual(paths, ['stores/main/users']);
});

test('القواعد: match /stores/main حرفيًا ولا wildcard لمتجر آخر', () => {
  const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
  assert.match(rules, /match \/stores\/main \{/);
  assert.doesNotMatch(rules, /match \/stores\/\{storeId\}/);
});
