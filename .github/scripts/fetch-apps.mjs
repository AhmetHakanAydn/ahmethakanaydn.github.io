/* ============================================================
   App Store + Google Play → assets/apps.json
   Geliştirici sayfalarındaki yayındaki uygulamaları çeker, iki
   mağazada da olanları birleştirir ve sitenin okuduğu dosyaya yazar.
   Ayarlar: apps.config.json  (exclude: gizlenecek paket/bundle id'leri)
   ============================================================ */

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import gplay from 'google-play-scraper';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const OUT = here('../../assets/apps.json');
const config = JSON.parse(await readFile(here('apps.config.json'), 'utf8'));
const { country = 'tr', lang = 'tr', exclude = [] } = config;

const MAX_SHOTS = 10;
const day = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const https = (u) => (typeof u === 'string' && u.startsWith('https://') ? u : null);
const round = (n) => (typeof n === 'number' && n > 0 ? Math.round(n * 10) / 10 : null);
const norm = (s) => s.toLocaleLowerCase('tr').split(/[–—:|-]/)[0].replace(/[^\p{L}\p{N}]/gu, '');

// Görsel boyutları: thumb kartta/şeritte, full büyük görüntüleyicide kullanılır.
const appleImg = (u, w) => u.replace(/\/[^/]+$/, `/${w}x0w.webp`);
const playImg = (u, w) => `${u.split('=')[0]}=w${w}`;

/* ---------- App Store (iTunes Lookup API) ---------- */
async function fetchAppStore() {
  if (!config.appStoreDeveloperId) return [];
  const url = `https://itunes.apple.com/lookup?id=${config.appStoreDeveloperId}&entity=software&country=${country}&lang=${lang}_${lang}&limit=200`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`App Store HTTP ${res.status}`);
  const data = await res.json();
  return data.results
    .filter((r) => r.wrapperType === 'software')
    .map((r) => ({
      id: r.bundleId,
      name: r.trackName,
      summary: null,
      description: r.description,
      icon: https(r.artworkUrl512),
      screenshots: (r.screenshotUrls || []).slice(0, MAX_SHOTS).map((u) => ({ thumb: appleImg(u, 400), full: appleImg(u, 1000) })),
      genres: r.genres || [],
      website: https(r.sellerUrl),
      privacyPolicy: null,
      video: null,
      version: r.version,
      released: day(r.releaseDate),
      updated: day(r.currentVersionReleaseDate),
      store: {
        url: https(r.trackViewUrl?.split('?')[0]),
        rating: round(r.averageUserRating),
        ratingCount: r.userRatingCount || 0,
      },
    }));
}

/* ---------- Google Play (google-play-scraper) ---------- */
async function fetchGooglePlay() {
  if (!config.googlePlayDeveloperId) return [];
  const list = await gplay.developer({ devId: config.googlePlayDeveloperId, lang, country, num: 100 });
  const apps = [];
  for (const { appId } of list) {
    const a = await gplay.app({ appId, lang, country });
    apps.push({
      id: a.appId,
      name: a.title,
      summary: a.summary,
      description: a.description,
      icon: https(a.icon) && playImg(a.icon, 512),
      screenshots: (a.screenshots || []).slice(0, MAX_SHOTS).map((u) => ({ thumb: playImg(u, 400), full: playImg(u, 1000) })),
      genres: (a.categories || []).map((c) => c.name).filter(Boolean),
      website: https(a.developerWebsite),
      privacyPolicy: https(a.privacyPolicy),
      video: https(a.video),
      version: a.version,
      released: null,
      updated: day(a.updated),
      store: {
        url: `https://play.google.com/store/apps/details?id=${encodeURIComponent(a.appId)}`,
        rating: round(a.score),
        ratingCount: a.ratings || 0,
        installs: a.installs || null,
      },
    });
  }
  return apps;
}

/* ---------- Birleştirme ---------- */
function firstSentence(text = '') {
  const s = text.split('\n')[0].trim();
  const m = s.match(/^.{20,160}?[.!?](\s|$)/);
  return (m ? m[0] : s.slice(0, 140)).trim();
}

function merge(ios, android) {
  const byKey = new Map();
  const keyOf = (a) => [a.id, norm(a.name)];
  const findMatch = (a) => keyOf(a).map((k) => byKey.get(k)).find(Boolean);

  const out = [];
  for (const a of ios) {
    const app = { ...a, ios: a.store, android: null };
    delete app.store;
    out.push(app);
    keyOf(a).forEach((k) => byKey.set(k, app));
  }
  for (const a of android) {
    const match = findMatch(a);
    if (match) {
      match.android = a.store;
      match.summary ||= a.summary;
      match.privacyPolicy ||= a.privacyPolicy;
      match.video ||= a.video;
      match.website ||= a.website;
      if (!match.screenshots.length) match.screenshots = a.screenshots;
      if (a.updated && (!match.updated || a.updated > match.updated)) match.updated = a.updated;
    } else {
      const app = { ...a, ios: null, android: a.store };
      delete app.store;
      out.push(app);
    }
  }

  return out
    .filter((a) => !exclude.includes(a.id))
    .map((a) => ({ ...a, summary: a.summary || firstSentence(a.description) }))
    .sort((x, y) => (y.updated || '').localeCompare(x.updated || ''));
}

/* ---------- Çalıştır ---------- */
const [ios, android] = await Promise.all([fetchAppStore(), fetchGooglePlay()]);
const apps = merge(ios, android);
console.log(`App Store: ${ios.length} · Google Play: ${android.length} · birleşik: ${apps.length}`);
apps.forEach((a) => console.log(`  - ${a.name} (${a.id}) ${a.ios ? 'iOS ' : ''}${a.android ? 'Android' : ''}`));

if (!apps.length) {
  console.error('Hiç uygulama bulunamadı; mevcut dosya korunuyor.');
  process.exit(1);
}

let previous = null;
try { previous = JSON.parse(await readFile(OUT, 'utf8')); } catch { /* ilk çalıştırma */ }

if (previous && JSON.stringify(previous.apps) === JSON.stringify(apps)) {
  console.log('Değişiklik yok.');
} else {
  await writeFile(OUT, JSON.stringify({ updatedAt: new Date().toISOString(), apps }, null, 2) + '\n');
  console.log(`Yazıldı: ${OUT}`);
}
