/* App Check (2026-12-29): تهيئة reCAPTCHA Enterprise (Fraud Defense) بمفتاح الموقع العلني،
   وفشلها أو غياب SDK لا يكسر الدخول أبدًا (مرحلة مراقبة، بلا إنفاذ).
   اختبار سلوكي: يُستخرج كتلة التهيئة الحقيقية من src/app.js وتُشغَّل
   في vm مع firebase وهمي، ويليها سطر تهيئة auth كما في الكود. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const SITE_KEY = '6Ld2P1QuAAAAAEnAinWVFm_7qb8idpOTdZNd2aW6';
const SDK_URL = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-check-compat.js';

function initBlock() {
  const app = fs.readFileSync('src/app.js', 'utf8');
  const m = app.match(/try\{\s*if\(firebase\.appCheck\)[\s\S]*?\}catch\(e\)\{[^}]*\}/);
  assert.ok(m, 'كتلة تهيئة App Check داخل try/catch موجودة في app.js');
  return m[0];
}

function runInit(firebase) {
  const context = { firebase, console: { warn() {} }, auth: null };
  vm.createContext(context);
  vm.runInContext(initBlock() + '\nauth = firebase.auth();', context);
  return context;
}

test('App Check يُهيأ بمفتاح الموقع وتجديد تلقائي، ثم يكمل auth', () => {
  const calls = [];
  class Provider { constructor(key) { this.key = key; } }
  const firebase = {
    appCheck: Object.assign(
      () => ({ activate: (p, refresh) => calls.push([p, refresh]) }),
      { ReCaptchaEnterpriseProvider: Provider }),
    auth: () => 'AUTH_OK'
  };
  const ctx = runInit(firebase);
  assert.equal(calls.length, 1);
  assert.ok(calls[0][0] instanceof Provider);
  assert.equal(calls[0][0].key, SITE_KEY);
  assert.equal(calls[0][1], true, 'isTokenAutoRefreshEnabled');
  assert.equal(ctx.auth, 'AUTH_OK');
});

test('فشل App Check لا يمنع الدخول — auth يُهيأ بعده', () => {
  const firebase = {
    appCheck: () => { throw new Error('recaptcha-error'); },
    auth: () => 'AUTH_OK'
  };
  assert.equal(runInit(firebase).auth, 'AUTH_OK');
});

test('غياب App Check SDK لا يمنع الدخول', () => {
  const firebase = { auth: () => 'AUTH_OK' };
  assert.equal(runInit(firebase).auth, 'AUTH_OK');
});

test('index.html يحمّل SDK بـ SRI وCSP يسمح بـ reCAPTCHA، وSW يخزّنه', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  const tag = html.match(new RegExp('<script defer src="' + SDK_URL.replace(/[./]/g, '\\$&') + '"[^>]*>'));
  assert.ok(tag, 'وسم تحميل App Check SDK موجود');
  assert.match(tag[0], /integrity="sha384-[A-Za-z0-9+/=]+"/);
  assert.match(tag[0], /crossorigin="anonymous"/);
  assert.match(html, /script-src[^;]*https:\/\/www\.google\.com\/recaptcha\//);
  assert.match(html, /frame-src https:\/\/www\.google\.com\/recaptcha\/ https:\/\/recaptcha\.google\.com\/recaptcha\//);
  assert.match(html, /connect-src[^;]*https:\/\/www\.google\.com\/recaptcha\//);
  assert.ok(fs.readFileSync('sw.js', 'utf8').includes(SDK_URL), 'SW يخزّن SDK مسبقًا');
});
