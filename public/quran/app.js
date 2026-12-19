import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// ---- the plan, in numbers (see ./rencana/) ----
const PAGES_PER_JUZ = 20;          // Mushaf Kudus 12 baris
const GOAL_JUZ = 10;               // simaan juz 1–10
const GOAL_PAGES = GOAL_JUZ * PAGES_PER_JUZ;
const ZIYADAH_CAP = 5;             // never more than 5 new pages a day
const WAKE_TARGET = '04:30';
const SLEEP_TARGET = '22:30';
const REVIEW_DAY = 5;              // Friday (0 = Sunday): murojaah only
const TABLE = 'setoran_harian';
const LOCAL_KEY = 'quran-setoran-v1';

const SESSIONS = ['pagi', 'malam'];
const FIELDS = [
  ...SESSIONS.flatMap((s) => [`${s}_done`, `${s}_jam`, `${s}_jenis`, `${s}_juz`, `${s}_hal_dari`, `${s}_juz_sampai`, `${s}_hal_sampai`]),
  'malam_persiapan', 'bangun', 'tidur', 'lari', 'lari_menit', 'catatan',
];
const BOOL = new Set(['pagi_done', 'malam_done', 'malam_persiapan', 'lari']);
const NUM = new Set(['pagi_juz', 'pagi_hal_dari', 'pagi_juz_sampai', 'pagi_hal_sampai', 'malam_juz', 'malam_hal_dari', 'malam_juz_sampai', 'malam_hal_sampai', 'lari_menit']);
const TIME = new Set(['pagi_jam', 'malam_jam', 'bangun', 'tidur']);

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const form = $('#day-form');

// ---- dates ----
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
const daysBetween = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
const today = () => iso(new Date());
const nowHM = () => { const d = new Date(); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const fmtLong = new Intl.DateTimeFormat('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtShort = new Intl.DateTimeFormat('id-ID', { weekday: 'short', day: 'numeric', month: 'short' });
let fmtHijri = null;
try { fmtHijri = new Intl.DateTimeFormat('id-ID-u-ca-islamic-umalqura', { day: 'numeric', month: 'long', year: 'numeric' }); } catch {}

// ---- pages ----
const abs = (juz, hal) => (juz - 1) * PAGES_PER_JUZ + hal;           // 1-based page index in the mushaf
const fromAbs = (n) => ({ juz: Math.floor((n - 1) / PAGES_PER_JUZ) + 1, hal: ((n - 1) % PAGES_PER_JUZ) + 1 });
function range(row, s) {
  const juz = row[`${s}_juz`], dari = row[`${s}_hal_dari`];
  if (!row[`${s}_done`] || !juz || !dari) return null;
  const juzTo = row[`${s}_juz_sampai`] || juz;
  const sampai = row[`${s}_hal_sampai`] || dari;
  const a = abs(juz, dari), b = abs(juzTo, sampai);
  return a <= b ? [a, b] : null;
}
const count = (r) => (r ? r[1] - r[0] + 1 : 0);
const label = (r) => {
  if (!r) return '';
  const a = fromAbs(r[0]), b = fromAbs(r[1]);
  return a.juz === b.juz ? `Juz ${a.juz} hal. ${a.hal}${b.hal !== a.hal ? `–${b.hal}` : ''}` : `Juz ${a.juz} hal. ${a.hal} – Juz ${b.juz} hal. ${b.hal}`;
};
function ziyadahPagesOf(row) {
  return SESSIONS.reduce((n, s) => n + (row[`${s}_jenis`] === 'ziyadah' ? count(range(row, s)) : 0), 0);
}

// ---- habits ----
const habits = (row) => ({
  bangun: !!row?.bangun && row.bangun <= WAKE_TARGET,
  lari: !!row?.lari,
  pagi: !!row?.pagi_done,
  malam: !!row?.malam_done,
  // after midnight counts as late
  tidur: !!row?.tidur && row.tidur >= '12:00' && row.tidur <= SLEEP_TARGET,
});

// ---- storage ----
function normalize(r) {
  const o = { tanggal: r.tanggal };
  for (const f of FIELDS) {
    let v = r[f];
    if (TIME.has(f) && typeof v === 'string') v = v.slice(0, 5);
    o[f] = BOOL.has(f) ? !!v : v ?? null;
  }
  return o;
}
const localStore = {
  mode: 'local',
  read() { try { return JSON.parse(localStorage.getItem(LOCAL_KEY) || '{}'); } catch { return {}; } },
  async list() { return Object.values(this.read()).map(normalize); },
  async save(row) { const all = this.read(); all[row.tanggal] = row; localStorage.setItem(LOCAL_KEY, JSON.stringify(all)); },
};
function cloudStore(client, userId) {
  return {
    mode: 'cloud',
    async list() {
      const { data, error } = await client.from(TABLE).select('*').order('tanggal');
      if (error) throw error;
      return data.map(normalize);
    },
    async save(row) {
      const { error } = await client.from(TABLE).upsert({ ...row, user_id: userId }, { onConflict: 'user_id,tanggal' });
      if (error) throw error;
    },
  };
}

// ---- state ----
const state = { store: null, rows: new Map(), date: today(), dirty: false, client: null };

const sorted = () => [...state.rows.values()].sort((a, b) => a.tanggal.localeCompare(b.tanggal));

function progress() {
  const pages = new Set();
  let firstZ = null;
  for (const row of sorted()) {
    for (const s of SESSIONS) {
      if (row[`${s}_jenis`] !== 'ziyadah') continue;
      const r = range(row, s);
      if (!r) continue;
      firstZ ??= row.tanggal;
      for (let p = r[0]; p <= r[1]; p++) pages.add(p);
    }
  }
  const inGoal = [...pages].filter((p) => p <= GOAL_PAGES);
  const max = pages.size ? Math.max(...pages) : 0;
  const perJuz = Array.from({ length: GOAL_JUZ }, (_, i) => inGoal.filter((p) => fromAbs(p).juz === i + 1).length);
  return { total: inGoal.length, max, perJuz, firstZ };
}

// Ziyadah ladder: weeks 1–2 → 2 pages, weeks 3–4 → 3 pages, then up to 5 when it feels smooth.
function ziyadahTarget(date, firstZ) {
  if (parse(date).getDay() === REVIEW_DAY) return { pages: 0, text: 'Hari murojaah saja. Tidak ada ziyadah hari ini.' };
  const week = firstZ ? Math.floor(Math.max(0, daysBetween(firstZ, date)) / 7) + 1 : 1;
  if (week <= 2) return { pages: 2, week, text: `Target ziyadah: <b>2 halaman</b> · minggu ke-${week}` };
  if (week <= 4) return { pages: 3, week, text: `Target ziyadah: <b>3 halaman</b> · minggu ke-${week}` };
  return { pages: 5, week, text: `Target ziyadah: <b>3–5 halaman</b>, naik kalau lancar · minggu ke-${week}` };
}

// ---- form <-> row ----
function readForm() {
  const fd = new FormData(form);
  const row = { tanggal: state.date };
  for (const f of FIELDS) {
    if (BOOL.has(f)) { row[f] = fd.get(f) === 'on'; continue; }
    const v = (fd.get(f) ?? '').toString().trim();
    row[f] = v === '' ? null : NUM.has(f) ? Number(v) : v;
  }
  for (const s of SESSIONS) if (!row[`${s}_juz_sampai`] || row[`${s}_juz_sampai`] === row[`${s}_juz`]) row[`${s}_juz_sampai`] = null;
  return row;
}

function suggestion(date) {
  const p = progress();
  const t = ziyadahTarget(date, p.firstZ);
  const next = fromAbs(p.max + 1);
  return { p, t, next };
}

function fillForm() {
  const existing = state.rows.get(state.date);
  const { t, next } = suggestion(state.date);
  const row = existing ?? {
    tanggal: state.date,
    // smart defaults: the most likely entry, so a normal day needs only the toggles
    pagi_jenis: t.pages ? 'ziyadah' : 'murojaah',
    pagi_juz: t.pages ? next.juz : null,
    pagi_hal_dari: t.pages ? next.hal : null,
    pagi_hal_sampai: t.pages ? Math.min(PAGES_PER_JUZ, next.hal + t.pages - 1) : null,
    malam_jenis: 'murojaah',
  };
  for (const f of FIELDS) {
    const els = form.elements[f];
    if (!els) continue;
    const v = row[f];
    if (BOOL.has(f)) els.checked = !!v;
    else if (els instanceof RadioNodeList) for (const r of els) r.checked = r.value === v;
    else els.value = v ?? '';
  }
  for (const s of SESSIONS) {
    const cross = !!row[`${s}_juz_sampai`];
    $(`[data-s="${s}"] .field--cross`).hidden = !cross;
    $(`[data-cross="${s}"]`).textContent = cross ? 'Satu juz saja' : 'Lintas juz';
  }
  setDirty(false, existing ? 'Tersimpan' : 'Belum disimpan');
  refreshLive();
}

function setDirty(d, msg) {
  state.dirty = d;
  $('#save-state').textContent = msg ?? (d ? 'Ada perubahan' : '');
  $('#save-btn').textContent = d ? 'Simpan' : 'Simpan';
}

// ---- live UI on the today view ----
function refreshLive() {
  const row = readForm();
  const { p, t, next } = suggestion(state.date);

  // headline
  $('#hero-pages').textContent = p.total;
  const pct = Math.min(100, (p.total / GOAL_PAGES) * 100);
  $('#hero-bar span').style.width = `${pct}%`;
  $('#hero-bar').setAttribute('aria-valuenow', String(p.total));
  const juzEl = $('#hero-juz');
  juzEl.replaceChildren(...p.perJuz.map((n, i) => {
    const el = document.createElement('i');
    el.title = `Juz ${i + 1}: ${n}/${PAGES_PER_JUZ} halaman`;
    el.style.setProperty('--p', `${(n / PAGES_PER_JUZ) * 100}%`);
    if (n >= PAGES_PER_JUZ) el.className = 'done';
    return el;
  }));
  const nextText = p.max >= GOAL_PAGES ? 'Ziyadah juz 1–10 selesai. Fokus murojaah untuk simaan.' : `Lanjut: <b>Juz ${next.juz} hal. ${next.hal}</b>`;
  $('#hero-next').innerHTML = `${nextText} · ${t.text}`;

  // checklist
  const h = habits(row);
  let done = 0;
  for (const li of $$('#chips li')) { const on = h[li.dataset.k]; li.classList.toggle('on', on); done += on; }
  $('#ring-count').textContent = `${done}/5`;

  // sessions
  let ziyToday = 0;
  for (const s of SESSIONS) {
    const card = $(`[data-s="${s}"]`);
    card.classList.toggle('is-done', !!row[`${s}_done`]);
    const r = range({ ...row, [`${s}_done`]: true }, s);
    const n = count(r);
    $(`[data-pages="${s}"]`).textContent = n ? `${n} halaman` : '';
    if (row[`${s}_jenis`] === 'ziyadah') ziyToday += n;
  }
  const over = ziyToday > ZIYADAH_CAP;
  for (const s of SESSIONS) {
    const w = $(`[data-warn="${s}"]`);
    const show = over && row[`${s}_jenis`] === 'ziyadah';
    w.hidden = !show;
    if (show) w.textContent = `Ziyadah hari ini ${ziyToday} halaman, di atas batas ${ZIYADAH_CAP}. Simpan tenaga untuk besok: yang pelan tapi tiap hari lebih awet.`;
  }

  // gentle nudges, only for today
  const nudge = $('#nudge');
  let msg = '';
  if (state.date === today()) {
    const hm = nowHM();
    if (parse(state.date).getDay() === REVIEW_DAY) msg = 'Hari ini hari murojaah saja. Ulang yang sudah ada, tidak menambah hafalan baru.';
    else if (!row.pagi_done && !row.malam_done && hm >= '19:00') msg = 'Never zero: malam ini cukup murojaah minimal 1 halaman. Yang penting tidak kosong.';
    else if (row.pagi_done && !row.malam_done && hm >= '19:00') msg = 'Malam ini: setoran murojaah, lalu baca berulang halaman untuk setoran besok pagi.';
  }
  nudge.hidden = !msg;
  nudge.textContent = msg;
}

// ---- day nav + header ----
function renderDayHeader() {
  const d = parse(state.date);
  const t = today();
  const rel = state.date === t ? 'Hari ini' : state.date === addDays(t, -1) ? 'Kemarin' : fmtShort.format(d);
  $('#day-title').textContent = rel;
  const hijri = fmtHijri ? ` · ${fmtHijri.format(d)}` : '';
  $('#day-sub').textContent = fmtLong.format(d) + hijri;
  $('#day-next').disabled = state.date >= t;
}

function goDay(date) {
  if (state.dirty && !confirm('Perubahan hari ini belum disimpan. Tinggalkan?')) return;
  state.date = date > today() ? today() : date;
  history.replaceState(null, '', state.date === today() ? '#hari-ini' : `#hari-ini/${state.date}`);
  renderDayHeader();
  fillForm();
}

// ---- history view ----
function renderHistory() {
  const rows = sorted();
  const t = today();
  const first = rows[0]?.tanggal;
  const p = progress();

  // never-zero days instead of a fragile streak: a missed day doesn't erase anything
  const tracked = first ? daysBetween(first, t) + 1 : 0;
  const nonZero = rows.filter((r) => r.pagi_done || r.malam_done).length;
  const last7 = rows.filter((r) => daysBetween(r.tanggal, t) < 7);
  const z7 = last7.reduce((n, r) => n + ziyadahPagesOf(r), 0);
  const stats = [
    [`${p.total}`, 'halaman hafalan baru (juz 1–10)'],
    [tracked ? `${nonZero}/${tracked}` : '0', 'hari tidak nol'],
    [`${z7}`, 'halaman ziyadah 7 hari terakhir'],
  ];
  $('#stats').replaceChildren(...stats.map(([b, s]) => {
    const el = document.createElement('div');
    el.className = 'stat';
    const bb = document.createElement('b'); bb.textContent = b;
    const ss = document.createElement('span'); ss.textContent = s;
    el.append(bb, ss);
    return el;
  }));

  const tbody = $('#grid28 tbody');
  const trs = [];
  const span = Math.min(28, Math.max(7, tracked));
  for (let i = 0; i < span; i++) {
    const date = addDays(t, -i);
    const row = state.rows.get(date);
    const h = habits(row);
    const tr = document.createElement('tr');
    const d = parse(date);
    if (d.getDay() === 0) tr.className = 'week';
    if (d.getDay() === REVIEW_DAY) tr.classList.add('review');
    const td0 = document.createElement('td');
    const a = document.createElement('a');
    a.href = `#hari-ini/${date}`;
    a.textContent = fmtShort.format(d);
    td0.append(a);
    tr.append(td0);
    for (const k of ['bangun', 'lari', 'pagi', 'malam', 'tidur']) {
      const td = document.createElement('td');
      const dot = document.createElement('i');
      dot.className = `dot${h[k] ? ' dot--on' : ''}`;
      dot.setAttribute('aria-label', h[k] ? 'ya' : 'belum');
      td.append(dot);
      tr.append(td);
    }
    const tz = document.createElement('td');
    const z = row ? ziyadahPagesOf(row) : 0;
    tz.textContent = z ? String(z) : '·';
    tr.append(tz);
    trs.push(tr);
  }
  tbody.replaceChildren(...trs);

  const items = [];
  for (const row of rows.slice().reverse()) {
    for (const s of SESSIONS) {
      const r = range(row, s);
      if (!row[`${s}_done`]) continue;
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.dateTime = row.tanggal;
      time.textContent = `${fmtShort.format(parse(row.tanggal))} · ${s === 'pagi' ? 'Pagi' : 'Malam'}${row[`${s}_jam`] ? ` ${row[`${s}_jam`]}` : ''}`;
      const what = document.createElement('span');
      what.textContent = r ? `${label(r)} (${count(r)} hal.)` : 'Setoran tercatat';
      const tag = document.createElement('span');
      const z = row[`${s}_jenis`] === 'ziyadah';
      tag.className = `tag${z ? ' tag--z' : ''}`;
      tag.textContent = z ? 'Ziyadah' : 'Murojaah';
      li.append(time, what, tag);
      items.push(li);
    }
  }
  $('#log').replaceChildren(...items);
  $('#log-empty').hidden = items.length > 0;
}

// ---- routing ----
function route() {
  if (!state.store) return;
  const [tab, date] = (location.hash.slice(1) || 'hari-ini').split('/');
  const view = tab === 'riwayat' ? 'riwayat' : 'hari-ini';
  for (const v of ['hari-ini', 'riwayat', 'login']) $(`#view-${v}`).hidden = v !== view;
  for (const a of $$('.tabs a[data-tab]')) { if (a.dataset.tab === view) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); }
  if (view === 'hari-ini') {
    const want = date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today();
    if (want !== state.date || !form.dataset.ready) {
      state.date = want > today() ? today() : want;
      form.dataset.ready = '1';
      renderDayHeader();
      fillForm();
    }
  } else {
    renderHistory();
  }
  window.scrollTo(0, 0);
}

// ---- toast ----
let toastTimer;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

// ---- save ----
async function save(e) {
  e.preventDefault();
  const row = readForm();
  const before = progress();
  const btn = $('#save-btn');
  btn.disabled = true;
  $('#save-state').textContent = 'Menyimpan…';
  try {
    await state.store.save(row);
    state.rows.set(row.tanggal, normalize(row));
    setDirty(false, `Tersimpan ${nowHM()}`);
    refreshLive();
    const after = progress();
    // celebrate what is real: a finished juz, a full day, or simply showing up
    const juzDone = after.perJuz.findIndex((n, i) => n >= PAGES_PER_JUZ && before.perJuz[i] < PAGES_PER_JUZ);
    const h = habits(row);
    if (juzDone >= 0) toast(`Juz ${juzDone + 1} selesai ziyadah. Alhamdulillah.`);
    else if (Object.values(h).every(Boolean)) toast('Lima-limanya terpenuhi hari ini. Alhamdulillah.');
    else if (row.pagi_done || row.malam_done) toast('Tersimpan. Alhamdulillah, hari ini tidak nol.');
    else toast('Tersimpan.');
  } catch (err) {
    console.error(err);
    $('#save-state').textContent = 'Gagal menyimpan. Coba lagi.';
    toast(`Gagal menyimpan: ${err.message ?? err}`);
  } finally {
    btn.disabled = false;
  }
}

// ---- wiring ----
form.addEventListener('input', (e) => {
  const n = e.target.name;
  // turning a session on fills in the time, so a normal day is one tap
  if (/_done$/.test(n) && e.target.checked) {
    const s = n.split('_')[0];
    const jam = form.elements[`${s}_jam`];
    if (!jam.value && state.date === today()) jam.value = nowHM();
  }
  if (n === 'lari_menit' && Number(e.target.value) > 0) form.elements.lari.checked = true;
  setDirty(true);
  refreshLive();
});
form.addEventListener('submit', save);
for (const btn of $$('[data-cross]')) {
  btn.addEventListener('click', () => {
    const s = btn.dataset.cross;
    const f = $(`[data-s="${s}"] .field--cross`);
    f.hidden = !f.hidden;
    if (f.hidden) form.elements[`${s}_juz_sampai`].value = '';
    else if (!form.elements[`${s}_juz_sampai`].value) form.elements[`${s}_juz_sampai`].value = form.elements[`${s}_juz`].value;
    btn.textContent = f.hidden ? 'Lintas juz' : 'Satu juz saja';
    setDirty(true);
    refreshLive();
  });
}
$('#day-prev').addEventListener('click', () => goDay(addDays(state.date, -1)));
$('#day-next').addEventListener('click', () => goDay(addDays(state.date, 1)));
window.addEventListener('hashchange', () => {
  if (state.dirty && !location.hash.startsWith('#hari-ini') && !confirm('Perubahan belum disimpan. Tinggalkan?')) {
    history.replaceState(null, '', '#hari-ini');
    return;
  }
  if (location.hash.startsWith('#riwayat')) setDirty(false, '');
  route();
});
window.addEventListener('beforeunload', (e) => { if (state.dirty) e.preventDefault(); });
$('[data-theme-toggle]').addEventListener('click', () => {
  const root = document.documentElement;
  const dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  root.dataset.theme = dark ? 'light' : 'dark';
  try { localStorage.setItem('theme', root.dataset.theme); } catch {}
});
$('#export-btn').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(sorted(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `setoran-${today()}.json`;
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---- boot ----
async function load() {
  const rows = await state.store.list();
  state.rows = new Map(rows.map((r) => [r.tanggal, r]));
}

function banner(text, action) {
  const el = $('#mode-banner');
  el.replaceChildren(document.createTextNode(text));
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'link';
    b.textContent = action.label;
    b.addEventListener('click', action.run);
    el.append(b);
  }
  el.hidden = false;
}

async function startCloud(client, session) {
  state.store = cloudStore(client, session.user.id);
  $('#signout-wrap').hidden = false;
  await load();
  // offer to move anything logged in local mode before keys were set
  const local = await localStore.list();
  const missing = local.filter((r) => !state.rows.has(r.tanggal));
  if (missing.length) {
    banner(`Ada ${missing.length} hari tercatat di perangkat ini yang belum tersinkron.`, {
      label: 'Pindahkan sekarang',
      run: async () => {
        for (const r of missing) await state.store.save(r);
        localStorage.removeItem(LOCAL_KEY);
        await load();
        $('#mode-banner').hidden = true;
        form.dataset.ready = '';
        route();
        toast(`${missing.length} hari dipindahkan.`);
      },
    });
  }
  route();
}

async function boot() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    state.store = localStore;
    banner('Mode lokal: data tersimpan di browser ini saja sampai Supabase disambungkan.');
    await load();
    route();
    return;
  }
  const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  state.client = client;
  const { data: { session } } = await client.auth.getSession();
  if (session) return startCloud(client, session);

  $('#view-login').hidden = false;
  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const err = $('#login-error');
    err.hidden = true;
    const { data, error } = await client.auth.signInWithPassword({ email: fd.get('email'), password: fd.get('password') });
    if (error) { err.textContent = 'Email atau kata sandi salah.'; err.hidden = false; return; }
    $('#view-login').hidden = true;
    await startCloud(client, data.session);
  });
}

$('#signout-btn').addEventListener('click', async () => {
  await state.client?.auth.signOut();
  location.reload();
});

boot().catch((err) => {
  console.error(err);
  banner(`Gagal memuat data: ${err.message ?? err}`);
});
