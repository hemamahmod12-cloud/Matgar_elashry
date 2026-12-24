// بلاغ 2026-12-24: ملف Excel المنيو غير احترافي والجدول لا يتمدد
// بتنسيقه عند إضافة صنف في صف جديد. الحل جدول Excel حقيقي
// (ListObject) بفلتر وتناوب، يمتد تلقائيًا عند الكتابة أسفله.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const context = { window: {}, console, TextEncoder };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
const utils = context.window.MatgarUtils;

function unzipStored(bytes) {
  const buf = Buffer.from(bytes);
  const files = {};
  let pos = 0;
  while (pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const size = buf.readUInt32LE(pos + 18);
    const name = buf.toString('utf8', pos + 30, pos + 30 + nameLen);
    const start = pos + 30 + nameLen + extraLen;
    files[name] = buf.toString('utf8', start, start + size);
    pos = start + size;
  }
  return files;
}

const headers = ['اسم الصنف', 'الباركود', 'سعر البيع'];
const rows = [
  [{ v: 'نموذج استيراد المنيو', style: 'title', span: 3 }],
  [{ v: 'ملاحظة', style: 'warn', span: 3 }],
  headers.map(v => ({ v, style: 'header' })),
  [{ v: 'برجر لحم', style: 'text' }, { v: '01001', style: 'center' }, { v: 110, style: 'money' }],
  [{ v: 'شاي', style: 'text' }, { v: '', style: 'center' }, { v: 15, style: 'money' }],
  // بيانات قديمة ناقصة: صف أقصر من العناوين يجب أن يُستكمل بخلايا منسقة
  [{ v: 'قهوة تركي', style: 'text' }]
];
const files = unzipStored(utils.buildStyledXlsx([{
  name: 'المنيو', freezeRows: 3, printTitleRows: 3,
  table: { headerRow: 3, name: 'MenuTable' }, rows
}]));

assert.ok(files['xl/tables/table1.xml'], 'جزء الجدول موجود');
assert.match(files['xl/tables/table1.xml'], /ref="A3:C6"/, 'نطاق الجدول من العناوين لآخر صف');
assert.match(files['xl/tables/table1.xml'], /<autoFilter ref="A3:C6"\/>/, 'فلتر الجدول');
assert.match(files['xl/tables/table1.xml'], /showRowStripes="1"/, 'تناوب الصفوف');
assert.match(files['xl/tables/table1.xml'], /name="اسم الصنف"/, 'أعمدة الجدول بأسماء العناوين');
assert.match(files['xl/worksheets/sheet1.xml'], /<tableParts count="1"><tablePart r:id="rId1"\/><\/tableParts>/, 'ربط الجدول بالورقة');
assert.match(files['xl/worksheets/_rels/sheet1.xml.rels'], /Target="\.\.\/tables\/table1\.xml"/, 'علاقة الورقة بالجدول');
assert.match(files['[Content_Types].xml'], /\/xl\/tables\/table1\.xml/, 'نوع محتوى الجدول');
// صف متناوب (الخامس) بخلفية بديلة، وصف ناقص (السادس) مستكمل لثلاث خلايا
assert.match(files['xl/worksheets/sheet1.xml'], /<row r="5"[^>]*><c r="A5" s="18"/, 'تناوب الصف الزوجي');
assert.match(files['xl/worksheets/sheet1.xml'], /<c r="C6" s="11"\/>/, 'استكمال خلايا الصف الناقص بحدود');
// ترتيب ECMA: tableParts بعد headerFooter
const sheet = files['xl/worksheets/sheet1.xml'];
assert.ok(sheet.indexOf('<headerFooter>') < sheet.indexOf('<tableParts'), 'ترتيب العناصر');

// بلا خيار table لا يتغير شيء (تقارير/نسخ احتياطية كما هي)
const plain = unzipStored(utils.buildStyledXlsx([{ name: 'تقرير', rows }]));
assert.ok(!plain['xl/tables/table1.xml'], 'بلا جدول افتراضيًا');
assert.ok(!plain['xl/worksheets/sheet1.xml'].includes('tableParts'), 'بلا tableParts افتراضيًا');

// نموذج الاستيراد وتصدير المنيو يستخدمان الجدول فعليًا
const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
assert.equal((app.match(/table: \{ headerRow: 3, name: 'MenuTable' \}/g) || []).length, 2,
  'النموذج والتصدير بجدول حقيقي');

console.log('excel-table: ok');
