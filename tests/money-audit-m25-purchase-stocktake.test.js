/* م-25: سطور شراء مكررة تُدمج بالصنف فلا يتضاعف المستلم،
   وصنف بوصفة لا يُعدّ كمخزون في الجرد (مكوناته هي المخزون). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('م-25: دمج سطور مكررة — كمية مجموع وتكلفة مرجحة ومستلم لا يتضاعف', () => {
  const merged = U.mergePurchaseLines([
    { productId: 'milk', qty: 10, unitCost: 20, receivedQty: 4 },
    { productId: 'sugar', qty: 5, unitCost: 10, receivedQty: 0 },
    { productId: 'milk', qty: 10, unitCost: 30, receivedQty: 4 },
    { productId: '', qty: 99, unitCost: 1 },
    { productId: 'bad', qty: 'فاسد', unitCost: 1 }
  ]);
  assert.deepEqual(plain(merged), [
    { productId: 'milk', qty: 20, unitCost: 25, receivedQty: 8 },
    { productId: 'sugar', qty: 5, unitCost: 10, receivedQty: 0 }
  ]);
});

test('م-25: تعديل محلي لأمر مكرر السطور لا يعطي كل سطر كامل المستلم', () => {
  // محاكاة مسار الحفظ المحلي: سطور النموذج مدموجة، والمستلم السابق
  // من سطور الأمر القديمة مدموج بدوره قبل الإسناد.
  const formLines = U.mergePurchaseLines([
    { productId: 'milk', qty: 10, unitCost: 20 },
    { productId: 'milk', qty: 10, unitCost: 20 }
  ]);
  const existing = U.mergePurchaseLines([
    { productId: 'milk', qty: 10, unitCost: 20, receivedQty: 6 },
    { productId: 'milk', qty: 10, unitCost: 20, receivedQty: 6 }
  ]);
  const receivedById = new Map(existing.map(l => [String(l.productId), l.receivedQty]));
  const saved = formLines.map(line => ({
    ...line, receivedQty: Math.min(line.qty, receivedById.get(String(line.productId)) || 0)
  }));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].receivedQty, 12);
  assert.equal(U.purchaseOrderTotals({ items: saved }).receivedQty, 12);
});

test('م-25: جرد يستبعد صنف الوصفة ويعدّ مكوناته', () => {
  const products = [
    { id: 'latte', name: 'لاتيه', qty: 999, unit: 'كوب',
      recipe: [{ productId: 'milk', qty: 1 }, { productId: 'coffee', qty: 1 }] },
    { id: 'milk', name: 'حليب', qty: 20, unit: 'لتر' },
    { id: 'coffee', name: 'بن', qty: 5, unit: 'كجم' }
  ];
  const lines = U.stockCountLines(products,
    { latte: 3, milk: 18, coffee: 5 },
    [{ id: 'milk', buyPrice: 30 }, { id: 'coffee', buyPrice: 100 }]);
  assert.deepEqual([...lines.map(l => l.productId)], ['milk', 'coffee']);
  assert.equal(lines[0].diff, -2);
});

test('م-25: الواجهة والمستودع يستخدمان الدمج والاستبعاد', () => {
  const app = read('src/app.js');
  const repo = read('src/collections-repository.js');
  assert.match(app, /mergePurchaseLines\(/);
  // دفعة C م-14: أصناف الوصفات مستبعدة من نموذج الجرد أصلًا.
  assert.doesNotMatch(app, /صنف بوصفة — اجرد مكوناته/);
  assert.match(app, /filter\(product => !MatgarUtils\.hasRecipe\(product\)\)/);
  assert.match(repo, /recipe/);
  // إنشاء/تأكيد الجرد في المستودع يتخطى صنف الوصفة صراحة.
  assert.match(repo, /hasRecipe|recipe\.length/);
});
