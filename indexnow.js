// IndexNow — мгновенное уведомление Bing, Яндекса, Seznam, Naver и др. об изменённых
// страницах (https://www.indexnow.org). Один POST на api.indexnow.org — он сам
// раздаёт URL всем поисковикам-участникам.
//
// Как работает:
//  • ключ отдаётся по адресу /<KEY>.txt (маршрут в server.js) — так поисковик
//    убеждается, что URL присылает владелец сайта;
//  • middleware() отслеживает успешные POST/PUT/DELETE в админке (товары, категории,
//    подкатегории, статьи), собирает адреса страниц ДО и ПОСЛЕ изменения и ставит
//    их в очередь;
//  • очередь отправляется пачкой через FLUSH_DELAY_MS после последнего изменения —
//    массовая правка в админке = один запрос, а не сотня.
//  • ошибки только логируются, на работу админки не влияют.
//
// Включено только на проде: NODE_ENV=production, SITE_URL на https, SITE_NOINDEX не 1.
// Выключить вручную: INDEXNOW=0 в deploy/ecosystem.config.js.
const https = require('https');
const db = require('./database');
const { productPath, catalogPath, articlePath } = require('./seo');

// Ключ публичный по своей природе (лежит в /<KEY>.txt), поэтому хранится в коде.
// Сменить — задать INDEXNOW_KEY (8–128 символов: a-z, A-Z, 0-9, '-').
const KEY = (process.env.INDEXNOW_KEY || 'd035150ec25b242c01840d92526f117c').trim();
const ENDPOINT = 'https://api.indexnow.org/indexnow';
const FLUSH_DELAY_MS = 60 * 1000;
const MAX_PER_REQUEST = 10000; // лимит протокола

const SITE_URL = (process.env.SITE_URL || '').replace(/\/+$/, '');
const ENABLED =
  process.env.NODE_ENV === 'production' &&
  /^https:\/\//.test(SITE_URL) &&
  !/^(1|true|yes)$/i.test(process.env.SITE_NOINDEX || '') &&
  !/^(0|false|no|off)$/i.test(process.env.INDEXNOW || '');

const queue = new Set();
let timer = null;

function enqueue(paths) {
  if (!ENABLED) return;
  for (const p of paths) if (p) queue.add(SITE_URL + p);
  if (queue.size && !timer) timer = setTimeout(flush, FLUSH_DELAY_MS);
}

function post(urlList) {
  return new Promise((resolve) => {
    const body = JSON.stringify({
      host: new URL(SITE_URL).host,
      key: KEY,
      keyLocation: `${SITE_URL}/${KEY}.txt`,
      urlList,
    });
    const req = https.request(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) },
      timeout: 15000,
    }, (res) => {
      let txt = '';
      res.on('data', (c) => { if (txt.length < 500) txt += c; });
      res.on('end', () => {
        // 200 — принято, 202 — принято, ключ ещё проверяется. Остальное — ошибка.
        if (res.statusCode === 200 || res.statusCode === 202) {
          console.log(`IndexNow: отправлено ${urlList.length} URL (HTTP ${res.statusCode})`);
        } else {
          console.error(`IndexNow: HTTP ${res.statusCode} на ${urlList.length} URL: ${txt.trim().slice(0, 300)}`);
        }
        resolve();
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => { console.error('IndexNow: ошибка отправки:', e.message); resolve(); });
    req.end(body);
  });
}

async function flush() {
  timer = null;
  const all = [...queue];
  queue.clear();
  for (let i = 0; i < all.length; i += MAX_PER_REQUEST) {
    await post(all.slice(i, i + MAX_PER_REQUEST));
  }
}

// ---- адреса страниц, затронутых изменением ----
async function subPath(subId) {
  const s = await db.getAsync(
    'SELECT s.slug, c.slug AS cat FROM subcategories s JOIN categories c ON c.id = s.category_id WHERE s.id = ?', [subId]);
  return s ? catalogPath(s.cat, s.slug) : null;
}
async function catPath(catId) {
  const c = await db.getAsync('SELECT slug FROM categories WHERE id = ?', [catId]);
  return c ? catalogPath(c.slug) : null;
}

const RESOLVERS = {
  async products(id) {
    const p = await db.getAsync('SELECT id, name, slug, category_id, subcategory_id FROM products WHERE id = ?', [id]);
    if (!p) return [];
    // товар + листинги, где его карточка показывается
    return [productPath(p), await catPath(p.category_id), p.subcategory_id ? await subPath(p.subcategory_id) : null];
  },
  async categories(id) { return [await catPath(id)]; },
  async subcategories(id) { return [await subPath(id)]; },
  async articles(id) {
    const a = await db.getAsync('SELECT slug FROM articles WHERE id = ?', [id]);
    return a ? [articlePath(a), '/articles'] : [];
  },
};

const ROUTE = /^\/(products|categories|subcategories|articles)(?:\/(\d+))?\/?$/;

// app.use('/api/admin', indexnow.middleware()) — ДО объявления админских маршрутов.
function middleware() {
  return async (req, res, next) => {
    if (!ENABLED || !['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
    const m = ROUTE.exec(req.path);
    if (!m) return next();
    const [, type, idStr] = m;
    const resolve = RESOLVERS[type];
    let before = [];
    try { if (idStr) before = await resolve(idStr); } catch (e) { /* не мешаем запросу */ }

    // id нового объекта при POST берём из ответа { success, id }
    let newId = idStr;
    const origJson = res.json.bind(res);
    res.json = (body) => { if (!newId && body && body.id) newId = body.id; return origJson(body); };

    res.on('finish', async () => {
      if (res.statusCode >= 300) return;
      try {
        const after = newId ? await resolve(newId) : [];
        enqueue([...before, ...after]);
      } catch (e) { console.error('IndexNow: не удалось собрать URL:', e.message); }
    });
    next();
  };
}

module.exports = { KEY, ENABLED, middleware, enqueue, flush };
