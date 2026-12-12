'use strict';

/* ============================================================
   سجل العمليات — تطبيق تسجيل مستهلكات العمليات الجراحية
   بيانات محلية بالكامل (localStorage) + PWA يعمل بدون إنترنت
   ============================================================ */

const DB_KEY = 'otlog.db.v1';
const LOCALE = 'ar-EG-u-nu-latn';

/* ---- cloud sync (Firebase, shared account) ---- */
const FB_CONFIG = {
  apiKey: 'AIzaSyC3jrdF4Rqa1yEXPz8A8PE9AD9Hb09Q6lw',
  authDomain: 'amaliyat.firebaseapp.com',
  projectId: 'amaliyat',
  storageBucket: 'amaliyat.firebasestorage.app',
  messagingSenderId: '74520133571',
  appId: '1:74520133571:web:502bc85f925ce261348776'
};
const SHARED_EMAIL = 'shared@amaliyat.invalid';
const CLINIC = 'main';

let fbAuth = null, fbDb = null, syncUser = null, syncState = 'off', persistReady = null;
let unsubs = [];
let gateBusy = false;

const uid = (p) => p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = (n) => String(n).padStart(2, '0');

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* ---------------- seed ---------------- */
function seedDB() {
  const slug = (t) => 'it_' + String(t).replace(/\s+/g, '_').replace(/[^\w\u0600-\u06FF_]/g, '').slice(0, 24);
  const mk = (name, category, unit, variants) => ({
    id: slug(name), name, category, unit,
    hasVariants: !!(variants && variants.length),
    variants: (variants || []).map((v) => ({ id: 'vr_' + slug(name) + '_' + slug(v), name: v })),
    archived: false,
    updatedAt: 1
  });
  return {
    version: 1,
    items: [
      mk('جوانتي معقم', 'مستلزمات معقمة', 'زوج'),
      mk('شاش معقم', 'مستلزمات معقمة', 'قطعة'),
      mk('فوط معقمة', 'مستلزمات معقمة', 'قطعة'),
      mk('مريلة معقمة', 'مستلزمات معقمة', 'قطعة'),
      mk('سرنجة 10 مل', 'مستلزمات معقمة', 'قطعة'),
      mk('كانيولا', 'مستلزمات معقمة', 'قطعة'),
      mk('بلاستر لاصق', 'مستلزمات معقمة', 'شريط'),
      mk('مشارط', 'أدوات جراحية', 'قطعة'),
      mk('ملقط جراحي', 'أدوات جراحية', 'قطعة'),
      mk('خيوط لتقفيل الجروح', 'خيوط وخياطة', 'عبوة'),
      mk('شرائح', 'ألواح وشرائح ومسامير', 'قطعة', ['عادي', 'لوجد']),
      mk('مسامير', 'ألواح وشرائح ومسامير', 'قطعة'),
      mk('سلك معدني (واير)', 'ألواح وشرائح ومسامير', 'قطعة'),
      mk('محلول الملح لغسيل العملية', 'محاليل وأدوية', 'كيس'),
      mk('بيتادين', 'محاليل وأدوية', 'زجاجة')
    ],
    surgeons: [],
    nurses: [],
    surgeries: []
  };
}

/* ---------------- storage ---------------- */
function migrate(d) {
  d.version = d.version || 1;
  d.items = Array.isArray(d.items) ? d.items : [];
  d.surgeries = Array.isArray(d.surgeries) ? d.surgeries : [];
  d.surgeons = Array.isArray(d.surgeons) ? d.surgeons : [];
  d.nurses = Array.isArray(d.nurses) ? d.nurses : [];
  d.items.forEach((it) => {
    it.variants = Array.isArray(it.variants) ? it.variants : [];
    it.hasVariants = !!it.hasVariants && it.variants.length > 0;
    it.archived = !!it.archived;
    it.unit = it.unit || '';
    it.category = it.category || 'مستلزمات معقمة';
  });
  d.surgeries.forEach((s) => {
    s.surgeons = Array.isArray(s.surgeons) ? s.surgeons : [];
    s.nurses = Array.isArray(s.nurses) ? s.nurses : [];
    s.consumed = Array.isArray(s.consumed) ? s.consumed : [];
  });
  return d;
}

let db;
function loadDB() {
  try {
    const raw = localStorage.getItem(DB_KEY);
    if (raw) {
      const d = JSON.parse(raw);
      if (d && Array.isArray(d.items) && Array.isArray(d.surgeries)) return migrate(d);
    }
  } catch (e) { console.warn('تعذر قراءة البيانات', e); }
  return seedDB();
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 200);
}
function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  try {
    localStorage.setItem(DB_KEY, JSON.stringify(db));
  } catch (e) {
    toast('تعذر الحفظ في هذا الجهاز');
  }
}

/* ---------------- dates ---------------- */
function todayISO() {
  const d = new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
function nowHM() {
  const d = new Date();
  return pad(d.getHours()) + ':' + pad(d.getMinutes());
}
function parseISO(iso) {
  const p = String(iso || '').split('-').map(Number);
  return new Date(p[0] || 2000, (p[1] || 1) - 1, p[2] || 1);
}
function weekdayOf(iso) {
  try { return new Intl.DateTimeFormat(LOCALE, { weekday: 'long' }).format(parseISO(iso)); }
  catch (e) { return ''; }
}
function dateLabel(iso) {
  try { return new Intl.DateTimeFormat(LOCALE, { day: 'numeric', month: 'long', year: 'numeric' }).format(parseISO(iso)); }
  catch (e) { return iso || ''; }
}
function monthKey(iso) { return String(iso || '').slice(0, 7); }
function monthLabel(ym) {
  try { return new Intl.DateTimeFormat(LOCALE, { month: 'long', year: 'numeric' }).format(parseISO(ym + '-01')); }
  catch (e) { return ym; }
}
function timeLabel(hm) {
  if (!hm) return '';
  const p = String(hm).split(':').map(Number);
  try {
    return new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit' })
      .format(new Date(2000, 0, 1, p[0] || 0, p[1] || 0));
  } catch (e) { return hm; }
}

/* ---------------- text helpers ---------------- */
function norm(s) {
  return String(s == null ? '' : s).toLowerCase()
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim();
}

/* ---------------- lookups ---------------- */
const findSurgery = (id) => db.surgeries.find((s) => s.id === id && !s.deleted);
const visibleSurgeries = () => db.surgeries.filter((s) => !s.deleted && !isEmptySurgery(s));
const findItem = (id) => db.items.find((i) => i.id === id);
const activeItems = () => db.items.filter((i) => !i.archived);

function itemLabel(itemId, variantId) {
  const it = findItem(itemId);
  if (!it) return 'عنصر محذوف';
  const v = variantId ? it.variants.find((x) => x.id === variantId) : null;
  return v ? it.name + ' — ' + v.name : it.name;
}
function qtyOf(s, itemId, variantId) {
  const c = s.consumed.find((x) => x.itemId === itemId && (x.variantId || null) === (variantId || null));
  return c ? c.qty : 0;
}
function itemQty(s, itemId) {
  return s.consumed.filter((x) => x.itemId === itemId).reduce((a, b) => a + b.qty, 0);
}
function totalPieces(s) { return s.consumed.reduce((a, b) => a + b.qty, 0); }
function distinctItems(s) { return s.consumed.filter((x) => x.qty > 0).length; }

function addQty(s, itemId, variantId, delta) {
  const vid = variantId || null;
  let c = s.consumed.find((x) => x.itemId === itemId && (x.variantId || null) === vid);
  if (!c) {
    if (delta <= 0) return;
    c = { itemId, variantId: vid, qty: 0 };
    s.consumed.push(c);
  }
  c.qty = Math.max(0, c.qty + delta);
  if (c.qty === 0) s.consumed = s.consumed.filter((x) => x !== c);
  s.updatedAt = Date.now();
  save();
  pushSurgery(s);
}

function arPlural(n, one, two, few, many) {
  const abs = Math.abs(n);
  if (abs === 1) return one;
  if (abs === 2) return two;
  const v = abs % 100;
  if (v >= 3 && v <= 10) return few;
  return many;
}
function itemsLabel(n) { return arPlural(n, 'صنف واحد', 'صنفان', n + ' أصناف', n + ' صنفًا'); }
function piecesLabel(n) { return arPlural(n, 'قطعة واحدة', 'قطعتان', n + ' قطع', n + ' قطعة'); }

function isEmptySurgery(s) {
  return !s.patientName.trim() && !String(s.age || '').trim() && !s.injuryType.trim() &&
    !s.surgeryType.trim() && s.surgeons.length === 0 && s.nurses.length === 0 &&
    s.consumed.length === 0;
}

function rememberName(kind, name) {
  const n = String(name || '').trim();
  if (!n) return;
  const list = db[kind];
  if (!list.some((x) => norm(x) === norm(n))) { list.push(n); pushPeople(); }
}

/* ============================================================
   CLOUD SYNC
   ============================================================ */
const pushTimers = new Map();
const MIGRATED_KEY = 'otlog.migrated.v1';

function cloudSurgery(s) {
  return {
    id: s.id,
    patientName: s.patientName || '',
    age: s.age === '' || s.age == null ? '' : Number(s.age),
    injuryType: s.injuryType || '',
    surgeryType: s.surgeryType || '',
    surgeons: s.surgeons || [],
    nurses: s.nurses || [],
    date: s.date || '',
    time: s.time || '',
    consumed: (s.consumed || []).map((c) => ({ itemId: c.itemId, variantId: c.variantId || null, qty: c.qty })),
    createdAt: s.createdAt || Date.now(),
    updatedAt: s.updatedAt || Date.now(),
    deleted: !!s.deleted
  };
}

function cloudItem(it) {
  return {
    id: it.id,
    name: it.name || '',
    category: it.category || '',
    unit: it.unit || '',
    hasVariants: !!it.hasVariants,
    variants: (it.variants || []).map((v) => ({ id: v.id, name: v.name })),
    archived: !!it.archived,
    deleted: !!it.deleted,
    updatedAt: it.updatedAt || Date.now()
  };
}

function clinicRef() { return fbDb.collection('clinics').doc(CLINIC); }

function syncLabel() {
  if (syncState === 'nofb') return 'المزامنة غير متاحة في هذا المتصفح.';
  if (!syncUser) return 'لم يتم الدخول.';
  if (navigator.onLine === false) return 'بدون اتصال — كل ما تسجله محفوظ على الجهاز وسيُرفع تلقائيًا عند عودة الشبكة.';
  if (syncState === 'error') return 'تعذّر الوصول للسحابة الآن — البيانات محفوظة على الجهاز وسيُعاد المحاولة تلقائيًا.';
  return 'البيانات محفوظة على هذا الجهاز وعلى السحابة ✓';
}

function onSyncErr(e) {
  console.warn('sync', e && e.code, e && e.message);
  if (e && (e.code === 'permission-denied' || e.code === 'unavailable')) {
    syncState = 'error';
    if (parseRoute().view === 'library') render();
  }
}

function pushSurgery(s) {
  if (!syncUser || !fbDb) return;
  if (isEmptySurgery(s) && !s.deleted) return;
  const key = 'surgery:' + s.id;
  clearTimeout(pushTimers.get(key));
  pushTimers.set(key, setTimeout(() => {
    pushTimers.delete(key);
    clinicRef().collection('surgeries').doc(s.id).set(cloudSurgery(s)).catch(onSyncErr);
  }, 450));
}

function pushItem(it) {
  if (!syncUser || !fbDb) return;
  const key = 'item:' + it.id;
  clearTimeout(pushTimers.get(key));
  pushTimers.set(key, setTimeout(() => {
    pushTimers.delete(key);
    clinicRef().collection('items').doc(it.id).set(cloudItem(it)).catch(onSyncErr);
  }, 450));
}

let peopleTimer = null;
function pushPeople() {
  if (!syncUser || !fbDb) return;
  clearTimeout(peopleTimer);
  peopleTimer = setTimeout(() => {
    clinicRef().collection('meta').doc('people')
      .set({ surgeons: db.surgeons, nurses: db.nurses, updatedAt: Date.now() }, { merge: true })
      .catch(onSyncErr);
  }, 450);
}

function softRender() {
  const a = document.activeElement;
  if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
  render();
}

function applySurgeryChanges(snap) {
  let changed = false;
  snap.docChanges().forEach((ch) => {
    const id = ch.doc.id;
    const d = ch.doc.data() || {};
    const idx = db.surgeries.findIndex((x) => x.id === id);
    if (ch.type === 'removed' || d.deleted) {
      if (idx >= 0) { db.surgeries.splice(idx, 1); changed = true; }
      return;
    }
    if (idx < 0) { db.surgeries.push(d); changed = true; }
    else if ((d.updatedAt || 0) > (db.surgeries[idx].updatedAt || 0)) {
      Object.assign(db.surgeries[idx], d);
      changed = true;
    }
  });
  if (changed) { flush(); softRender(); }
}

function applyItemChanges(snap) {
  let changed = false;
  snap.docChanges().forEach((ch) => {
    const id = ch.doc.id;
    const d = ch.doc.data() || {};
    const idx = db.items.findIndex((x) => x.id === id);
    if (ch.type === 'removed' || d.deleted) {
      if (idx >= 0) { db.items.splice(idx, 1); changed = true; }
      return;
    }
    if (idx < 0) { db.items.push(d); changed = true; }
    else if ((d.updatedAt || 0) > (db.items[idx].updatedAt || 0)) {
      Object.assign(db.items[idx], d);
      changed = true;
    }
  });
  if (changed) { flush(); softRender(); }
}

function applyPeople(snap) {
  const d = snap.data() || {};
  const union = (a, b) => {
    const out = (a || []).slice();
    (b || []).forEach((n) => { if (!out.some((x) => norm(x) === norm(n))) out.push(n); });
    return out;
  };
  const sg = union(db.surgeons, d.surgeons);
  const ns = union(db.nurses, d.nurses);
  if (sg.length !== db.surgeons.length || ns.length !== db.nurses.length) {
    db.surgeons = sg;
    db.nurses = ns;
    flush();
    softRender();
  }
}

function stopSync() {
  unsubs.forEach((u) => { try { u(); } catch (e) {} });
  unsubs = [];
}

async function migrateLocal() {
  if (!syncUser || !fbDb) return;
  if (localStorage.getItem(MIGRATED_KEY)) return;
  try {
    const c = clinicRef();
    const [sSnap, iSnap] = await Promise.all([c.collection('surgeries').get(), c.collection('items').get()]);
    const remoteS = new Map(sSnap.docs.map((d) => [d.id, d.data()]));
    const remoteI = new Map(iSnap.docs.map((d) => [d.id, d.data()]));
    const batch = fbDb.batch();
    let n = 0;
    db.surgeries.forEach((s) => {
      if (isEmptySurgery(s)) return;
      const r = remoteS.get(s.id);
      if (!r || (s.updatedAt || 0) > (r.updatedAt || 0)) {
        batch.set(c.collection('surgeries').doc(s.id), cloudSurgery(s));
        n++;
      }
    });
    db.items.forEach((it) => {
      const r = remoteI.get(it.id);
      if (!r || (it.updatedAt || 0) > (r.updatedAt || 0)) {
        batch.set(c.collection('items').doc(it.id), cloudItem(it));
        n++;
      }
    });
    batch.set(c.collection('meta').doc('people'),
      { surgeons: db.surgeons, nurses: db.nurses, updatedAt: Date.now() }, { merge: true });
    await batch.commit();
    localStorage.setItem(MIGRATED_KEY, String(Date.now()));
    console.info('migrated records:', n);
  } catch (e) { onSyncErr(e); }
}

async function startSync() {
  if (!syncUser || !fbDb) return;
  try { await persistReady; } catch (e) {}
  stopSync();
  const c = clinicRef();
  unsubs.push(c.collection('surgeries').onSnapshot(applySurgeryChanges, onSyncErr));
  unsubs.push(c.collection('items').onSnapshot(applyItemChanges, onSyncErr));
  unsubs.push(c.collection('meta').doc('people').onSnapshot(applyPeople, onSyncErr));
  await migrateLocal();
  syncState = 'live';
  softRender();
}

function initFirebase() {
  if (!window.firebase) { syncState = 'nofb'; return; }
  try {
    firebase.initializeApp(FB_CONFIG);
    fbAuth = firebase.auth();
    fbAuth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(() => {});
    fbDb = firebase.firestore();
    persistReady = fbDb.enablePersistence({ synchronizeTabs: true }).catch((e) => {
      console.warn('persistence', e && e.code);
    });
    fbAuth.onAuthStateChanged((u) => {
      syncUser = u || null;
      if (u) { syncState = 'live'; startSync(); }
      else { syncState = 'off'; stopSync(); }
      render();
    });
  } catch (e) {
    console.warn('firebase init', e);
    syncState = 'nofb';
  }
}

async function signInWithCode(code) {
  const clean = String(code || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!clean) { gateError('اكتب كود الدخول'); return; }
  if (!fbAuth) { gateError('المزامنة غير متاحة في هذا المتصفح.'); return; }
  gateBusy = true;
  renderGateMessage();
  try {
    await fbAuth.signInWithEmailAndPassword(SHARED_EMAIL, clean);
  } catch (e) {
    const c = (e && e.code) || '';
    let msg = 'تعذّر الدخول. تحقق من الكود وحاول مرة أخرى.';
    if (/wrong-password|invalid-credential|invalid-login|user-not-found/.test(c)) msg = 'الكود غير صحيح.';
    else if (/network-request-failed|unavailable/.test(c)) msg = 'تحتاج اتصالًا بالإنترنت في أول مرة فقط.';
    else if (/too-many-requests/.test(c)) msg = 'محاولات كثيرة. انتظر دقيقة ثم حاول.';
    gateError(msg);
  }
}

function gateError(msg) {
  gateBusy = false;
  const el = document.getElementById('gateErr');
  if (el) el.textContent = msg;
  renderGateMessage();
}

function renderGateMessage() {
  const btn = document.getElementById('gateBtn');
  if (btn) {
    btn.disabled = gateBusy;
    btn.textContent = gateBusy ? 'جارٍ الدخول…' : 'دخول';
  }
}

function viewGate() {
  return `
  <main class="gate">
    <div class="gate-card">
      <div class="gate-logo">${ICON.cross}</div>
      <h1>سجل العمليات</h1>
      <p class="gate-sub">اكتب كود الدخول مرة واحدة على هذا الجهاز. بعدها يفتح التطبيق مباشرة ويعمل بدون إنترنت.</p>
      <label class="field"><span>كود الدخول</span>
        <input id="gateCode" type="text" inputmode="text" autocomplete="off" autocapitalize="characters"
          spellcheck="false" placeholder="— — —" dir="ltr" style="text-align:center;letter-spacing:.08em">
      </label>
      <button class="btn btn-primary btn-lg btn-block" id="gateBtn" data-act="sign-in">دخول</button>
      <p class="gate-err" id="gateErr" role="alert"></p>
      <p class="muted small" style="text-align:center">يحتاج إنترنت في أول مرة فقط.</p>
    </div>
  </main>`;
}

/* ---------------- ui state ---------------- */
const app = document.getElementById('app');
const sheetRoot = document.getElementById('sheet-root');

const ui = {
  homeQuery: '',
  gridQuery: '',
  gridCat: 'all',
  histType: '',
  histSurgeon: '',
  histMonth: '',
  histQuery: '',
  libTab: 'items'
};

let currentSurgeryId = null;
let sheet = { mode: null, item: null, isNew: false, pick: null };
let deferredPrompt = null;

/* ---------------- routing ---------------- */
function parseRoute() {
  const raw = (location.hash || '').replace(/^#\/?/, '');
  const p = raw.split('/').filter(Boolean);
  if (p[0] === 'surgery' && p[1]) return { view: 'surgery', id: p[1], sub: p[2] || '' };
  if (p[0] === 'history') return { view: 'history' };
  if (p[0] === 'library') return { view: 'library' };
  return { view: 'home' };
}
function go(hash) {
  if (location.hash === hash) { render(); }
  else location.hash = hash;
}

/* ---------------- toast ---------------- */
let toastEl = null, toastTimer = null;
function toast(msg) {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'toast';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = msg;
  requestAnimationFrame(() => toastEl.classList.add('show'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

/* ---------------- icons ---------------- */
const ICON = {
  back: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/></svg>',
  history: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>',
  library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="4" width="7" height="7" rx="1.6"/><rect x="13.5" y="4" width="7" height="7" rx="1.6"/><rect x="3.5" y="13" width="7" height="7" rx="1.6"/><rect x="13.5" y="13" width="7" height="7" rx="1.6"/></svg>',
  plus: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  cross: '<svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M12 4v16M4 12h16"/></svg>',
  print: '<svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M7 9V4h10v5"/><rect x="3.5" y="9" width="17" height="7" rx="2"/><path d="M7 14h10v6H7z"/></svg>'
};

/* ---------------- render root ---------------- */
function render() {
  const r = parseRoute();

  if (currentSurgeryId && !(r.view === 'surgery' && r.id === currentSurgeryId)) {
    const s = findSurgery(currentSurgeryId);
    if (s && isEmptySurgery(s)) {
      db.surgeries = db.surgeries.filter((x) => x.id !== s.id);
      flush();
    }
    currentSurgeryId = null;
  }

  if (!syncUser) {
    app.className = 'no-nav';
    app.innerHTML = viewGate();
    renderGateMessage();
    return;
  }

  let html = '';
  let nav = true;
  if (r.view === 'surgery') {
    html = r.sub === 'items' ? viewItems(r.id) : viewSurgery(r.id);
    nav = false;
  } else if (r.view === 'history') {
    html = viewHistory();
  } else if (r.view === 'library') {
    html = viewLibrary();
  } else {
    html = viewHome();
  }

  app.className = nav ? '' : 'no-nav';
  app.innerHTML = html + (nav ? bottomNav(r.view) : '');
  window.scrollTo(0, 0);
}

function bottomNav(active) {
  const tab = (key, label, icon, hash) =>
    `<button class="nav-item ${active === key ? 'on' : ''}" data-act="go" data-hash="${hash}">
       ${icon}<span>${label}</span>
     </button>`;
  return `<nav class="nav">
    ${tab('home', 'الرئيسية', ICON.home, '#/home')}
    ${tab('history', 'السجل', ICON.history, '#/history')}
    ${tab('library', 'المكتبة', ICON.library, '#/library')}
  </nav>`;
}

/* ============================================================
   HOME
   ============================================================ */
function surgeryRow(s) {
  const surgeons = s.surgeons.length ? ' · ' + s.surgeons.join('، ') : '';
  return `<button class="row" data-act="open-surgery" data-id="${s.id}">
    <div class="row-main">
      <div class="row-title">${esc(s.patientName) || 'بدون اسم'}</div>
      <div class="row-sub">${esc(s.surgeryType) || 'بدون نوع عملية'}</div>
      <div class="row-meta">${weekdayOf(s.date)} ${dateLabel(s.date)}${s.time ? ' · ' + timeLabel(s.time) : ''}${esc(surgeons)}</div>
    </div>
    <span class="pill">${totalPieces(s)}</span>
  </button>`;
}

function homeListHTML() {
  const q = norm(ui.homeQuery);
  let list = visibleSurgeries();
  if (q) {
    list = list.filter((s) =>
      norm(s.patientName).includes(q) || norm(s.surgeryType).includes(q) ||
      norm(s.injuryType).includes(q) || s.surgeons.some((n) => norm(n).includes(q)) ||
      s.nurses.some((n) => norm(n).includes(q))
    );
  }
  list.sort((a, b) => (b.date + ' ' + b.time).localeCompare(a.date + ' ' + a.time));
  if (!list.length) {
    return `<div class="empty">${q ? 'لا توجد نتائج مطابقة' : 'لا توجد عمليات مسجلة بعد.<br>اضغط «عملية جديدة» لتسجيل أول عملية.'}</div>`;
  }
  return list.map(surgeryRow).join('');
}

function viewHome() {
  const count = visibleSurgeries().length;
  return `
  <header class="topbar">
    <div class="topbar-in">
      <div class="grow">
        <h1 class="app-title">سجل العمليات</h1>
        <p class="app-sub">${count ? count + ' عملية مسجلة' : 'ابدأ بتسجيل أول عملية'}</p>
      </div>
    </div>
  </header>
  <main class="pad">
    <button class="btn btn-primary btn-xl" data-act="new-surgery">${ICON.plus} عملية جديدة</button>
    <div class="search" style="margin-top:14px">
      <input id="homeSearch" type="search" inputmode="search" placeholder="ابحث باسم المريض أو نوع العملية" value="${esc(ui.homeQuery)}" aria-label="بحث">
    </div>
    <h2 class="sec-title">آخر العمليات</h2>
    <div class="list" id="homeList">${homeListHTML()}</div>
  </main>`;
}

/* ============================================================
   SURGERY FORM
   ============================================================ */
function uniqueValues(field) {
  const seen = new Map();
  db.surgeries.forEach((s) => {
    const v = String(s[field] || '').trim();
    if (v) seen.set(norm(v), v);
  });
  return Array.from(seen.values()).slice(-8).reverse();
}

function suggestChips(field) {
  const vals = uniqueValues(field);
  if (!vals.length) return '';
  return `<div class="chips" style="margin-top:-6px;margin-bottom:14px">
    ${vals.map((v) => `<button class="chip" data-act="pick-suggest" data-field="${field}" data-val="${esc(v)}">${esc(v)}</button>`).join('')}
  </div>`;
}

function peopleCard(kind, s) {
  const title = kind === 'surgeons' ? 'الأطباء' : 'التمريض';
  const names = s[kind];
  return `<section class="card">
    <div class="card-head">
      <h2>${title}</h2>
      <button class="btn btn-sm" data-act="open-people" data-kind="${kind}">+ إضافة</button>
    </div>
    ${names.length
      ? `<div class="chips">${names.map((n) => `<button class="chip chip-ro" data-act="unpick-person" data-kind="${kind}" data-name="${esc(n)}">${esc(n)} <span class="chip-x">×</span></button>`).join('')}</div>`
      : `<p class="muted small" style="margin:0">لم يُضف أحد بعد. اضغط «إضافة» لاختيار اسم أو كتابة اسم جديد.</p>`}
  </section>`;
}

function consumedCard(s) {
  const rows = s.consumed.filter((c) => c.qty > 0);
  return `<section class="card">
    <div class="card-head">
      <h2>المستهلكات</h2>
      <span class="pill ${rows.length ? '' : 'pill-plain'}">${totalPieces(s)}</span>
    </div>
    ${rows.length
      ? `<ul class="mini-list">${rows.map((c) => `<li><span>${esc(itemLabel(c.itemId, c.variantId))}</span><b>${c.qty}</b></li>`).join('')}</ul>`
      : `<p class="muted small" style="margin:0 0 12px">لم يُسجَّل أي صنف بعد.</p>`}
    <button class="btn btn-primary btn-lg btn-block" style="margin-top:${rows.length ? '12px' : '0'}" data-act="open-items">
      ${rows.length ? 'تعديل المستهلكات' : 'تسجيل المستهلكات'}
    </button>
  </section>`;
}

function viewSurgery(id) {
  const s = findSurgery(id);
  if (!s) {
    return `<main class="pad"><div class="empty">هذه العملية غير موجودة.</div>
      <button class="btn btn-block" style="margin-top:12px" data-act="go" data-hash="#/home">الرئيسية</button></main>`;
  }
  currentSurgeryId = id;
  return `
  <header class="topbar">
    <div class="topbar-in">
      <button class="icon-btn" data-act="go" data-hash="#/home" aria-label="رجوع">${ICON.back}</button>
      <div class="grow">
        <h1 class="app-title" id="surgeryTitle">${esc(s.patientName) || 'عملية جديدة'}</h1>
        <p class="app-sub">يُحفظ تلقائيًا</p>
      </div>
    </div>
  </header>
  <main class="pad">
    <section class="card">
      <label class="field"><span>اسم المريض</span>
        <input type="text" data-bind="patientName" value="${esc(s.patientName)}" placeholder="مثال: محمد علي" autocomplete="off">
      </label>
      <label class="field"><span>السن</span>
        <input type="number" inputmode="numeric" min="0" max="130" data-bind="age" value="${s.age === 0 || s.age ? esc(s.age) : ''}" placeholder="45">
      </label>
      <label class="field"><span>نوع الإصابة</span>
        <input type="text" data-bind="injuryType" value="${esc(s.injuryType)}" placeholder="مثال: كسر في الساق" autocomplete="off">
      </label>
      ${suggestChips('injuryType')}
      <label class="field"><span>نوع العملية</span>
        <input type="text" data-bind="surgeryType" value="${esc(s.surgeryType)}" placeholder="مثال: تثبيت كسر" autocomplete="off">
      </label>
      ${suggestChips('surgeryType')}
      <div class="row2">
        <label class="field"><span>التاريخ</span>
          <input type="date" data-bind="date" value="${esc(s.date)}">
        </label>
        <label class="field"><span>الوقت</span>
          <input type="time" data-bind="time" value="${esc(s.time)}">
        </label>
      </div>
      <p class="hint">${weekdayOf(s.date)}</p>
    </section>

    ${peopleCard('surgeons', s)}
    ${peopleCard('nurses', s)}
    ${consumedCard(s)}

    <button class="btn btn-lg btn-block" style="margin-bottom:10px" data-act="print">${ICON.print} طباعة / PDF</button>
    <button class="btn btn-lg btn-block" style="margin-bottom:12px" data-act="finish-surgery">إنهاء والعودة للرئيسية</button>
    <button class="btn btn-block btn-danger" style="margin-bottom:28px" data-act="delete-surgery">حذف العملية</button>
  </main>`;
}

/* ============================================================
   CONSUMABLES GRID
   ============================================================ */
function gridHTML() {
  const s = findSurgery(currentSurgeryId);
  if (!s) return '';
  const q = norm(ui.gridQuery);
  let items = activeItems();
  if (ui.gridCat !== 'all') items = items.filter((i) => i.category === ui.gridCat);
  if (q) items = items.filter((i) => norm(i.name).includes(q) || norm(i.category).includes(q));

  if (!items.length) {
    return `<div class="empty">لا يوجد صنف مطابق.<br>أضِفه من المكتبة ثم عد إلى هنا.
      <div style="margin-top:14px"><button class="btn" data-act="go" data-hash="#/library">فتح المكتبة</button></div></div>`;
  }

  return items.map((it) => {
    const qty = itemQty(s, it.id);
    const sub = it.hasVariants
      ? (it.unit ? esc(it.unit) + ' · ' : '') + it.variants.map((v) => v.name).join(' / ')
      : esc(it.unit || '');
    return `<div class="tile ${qty ? 'on' : ''}" role="button" tabindex="0"
        data-act="tap-item" data-item="${it.id}"
        aria-label="${esc(it.name)}${qty ? ' — الكمية ' + qty : ''}">
      <span class="tile-name">${esc(it.name)}</span>
      <span class="tile-unit">${sub}</span>
      ${qty ? `<span class="tile-count">${qty}</span>
      <button class="tile-minus" data-act="minus-item" data-item="${it.id}" aria-label="خصم ${esc(it.name)}">−</button>` : ''}
    </div>`;
  }).join('');
}

function catsForGrid() {
  const cats = Array.from(new Set(activeItems().map((i) => i.category).filter(Boolean)));
  return `<div class="chips" style="margin-top:10px">
    <button class="chip ${ui.gridCat === 'all' ? 'on' : ''}" data-act="grid-cat" data-cat="all">الكل</button>
    ${cats.map((c) => `<button class="chip ${ui.gridCat === c ? 'on' : ''}" data-act="grid-cat" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
  </div>`;
}

function viewItems(id) {
  const s = findSurgery(id);
  if (!s) {
    return `<main class="pad"><div class="empty">هذه العملية غير موجودة.</div>
      <button class="btn btn-block" style="margin-top:12px" data-act="go" data-hash="#/home">الرئيسية</button></main>`;
  }
  currentSurgeryId = id;
  return `
  <header class="topbar">
    <div class="topbar-in">
      <button class="icon-btn" data-act="back-to-surgery" aria-label="رجوع">${ICON.back}</button>
      <div class="grow">
        <h1 class="app-title">المستهلكات</h1>
        <p class="app-sub">${esc(s.patientName) || 'بدون اسم'}</p>
      </div>
      <span class="pill" id="gridTotal">${totalPieces(s)}</span>
    </div>
  </header>
  <main class="pad" style="padding-bottom:120px">
    <div class="search">
      <input id="gridSearch" type="search" inputmode="search" placeholder="ابحث عن صنف" value="${esc(ui.gridQuery)}" aria-label="بحث في الأصناف">
    </div>
    ${catsForGrid()}
    <div class="grid" id="grid">${gridHTML()}</div>
  </main>
  <div class="actionbar">
    <button class="btn btn-primary btn-lg" data-act="back-to-surgery">تم · ${piecesLabel(totalPieces(s))}</button>
  </div>`;
}

function refreshItemUI(itemId) {
  const s = findSurgery(currentSurgeryId);
  if (!s) return;
  const tiles = document.querySelectorAll('.tile[data-item="' + itemId + '"]');
  const it = findItem(itemId);
  const qty = itemQty(s, itemId);

  tiles.forEach((tile) => {
    tile.classList.toggle('on', qty > 0);
    let badge = tile.querySelector('.tile-count');
    let minus = tile.querySelector('.tile-minus');
    if (qty > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'tile-count';
        tile.appendChild(badge);
      }
      badge.textContent = qty;
      if (!minus) {
        minus = document.createElement('button');
        minus.className = 'tile-minus';
        minus.dataset.act = 'minus-item';
        minus.dataset.item = itemId;
        minus.setAttribute('aria-label', 'خصم ' + (it ? it.name : ''));
        minus.textContent = '−';
        tile.appendChild(minus);
      }
    } else {
      if (badge) badge.remove();
      if (minus) minus.remove();
    }
  });

  const total = document.getElementById('gridTotal');
  if (total) total.textContent = totalPieces(s);
  const bar = document.querySelector('.actionbar .btn');
  if (bar) bar.textContent = 'تم · ' + piecesLabel(totalPieces(s));
}

/* ============================================================
   HISTORY
   ============================================================ */
function historyList() {
  let list = visibleSurgeries();
  if (ui.histType) list = list.filter((s) => norm(s.surgeryType) === norm(ui.histType));
  if (ui.histSurgeon) list = list.filter((s) => s.surgeons.some((n) => norm(n) === norm(ui.histSurgeon)));
  if (ui.histMonth) list = list.filter((s) => monthKey(s.date) === ui.histMonth);
  if (ui.histQuery) {
    const q = norm(ui.histQuery);
    list = list.filter((s) => norm(s.patientName).includes(q) || norm(s.surgeryType).includes(q) ||
      norm(s.injuryType).includes(q) || s.surgeons.some((n) => norm(n).includes(q)) ||
      s.nurses.some((n) => norm(n).includes(q)));
  }

  list.sort((a, b) => (b.date + ' ' + b.time).localeCompare(a.date + ' ' + a.time));

  if (!list.length) {
    return `<div class="empty">لا توجد عمليات مطابقة.</div>`;
  }

  const dayCounts = {};
  list.forEach((s) => { dayCounts[s.date] = (dayCounts[s.date] || 0) + 1; });

  const dayHead = (d) => `<div class="day-head">
      <div class="day-info">
        <span class="day-name">${weekdayOf(d)}</span>
        <span class="day-date">${dateLabel(d)}</span>
      </div>
      <span class="pill pill-plain">${dayCounts[d]}</span>
      <button class="btn btn-sm" data-act="print-day" data-date="${d}">طباعة اليوم</button>
    </div>`;

  let out = '';
  let lastMonth = null;
  let lastDay = null;
  list.forEach((s) => {
    const mk = monthKey(s.date);
    if (mk !== lastMonth) {
      out += `<div class="month-head">${monthLabel(mk)}</div>`;
      lastMonth = mk;
      lastDay = null;
    }
    if (s.date !== lastDay) {
      lastDay = s.date;
      out += dayHead(s.date);
    }
    out += surgeryRow(s);
  });
  return out;
}

function viewHistory() {
  const types = Array.from(new Set(db.surgeries.map((s) => String(s.surgeryType || '').trim()).filter(Boolean)));
  const surgeons = Array.from(new Set(db.surgeries.flatMap((s) => s.surgeons)));
  const months = Array.from(new Set(db.surgeries.map((s) => monthKey(s.date)).filter(Boolean)))
    .sort().reverse();
  const hasFilter = ui.histType || ui.histSurgeon || ui.histMonth;

  return `
  <header class="topbar">
    <div class="topbar-in">
      <div class="grow">
        <h1 class="app-title">السجل</h1>
        <p class="app-sub">كل العمليات · مرتّبة من الأحدث</p>
      </div>
    </div>
  </header>
  <main class="pad">
    <div class="search" style="margin-bottom:12px">
      <input id="histSearch" type="search" inputmode="search" placeholder="ابحث باسم المريض أو الطبيب" value="${esc(ui.histQuery)}" aria-label="بحث في السجل">
    </div>
    <div class="row2" style="flex-wrap:wrap">
      <label class="field" style="flex:1 1 100%"><span>نوع العملية</span>
        <select data-filter="histType">
          <option value="">كل الأنواع</option>
          ${types.map((t) => `<option value="${esc(t)}" ${norm(t) === norm(ui.histType) ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
      </label>
      <label class="field" style="flex:1 1 100%"><span>الطبيب</span>
        <select data-filter="histSurgeon">
          <option value="">كل الأطباء</option>
          ${surgeons.map((t) => `<option value="${esc(t)}" ${norm(t) === norm(ui.histSurgeon) ? 'selected' : ''}>${esc(t)}</option>`).join('')}
        </select>
      </label>
      <label class="field" style="flex:1 1 100%"><span>الشهر</span>
        <select data-filter="histMonth">
          <option value="">كل الشهور</option>
          ${months.map((m) => `<option value="${m}" ${m === ui.histMonth ? 'selected' : ''}>${monthLabel(m)}</option>`).join('')}
        </select>
      </label>
    </div>
    ${hasFilter || ui.histQuery ? `<button class="chip" data-act="clear-filters" style="min-height:40px">إزالة الفلاتر <span class="chip-x">×</span></button>` : ''}
    <div class="list" style="margin-top:12px" id="histList">${historyList()}</div>
  </main>`;
}

/* ============================================================
   LIBRARY
   ============================================================ */
function libItemsHTML() {
  const items = db.items.slice().sort((a, b) => {
    if (a.archived !== b.archived) return a.archived ? 1 : -1;
    return (a.category || '').localeCompare(b.category || '') || a.name.localeCompare(b.name);
  });
  if (!items.length) return `<div class="empty">لا توجد أصناف. اضغط «صنف جديد».</div>`;
  return items.map((it) => `
    <button class="row" data-act="edit-item" data-id="${it.id}">
      <div class="row-main">
        <div class="row-title">${esc(it.name)} ${it.archived ? '<span class="pill pill-plain" style="height:22px;font-size:11px">مؤرشف</span>' : ''}</div>
        <div class="row-sub">${esc(it.category)}${it.unit ? ' · ' + esc(it.unit) : ''}</div>
        ${it.hasVariants ? `<div class="row-meta">الأنواع: ${it.variants.map((v) => esc(v.name)).join(' / ')}</div>` : ''}
      </div>
      <span class="muted">›</span>
    </button>`).join('');
}

function libPeopleHTML(kind) {
  const list = db[kind];
  return `
    <div class="card">
      <div class="row2" style="align-items:flex-end">
        <label class="field" style="flex:1;margin-bottom:0"><span>إضافة اسم</span>
          <input type="text" id="newName" placeholder="${kind === 'surgeons' ? 'اسم الطبيب' : 'اسم الممرض/ة'}" autocomplete="off">
        </label>
        <button class="btn btn-primary" style="flex:none" data-act="add-name" data-kind="${kind}">إضافة</button>
      </div>
    </div>
    ${list.length ? `<div class="list">${list.map((n) => `
      <div class="row">
        <div class="row-main"><div class="row-title">${esc(n)}</div></div>
        <button class="btn btn-sm btn-danger" data-act="del-name" data-kind="${kind}" data-name="${esc(n)}">حذف</button>
      </div>`).join('')}</div>`
      : `<div class="empty">لا توجد أسماء بعد.</div>`}`;
}

function viewLibrary() {
  const tab = ui.libTab;
  return `
  <header class="topbar">
    <div class="topbar-in">
      <div class="grow">
        <h1 class="app-title">المكتبة</h1>
        <p class="app-sub">الأصناف والأطباء والتمريض</p>
      </div>
      ${tab === 'items' ? `<button class="btn btn-sm btn-primary" data-act="new-item">+ صنف</button>` : ''}
    </div>
  </header>
  <main class="pad">
    <div class="seg">
      <button class="${tab === 'items' ? 'on' : ''}" data-act="lib-tab" data-tab="items">الأصناف</button>
      <button class="${tab === 'surgeons' ? 'on' : ''}" data-act="lib-tab" data-tab="surgeons">الأطباء</button>
      <button class="${tab === 'nurses' ? 'on' : ''}" data-act="lib-tab" data-tab="nurses">التمريض</button>
    </div>

    ${tab === 'items' ? `<div class="list">${libItemsHTML()}</div>` : libPeopleHTML(tab)}

    <h2 class="sec-title">الحساب والمزامنة</h2>
    <div class="card">
      <p class="small" style="margin:0 0 12px" id="syncLine">${syncLabel()}</p>
      <p class="muted small" style="margin:0 0 12px">البيانات تُرفع تلقائيًا إلى حسابكما المشترك، وتظهر على أي جهاز بعد كتابة كود الدخول مرة واحدة.</p>
      <button class="btn btn-block" style="margin-bottom:10px" data-act="open-code">تغيير كود الدخول</button>
      <button class="btn btn-block" data-act="sign-out">تسجيل الخروج من هذا الجهاز</button>
    </div>

    <h2 class="sec-title">النسخ الاحتياطي</h2>
    <div class="card">
      <p class="muted small" style="margin:0 0 12px">البيانات محفوظة على هذا الجهاز فقط. صدّر ملفًا لنقلها لجهاز آخر أو للاحتفاظ بنسخة.</p>
      <button class="btn btn-block" style="margin-bottom:10px" data-act="export">تصدير نسخة (JSON)</button>
      <button class="btn btn-block" data-act="import">استيراد نسخة</button>
      <input type="file" id="importFile" accept="application/json,.json" class="sr-only">
    </div>
    ${deferredPrompt ? `<button class="btn btn-primary btn-block" style="margin-bottom:16px" data-act="install">تثبيت التطبيق على الشاشة الرئيسية</button>` : ''}
  </main>`;
}

/* ============================================================
   SHEETS
   ============================================================ */
function openSheet(html) {
  sheetRoot.innerHTML = `<div class="sheet-bg"><div class="sheet" role="dialog" aria-modal="true">
    <div class="sheet-grip"></div>${html}</div></div>`;
}
function closeSheet() {
  const wasPeople = sheet.mode === 'people';
  sheetRoot.innerHTML = '';
  sheet = { mode: null, item: null, isNew: false, pick: null };
  if (wasPeople) render();
}

function openPeopleSheet(kind) {
  const s = findSurgery(currentSurgeryId);
  if (!s) return;
  sheet.mode = 'people';
  sheet.pick = { kind };
  const selected = s[kind];
  const known = db[kind];
  openSheet(`
    <div class="sheet-head">
      <h3>${kind === 'surgeons' ? 'الأطباء' : 'التمريض'}</h3>
      <button class="btn btn-sm" data-act="close-sheet">تم</button>
    </div>
    ${known.length ? `<div class="chips" style="margin-bottom:14px">
      ${known.map((n) => `<button class="chip ${selected.some((x) => norm(x) === norm(n)) ? 'on' : ''}"
        data-act="toggle-person" data-kind="${kind}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}
    </div>` : `<p class="muted small">لا توجد أسماء محفوظة. اكتب اسمًا جديدًا بالأسفل.</p>`}
    <div class="row2" style="align-items:flex-end;margin-top:8px">
      <label class="field" style="flex:1;margin-bottom:0"><span>اسم جديد</span>
        <input type="text" id="pickNewName" placeholder="اكتب الاسم" autocomplete="off">
      </label>
      <button class="btn btn-primary" style="flex:none" data-act="add-person" data-kind="${kind}">إضافة</button>
    </div>`);
}

function openVariantSheet(itemId) {
  const s = findSurgery(currentSurgeryId);
  const it = findItem(itemId);
  if (!s || !it) return;
  sheet.mode = 'variant';
  openSheet(`
    <div class="sheet-head">
      <h3>${esc(it.name)}</h3>
      <button class="btn btn-sm" data-act="close-sheet">تم</button>
    </div>
    <p class="muted small" style="margin:0 0 12px">اختر النوع، كل ضغطة تضيف واحدًا.</p>
    <div id="variantList">
      ${it.variants.map((v) => {
        const q = qtyOf(s, it.id, v.id);
        return `<div class="variant-row">
          <button class="btn btn-primary" data-act="tap-item" data-item="${it.id}" data-variant="${v.id}">
            <span>${esc(v.name)}</span><span>+</span>
          </button>
          <span class="variant-count" data-vcount="${v.id}">${q}</span>
          <button class="btn btn-icon" data-act="minus-item" data-item="${it.id}" data-variant="${v.id}"
            ${q ? '' : 'disabled'} aria-label="خصم ${esc(v.name)}">−</button>
        </div>`;
      }).join('')}
    </div>`);
}

function refreshVariantSheet(itemId) {
  const s = findSurgery(currentSurgeryId);
  const it = findItem(itemId);
  if (!s || !it) return;
  it.variants.forEach((v) => {
    const q = qtyOf(s, it.id, v.id);
    const el = document.querySelector('[data-vcount="' + v.id + '"]');
    if (el) el.textContent = q;
    const minus = document.querySelector('.variant-row [data-act="minus-item"][data-variant="' + v.id + '"]');
    if (minus) minus.disabled = !q;
  });
}

function openItemEditor(itemId) {
  const isNew = !itemId;
  const it = isNew
    ? { id: uid('it'), name: '', category: 'مستلزمات معقمة', unit: 'قطعة', hasVariants: false, variants: [], archived: false }
    : JSON.parse(JSON.stringify(findItem(itemId)));
  sheet.mode = 'item';
  sheet.item = it;
  sheet.isNew = isNew;
  renderItemEditor();
}

function renderItemEditor() {
  const it = sheet.item;
  const cats = Array.from(new Set(db.items.map((i) => i.category).filter(Boolean)));
  openSheet(`
    <div class="sheet-head">
      <h3>${sheet.isNew ? 'صنف جديد' : 'تعديل الصنف'}</h3>
      <button class="btn btn-sm" data-act="close-sheet">إغلاق</button>
    </div>
    <label class="field"><span>اسم الصنف</span>
      <input type="text" id="itName" value="${esc(it.name)}" placeholder="مثال: شاش معقم" autocomplete="off">
    </label>
    <label class="field"><span>التصنيف</span>
      <input type="text" id="itCat" value="${esc(it.category)}" list="catList" placeholder="مستلزمات معقمة" autocomplete="off">
      <datalist id="catList">${cats.map((c) => `<option value="${esc(c)}"></option>`).join('')}</datalist>
    </label>
    <label class="field"><span>الوحدة</span>
      <input type="text" id="itUnit" value="${esc(it.unit)}" placeholder="قطعة / زوج / عبوة / كيس" autocomplete="off">
    </label>
    <div class="switch-row">
      <span style="font-weight:600">له أنواع مختلفة</span>
      <button class="switch ${it.hasVariants ? 'on' : ''}" data-act="toggle-variants" aria-label="أنواع"></button>
    </div>
    ${it.hasVariants ? `
      <div class="field"><span>الأنواع</span>
        <div class="variant-editor">
          ${it.variants.map((v, i) => `<div class="variant-edit-row">
            <input type="text" data-vidx="${i}" value="${esc(v.name)}" placeholder="اسم النوع">
            <button class="btn btn-icon btn-danger" data-act="remove-variant" data-idx="${i}" aria-label="حذف النوع">×</button>
          </div>`).join('')}
          <button class="btn btn-sm" data-act="add-variant">+ نوع آخر</button>
        </div>
      </div>` : ''}
    <div style="display:flex;gap:10px;margin-top:16px">
      <button class="btn btn-primary btn-lg" style="flex:1" data-act="save-item">حفظ</button>
      ${sheet.isNew ? '' : `<button class="btn btn-lg btn-danger" data-act="delete-item">${it.archived ? 'استعادة' : 'حذف'}</button>`}
    </div>`);
}

function readItemEditor() {
  const it = sheet.item;
  if (!it) return;
  const n = document.getElementById('itName'); if (n) it.name = n.value;
  const c = document.getElementById('itCat'); if (c) it.category = c.value.trim() || 'مستلزمات معقمة';
  const u = document.getElementById('itUnit'); if (u) it.unit = u.value.trim();
  document.querySelectorAll('[data-vidx]').forEach((inp) => {
    const i = Number(inp.dataset.vidx);
    if (it.variants[i]) it.variants[i].name = inp.value;
  });
}

/* ============================================================
   CHANGE ACCESS CODE
   ============================================================ */
function openCodeSheet() {
  sheet.mode = 'code';
  openSheet(`
    <div class="sheet-head">
      <h3>تغيير كود الدخول</h3>
      <button class="btn btn-sm" data-act="close-sheet">إغلاق</button>
    </div>
    <label class="field"><span>الكود الحالي</span>
      <input id="codeOld" type="text" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="الكود الحالي">
    </label>
    <label class="field"><span>الكود الجديد</span>
      <input id="codeNew" type="text" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="8 أحرف على الأقل">
    </label>
    <label class="field"><span>تأكيد الكود الجديد</span>
      <input id="codeNew2" type="text" dir="ltr" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="أعد كتابته">
    </label>
    <p class="gate-err" id="codeErr" role="alert"></p>
    <button class="btn btn-primary btn-lg btn-block" id="codeBtn" data-act="save-code">حفظ الكود الجديد</button>
    <p class="muted small" style="margin:12px 0 0">الأجهزة التي عليها التطبيق بالفعل تبقى تعمل بدون تغيير. أي جهاز جديد سيحتاج الكود الجديد.</p>`);
}

function codeErr(msg) {
  const el = document.getElementById('codeErr');
  if (el) el.textContent = msg;
  const btn = document.getElementById('codeBtn');
  if (btn) { btn.disabled = false; btn.textContent = 'حفظ الكود الجديد'; }
}

async function saveNewCode() {
  const get = (id) => {
    const el = document.getElementById(id);
    return el ? el.value.trim().toUpperCase().replace(/\s+/g, '') : '';
  };
  const oldCode = get('codeOld');
  const n1 = get('codeNew');
  const n2 = get('codeNew2');

  if (!oldCode) return codeErr('اكتب الكود الحالي.');
  if (n1.length < 8) return codeErr('الكود الجديد يجب أن يكون 8 أحرف أو أرقام على الأقل.');
  if (!/^[A-Z0-9-]+$/.test(n1)) return codeErr('الكود الجديد: حروف إنجليزية وأرقام وشرطات فقط، بدون مسافات.');
  if (n1 !== n2) return codeErr('الكود الجديد وتأكيده غير متطابقين.');
  if (n1 === oldCode) return codeErr('الكود الجديد لا بد أن يختلف عن الحالي.');
  if (!fbAuth || !fbAuth.currentUser) return codeErr('تعذّر الوصول للحساب. أعد تسجيل الدخول.');
  if (navigator.onLine === false) return codeErr('تحتاج اتصالًا بالإنترنت لتغيير الكود.');

  const btn = document.getElementById('codeBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'جارٍ التغيير…'; }
  const errEl = document.getElementById('codeErr');
  if (errEl) errEl.textContent = '';

  const user = fbAuth.currentUser;
  try {
    const cred = firebase.auth.EmailAuthProvider.credential(SHARED_EMAIL, oldCode);
    await user.reauthenticateWithCredential(cred);
  } catch (e) {
    const c = (e && e.code) || '';
    if (/wrong-password|invalid-credential|invalid-login|user-not-found/.test(c)) return codeErr('الكود الحالي غير صحيح.');
    if (/network-request-failed|unavailable/.test(c)) return codeErr('تعذّر الاتصال. تحقق من الشبكة وحاول مرة أخرى.');
    if (/too-many-requests/.test(c)) return codeErr('محاولات كثيرة. انتظر دقيقة ثم حاول.');
    return codeErr('تعذّر التحقق من الكود الحالي. حاول مرة أخرى.');
  }

  try {
    await user.updatePassword(n1);
  } catch (e) {
    const c = (e && e.code) || '';
    if (/requires-recent-login/.test(c)) return codeErr('انتهت صلاحية الجلسة. أغلق التطبيق وافتحه ثم حاول مرة أخرى.');
    if (/weak-password/.test(c)) return codeErr('الكود الجديد ضعيف. استخدم 8 أحرف أو أرقام على الأقل.');
    if (/network-request-failed|unavailable/.test(c)) return codeErr('تعذّر الحفظ. تحقق من الشبكة وحاول مرة أخرى.');
    return codeErr('تعذّر تغيير الكود. حاول مرة أخرى.');
  }

  sheet.mode = 'code-done';
  openSheet(`
    <div class="sheet-head">
      <h3>تم تغيير الكود</h3>
      <button class="btn btn-sm" data-act="close-sheet">إغلاق</button>
    </div>
    <p class="small" style="margin:0 0 10px">احفظ الكود الجديد الآن. لن يظهر مرة أخرى داخل التطبيق.</p>
    <div class="code-box" id="newCodeBox" dir="ltr">${esc(n1)}</div>
    <button class="btn btn-block" style="margin:10px 0 14px" data-act="copy-code">نسخ الكود</button>
    <p class="muted small" style="margin:0">الأجهزة التي عليها التطبيق بالفعل تبقى تعمل كما هي. أي جهاز جديد أو أي جهاز يتم تسجيل خروجه سيحتاج هذا الكود.</p>`);
}

/* ============================================================
   PRINT SHEET (A4)
   ============================================================ */
function surgeryFacts(s, forDay) {
  const all = [
    ['اسم المريض', s.patientName || '—'],
    ['السن', s.age === '' || s.age == null ? '—' : String(s.age)],
    ['نوع الإصابة', s.injuryType || '—'],
    ['نوع العملية', s.surgeryType || '—'],
    ['التاريخ', dateLabel(s.date)],
    ['اليوم', weekdayOf(s.date)],
    ['الوقت', s.time ? timeLabel(s.time) : '—'],
    ['الأطباء', s.surgeons.length ? s.surgeons.join('، ') : '—'],
    ['التمريض', s.nurses.length ? s.nurses.join('، ') : '—']
  ];
  return forDay ? all.filter((f) => f[0] !== 'التاريخ' && f[0] !== 'اليوم' && f[0] !== 'اسم المريض') : all;
}

function consumablesTable(s) {
  const rows = s.consumed.filter((c) => c.qty > 0);
  const rowsHTML = rows.map((c, i) => {
    const it = findItem(c.itemId);
    const variant = c.variantId && it ? (it.variants.find((v) => v.id === c.variantId) || {}).name : '';
    return `<tr>
      <td class="ps-num">${i + 1}</td>
      <td>${esc(it ? it.name : 'عنصر محذوف')}</td>
      <td>${variant ? esc(variant) : '—'}</td>
      <td>${esc(it && it.unit ? it.unit : '—')}</td>
      <td class="ps-qty">${c.qty}</td>
    </tr>`;
  }).join('');

  return rows.length
    ? `<table class="ps-table">
        <thead><tr>
          <th class="ps-num">#</th><th>الصنف</th><th>النوع</th><th>الوحدة</th><th class="ps-qty">الكمية</th>
        </tr></thead>
        <tbody>
          ${rowsHTML}
          <tr class="ps-total-row">
            <td colspan="4">الإجمالي — ${itemsLabel(rows.length)} · ${piecesLabel(totalPieces(s))}</td>
            <td class="ps-qty">${totalPieces(s)}</td>
          </tr>
        </tbody>
      </table>`
    : `<p class="ps-empty">لم تُسجَّل مستهلكات لهذه العملية.</p>`;
}

function buildPrintSheet(s) {
  const facts = surgeryFacts(s, false);
  const table = consumablesTable(s);
  const now = new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit'
  }).format(new Date());

  const sub = [s.surgeryType, weekdayOf(s.date) + ' ' + dateLabel(s.date), s.time ? timeLabel(s.time) : '']
    .filter(Boolean).join(' · ');

  document.getElementById('print-sheet').innerHTML = `
    <header class="ps-head">
      <div class="ps-brand">سجل العمليات</div>
      <h1 class="ps-title">${esc(s.patientName) || 'بدون اسم'}</h1>
      <div class="ps-sub">${esc(sub)}</div>
    </header>
    <dl class="ps-facts">
      ${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
    </dl>
    <h2 class="ps-h2">المستهلكات</h2>
    ${table}
    <footer class="ps-foot">سجل العمليات · تم إنشاء هذه الورقة في ${esc(now)}</footer>`;
}

function buildDayPrint(dateISO) {
  const list = visibleSurgeries()
    .filter((s) => s.date === dateISO)
    .sort((a, b) => String(a.time || '').localeCompare(String(b.time || '')));
  if (!list.length) { toast('لا توجد عمليات في هذا اليوم'); return false; }

  const dayPieces = list.reduce((n, s) => n + totalPieces(s), 0);
  const agg = new Map();
  list.forEach((s) => s.consumed.filter((c) => c.qty > 0).forEach((c) => {
    const k = c.itemId + '|' + (c.variantId || '');
    const cur = agg.get(k) || { itemId: c.itemId, variantId: c.variantId || null, qty: 0 };
    cur.qty += c.qty;
    agg.set(k, cur);
  }));
  const aggRows = [...agg.values()].sort((a, b) =>
    itemLabel(a.itemId, a.variantId).localeCompare(itemLabel(b.itemId, b.variantId), 'ar'));

  const sections = list.map((s, i) => `
    <section class="ps-section">
      <div class="ps-section-head">
        <span class="ps-idx">${i + 1}</span>
        <h2>${esc(s.patientName) || 'بدون اسم'}</h2>
        <span class="ps-when">${[s.time ? timeLabel(s.time) : '', s.surgeryType ? esc(s.surgeryType) : ''].filter(Boolean).join(' · ')}</span>
      </div>
      <dl class="ps-facts ps-facts-tight">
        ${surgeryFacts(s, true).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
      </dl>
      ${consumablesTable(s)}
    </section>`).join('');

  const grandRows = aggRows.map((c, i) => {
    const it = findItem(c.itemId);
    const v = c.variantId && it ? (it.variants.find((x) => x.id === c.variantId) || {}).name : '';
    return `<tr>
      <td class="ps-num">${i + 1}</td>
      <td>${esc(it ? it.name : 'عنصر محذوف')}</td>
      <td>${v ? esc(v) : '—'}</td>
      <td>${esc(it && it.unit ? it.unit : '—')}</td>
      <td class="ps-qty">${c.qty}</td>
    </tr>`;
  }).join('');

  const grand = `<section class="ps-section ps-grand">
      <h2 class="ps-h2">إجمالي اليوم</h2>
      <table class="ps-table">
        <thead><tr>
          <th class="ps-num">#</th><th>الصنف</th><th>النوع</th><th>الوحدة</th><th class="ps-qty">الإجمالي</th>
        </tr></thead>
        <tbody>
          ${grandRows}
          <tr class="ps-total-row">
            <td colspan="4">الإجمالي — ${itemsLabel(aggRows.length)} · ${piecesLabel(dayPieces)}</td>
            <td class="ps-qty">${dayPieces}</td>
          </tr>
        </tbody>
      </table>
    </section>`;

  const now = new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit'
  }).format(new Date());

  const countLabel = arPlural(list.length, 'عملية واحدة', 'عمليتان', list.length + ' عمليات', list.length + ' عملية');

  document.getElementById('print-sheet').innerHTML = `
    <header class="ps-head">
      <div class="ps-brand">سجل العمليات</div>
      <h1 class="ps-title">${weekdayOf(dateISO)} ${dateLabel(dateISO)}</h1>
      <div class="ps-sub">${countLabel} · ${itemsLabel(aggRows.length)} · ${piecesLabel(dayPieces)}</div>
      <div class="ps-meta">تم إنشاء هذه الورقة في ${esc(now)}</div>
    </header>
    ${sections}
    ${grand}`;
  return true;
}

function printDay(dateISO) {
  if (buildDayPrint(dateISO)) window.print();
}

function printSurgery(id) {
  const s = findSurgery(id);
  if (!s) return;
  buildPrintSheet(s);
  window.print();
}

/* ============================================================
   ACTIONS
   ============================================================ */
function newSurgery() {
  const s = {
    id: uid('sg'),
    patientName: '', age: '', injuryType: '', surgeryType: '',
    surgeons: [], nurses: [],
    date: todayISO(), time: nowHM(),
    consumed: [],
    createdAt: Date.now(), updatedAt: Date.now()
  };
  db.surgeries.push(s);
  flush();
  go('#/surgery/' + s.id);
}

function finishSurgery() {
  const s = findSurgery(currentSurgeryId);
  if (s && !s.patientName.trim() && !isEmptySurgery(s)) {
    toast('اكتب اسم المريض أولًا');
    const el = document.querySelector('[data-bind="patientName"]');
    if (el) el.focus();
    return;
  }
  if (s && !isEmptySurgery(s)) toast('تم حفظ العملية');
  go('#/home');
}

function exportBackup() {
  flush();
  const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'سجل-العمليات-' + todayISO() + '.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
  toast('تم تنزيل النسخة الاحتياطية');
}

function importBackup(file) {
  const fr = new FileReader();
  fr.onload = () => {
    let d;
    try { d = JSON.parse(String(fr.result)); } catch (e) { alert('الملف غير صالح.'); return; }
    if (!d || !Array.isArray(d.items) || !Array.isArray(d.surgeries)) { alert('الملف غير صالح.'); return; }
    const ok = confirm('استيراد ' + d.surgeries.length + ' عملية و ' + d.items.length + ' صنف؟\nسيتم استبدال البيانات الموجودة على هذا الجهاز.');
    if (!ok) return;
    db = migrate(d);
    flush();
    toast('تم استيراد البيانات');
    render();
  };
  fr.readAsText(file);
}

document.addEventListener('click', (e) => {
  const bg = e.target.closest('.sheet-bg');
  if (bg && !e.target.closest('.sheet')) { closeSheet(); return; }

  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;

  switch (act) {
    case 'go':
      closeSheet();
      go(el.dataset.hash);
      break;
    case 'new-surgery':
      newSurgery();
      break;
    case 'open-surgery':
      go('#/surgery/' + el.dataset.id);
      break;
    case 'open-items':
      go('#/surgery/' + currentSurgeryId + '/items');
      break;
    case 'back-to-surgery':
      go('#/surgery/' + currentSurgeryId);
      break;
    case 'print':
      printSurgery(currentSurgeryId);
      break;
    case 'print-day':
      printDay(el.dataset.date);
      break;
    case 'open-code':
      openCodeSheet();
      break;
    case 'save-code':
      saveNewCode();
      break;
    case 'copy-code': {
      const box = document.getElementById('newCodeBox');
      const txt = box ? box.textContent.trim() : '';
      if (!txt) break;
      const done = () => toast('تم نسخ الكود');
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(done).catch(() => toast('انسخ الكود يدويًا'));
      } else {
        const ta = document.createElement('textarea');
        ta.value = txt;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (e) { toast('انسخ الكود يدويًا'); }
        ta.remove();
      }
      break;
    }
    case 'sign-in':
      signInWithCode(document.getElementById('gateCode') ? document.getElementById('gateCode').value : '');
      break;
    case 'sign-out':
      if (confirm('تسجيل الخروج؟ البيانات تبقى محفوظة على السحابة وتحتاج كود الدخول مرة أخرى.')) {
        if (fbAuth) fbAuth.signOut();
      }
      break;
    case 'finish-surgery':
      finishSurgery();
      break;
    case 'delete-surgery': {
      const s = findSurgery(currentSurgeryId);
      if (!s) break;
      if (!confirm('حذف هذه العملية نهائيًا؟')) break;
      s.deleted = true;
      s.updatedAt = Date.now();
      pushSurgery(s);
      db.surgeries = db.surgeries.filter((x) => x.id !== s.id);
      flush();
      currentSurgeryId = null;
      go('#/home');
      toast('تم حذف العملية');
      break;
    }
    case 'tap-item': {
      const s = findSurgery(currentSurgeryId);
      const it = findItem(el.dataset.item);
      if (!s || !it) break;
      if (it.hasVariants && !el.dataset.variant) {
        openVariantSheet(it.id);
        break;
      }
      addQty(s, it.id, el.dataset.variant || null, 1);
      refreshItemUI(it.id);
      refreshVariantSheet(it.id);
      break;
    }
    case 'minus-item': {
      e.stopPropagation();
      const s = findSurgery(currentSurgeryId);
      const it = findItem(el.dataset.item);
      if (!s || !it) break;
      addQty(s, it.id, el.dataset.variant || null, -1);
      refreshItemUI(it.id);
      refreshVariantSheet(it.id);
      break;
    }
    case 'grid-cat':
      ui.gridCat = el.dataset.cat;
      render();
      break;
    case 'close-sheet':
      closeSheet();
      break;
    case 'pick-suggest': {
      const s = findSurgery(currentSurgeryId);
      const field = el.dataset.field;
      if (!s) break;
      s[field] = el.dataset.val;
      s.updatedAt = Date.now();
      save();
      const inp = document.querySelector('[data-bind="' + field + '"]');
      if (inp) inp.value = el.dataset.val;
      break;
    }
    case 'open-people':
      openPeopleSheet(el.dataset.kind);
      break;
    case 'toggle-person': {
      const s = findSurgery(currentSurgeryId);
      const kind = el.dataset.kind;
      const name = el.dataset.name;
      if (!s) break;
      const idx = s[kind].findIndex((n) => norm(n) === norm(name));
      if (idx >= 0) s[kind].splice(idx, 1);
      else s[kind].push(name);
      s.updatedAt = Date.now();
      save();
      pushSurgery(s);
      el.classList.toggle('on');
      break;
    }
    case 'add-person': {
      const s = findSurgery(currentSurgeryId);
      const kind = el.dataset.kind;
      const inp = document.getElementById('pickNewName');
      const name = inp ? inp.value.trim() : '';
      if (!s) break;
      if (!name) { if (inp) inp.focus(); break; }
      if (!s[kind].some((n) => norm(n) === norm(name))) s[kind].push(name);
      rememberName(kind, name);
      s.updatedAt = Date.now();
      flush();
      pushSurgery(s);
      pushPeople();
      if (inp) inp.value = '';
      openPeopleSheet(kind);
      break;
    }
    case 'unpick-person': {
      const s = findSurgery(currentSurgeryId);
      const kind = el.dataset.kind;
      const name = el.dataset.name;
      if (!s) break;
      s[kind] = s[kind].filter((n) => norm(n) !== norm(name));
      s.updatedAt = Date.now();
      save();
      pushSurgery(s);
      render();
      break;
    }
    case 'lib-tab':
      ui.libTab = el.dataset.tab;
      render();
      break;
    case 'new-item':
      openItemEditor(null);
      break;
    case 'edit-item':
      openItemEditor(el.dataset.id);
      break;
    case 'toggle-variants': {
      readItemEditor();
      sheet.item.hasVariants = !sheet.item.hasVariants;
      if (sheet.item.hasVariants && sheet.item.variants.length === 0) {
        sheet.item.variants.push({ id: uid('vr'), name: '' });
      }
      renderItemEditor();
      break;
    }
    case 'add-variant': {
      readItemEditor();
      sheet.item.variants.push({ id: uid('vr'), name: '' });
      renderItemEditor();
      break;
    }
    case 'remove-variant': {
      readItemEditor();
      sheet.item.variants.splice(Number(el.dataset.idx), 1);
      renderItemEditor();
      break;
    }
    case 'save-item': {
      readItemEditor();
      const it = sheet.item;
      if (!it.name.trim()) { toast('اكتب اسم الصنف'); const n = document.getElementById('itName'); if (n) n.focus(); break; }
      it.variants = it.variants.filter((v) => v.name.trim());
      it.hasVariants = it.hasVariants && it.variants.length > 0;
      it.updatedAt = Date.now();
      if (sheet.isNew) db.items.push(it);
      else {
        const idx = db.items.findIndex((x) => x.id === it.id);
        if (idx >= 0) db.items[idx] = it;
      }
      flush();
      pushItem(it);
      closeSheet();
      toast('تم حفظ الصنف');
      render();
      break;
    }
    case 'delete-item': {
      const it = findItem(sheet.item.id);
      if (!it) break;
      if (it.archived) {
        it.archived = false;
        it.updatedAt = Date.now();
        flush();
        pushItem(it);
        closeSheet();
        render();
        toast('تمت استعادة الصنف');
        break;
      }
      const used = db.surgeries.some((s) => s.consumed.some((c) => c.itemId === it.id));
      if (used) {
        it.archived = true;
        it.updatedAt = Date.now();
        flush();
        pushItem(it);
        closeSheet();
        render();
        toast('تمت أرشفة الصنف (مستخدم في عمليات سابقة)');
      } else {
        if (!confirm('حذف «' + it.name + '» نهائيًا؟')) break;
        it.deleted = true;
        it.updatedAt = Date.now();
        pushItem(it);
        db.items = db.items.filter((x) => x.id !== it.id);
        flush();
        closeSheet();
        render();
        toast('تم حذف الصنف');
      }
      break;
    }
    case 'add-name': {
      const kind = el.dataset.kind;
      const inp = document.getElementById('newName');
      const name = inp ? inp.value.trim() : '';
      if (!name) { if (inp) inp.focus(); break; }
      if (db[kind].some((n) => norm(n) === norm(name))) { toast('الاسم موجود بالفعل'); break; }
      db[kind].push(name);
      flush();
      pushPeople();
      render();
      toast('تمت الإضافة');
      break;
    }
    case 'del-name': {
      const kind = el.dataset.kind;
      const name = el.dataset.name;
      if (!confirm('حذف «' + name + '» من القائمة؟\nالعمليات القديمة لن تتأثر.')) break;
      db[kind] = db[kind].filter((n) => norm(n) !== norm(name));
      flush();
      pushPeople();
      render();
      break;
    }
    case 'clear-filters':
      ui.histType = ''; ui.histSurgeon = ''; ui.histMonth = ''; ui.histQuery = '';
      render();
      break;
    case 'export':
      exportBackup();
      break;
    case 'import': {
      const f = document.getElementById('importFile');
      if (f) f.click();
      break;
    }
    case 'install':
      if (deferredPrompt) {
        deferredPrompt.prompt();
        deferredPrompt.userChoice.finally(() => { deferredPrompt = null; render(); });
      }
      break;
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;

  if (t.id === 'homeSearch') {
    ui.homeQuery = t.value;
    const box = document.getElementById('homeList');
    if (box) box.innerHTML = homeListHTML();
    return;
  }
  if (t.id === 'histSearch') {
    ui.histQuery = t.value;
    const box = document.getElementById('histList');
    if (box) box.innerHTML = historyList();
    return;
  }
  if (t.id === 'gridSearch') {
    ui.gridQuery = t.value;
    const g = document.getElementById('grid');
    if (g) g.innerHTML = gridHTML();
    return;
  }
  const bind = t.closest('[data-bind]');
  if (bind) {
    const s = findSurgery(currentSurgeryId);
    if (!s) return;
    const f = bind.dataset.bind;
    s[f] = f === 'age' ? (t.value === '' ? '' : Number(t.value)) : t.value;
    s.updatedAt = Date.now();
    save();
    pushSurgery(s);
    if (f === 'patientName') {
      const h = document.getElementById('surgeryTitle');
      if (h) h.textContent = t.value.trim() || 'عملية جديدة';
    }
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'importFile' && t.files && t.files[0]) {
    importBackup(t.files[0]);
    t.value = '';
    return;
  }
  const filt = t.closest('[data-filter]');
  if (filt) {
    ui[filt.dataset.filter] = filt.value;
    render();
    return;
  }
  const bind = t.closest('[data-bind]');
  if (bind && (bind.dataset.bind === 'date' || bind.dataset.bind === 'time')) {
    render();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target && e.target.id === 'gateCode') {
    e.preventDefault();
    signInWithCode(e.target.value);
    return;
  }
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('tile')) {
    e.preventDefault();
    e.target.click();
  }
});

window.addEventListener('afterprint', () => {
  const el = document.getElementById('print-sheet');
  if (el) el.innerHTML = '';
});
window.addEventListener('hashchange', render);
window.addEventListener('beforeunload', flush);
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferredPrompt = e;
  if (parseRoute().view === 'library') render();
});

/* ---------------- boot ---------------- */
db = loadDB();
if (!location.hash) location.replace('#/home');
initFirebase();
render();

window.addEventListener('online', () => {
  if (syncUser) { syncState = 'live'; softRender(); }
  if (parseRoute().view === 'library') render();
});
window.addEventListener('offline', () => {
  if (parseRoute().view === 'library') render();
});

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('SW', err));
  });
}
