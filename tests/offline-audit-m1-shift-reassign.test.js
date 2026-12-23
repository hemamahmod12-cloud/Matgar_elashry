/* م-1: مزامنة أوفلاين — وردية الفاتورة غائبة محليًا (أقدم من سقف
   قراءة الكاشير أو محذوفة) مع وردية مفتوحة حالية: تُسند للحالية
   بدل رجوع المعرّف القديم فيُرفض البيع وتُستهلك المحاولات. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
const resolve = context.window.MatgarUtils.resolveOfflineShiftId;

test('م-1: وردية غائبة محليًا + وردية مفتوحة = إسناد للحالية', () => {
  const shifts = [{ id: 'shift-now', status: 'open' }, { id: 'shift-old', status: 'closed' }];
  assert.equal(resolve('shift-deleted', shifts, 'shift-now'), 'shift-now');
  assert.equal(resolve('shift-beyond-cap', [], 'shift-now'), 'shift-now');
  // معرّف رقمي قديم في الحمولة وورديات نصية: المقارنة بالنص.
  assert.equal(resolve(12345, shifts, 'shift-now'), 'shift-now');
  assert.equal(resolve('12345', [{ id: 12345, status: 'open' }], 'shift-now'), '12345',
    'وردية مفتوحة موجودة (ولو رقمية المعرّف) تبقى كما هي');
});

test('م-1: الحالات السابقة لا تنكسر', () => {
  const shifts = [{ id: 'shift-now', status: 'open' }, { id: 'shift-old', status: 'closed' }];
  assert.equal(resolve('shift-old', shifts, 'shift-now'), 'shift-now', 'مغلقة محليًا تُسند للحالية');
  assert.equal(resolve('shift-now', shifts, 'shift-now'), 'shift-now', 'المفتوحة نفسها تبقى');
  assert.equal(resolve(null, shifts, 'shift-now'), 'shift-now', 'بلا وردية تُسند للحالية');
  assert.equal(resolve('', shifts, 'shift-now'), 'shift-now');
  assert.equal(resolve(undefined, shifts, null), null, 'بلا وردية وبلا مفتوحة = null');
  // غائبة وبلا وردية مفتوحة: يبقى المعرّف القديم للمحاولة لاحقًا
  // (قد تُفتح وردية)، لا يُصفَّر فيضيع إسناده الأصلي.
  assert.equal(resolve('shift-deleted', shifts, null), 'shift-deleted');
  assert.equal(resolve('shift-old', shifts, null), 'shift-old');
  // بيانات فاسدة النوع لا ترمي.
  assert.equal(resolve('shift-x', null, 'shift-now'), 'shift-now');
  assert.equal(resolve('shift-x', 'ليست مصفوفة', 'shift-now'), 'shift-now');
  assert.equal(resolve('shift-x', [null, {}, { id: null }], 'shift-now'), 'shift-now');
});
