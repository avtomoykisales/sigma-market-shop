/* ============================================================
   SIGMA MARKET — серверная SEO-обвязка
   Вставляет в <head> корректные <title>, description, canonical,
   Open Graph / Twitter и JSON-LD (Organization, WebSite, Product,
   BreadcrumbList) в зависимости от URL и query-параметров.
   Плюс генерация robots.txt и sitemap.xml.
   ============================================================ */
const db = require('./database');
const { queryProducts, applyDiscount } = require('./queries');

// Пред-запусковый режим: весь сайт закрыт от индексации (robots.txt + <meta robots>
// + заголовок X-Robots-Tag в server.js). Включается SITE_NOINDEX=1. Снять в день запуска.
const NOINDEX = /^(1|true|yes)$/i.test(process.env.SITE_NOINDEX || '');

// Яндекс.Метрика. Пусто (YM_ID='') — счётчик не вставляется.
const METRIKA_ID = (process.env.YM_ID != null ? String(process.env.YM_ID) : '112428503').trim();
// Вебвизор (запись сеансов посетителей) — тяжёлая штука: вешает слежение за каждым
// движением/кликом/скроллом по всей странице, заметно тормозит отклик на нажатия
// (INP). Выключен по умолчанию; включить явно — YM_WEBVISOR=1.
const YM_WEBVISOR = /^(1|true|yes)$/i.test(process.env.YM_WEBVISOR || '');
function metrikaTag() {
  if (!METRIKA_ID) return '';
  const tag = `https://mc.yandex.ru/metrika/tag.js?id=${METRIKA_ID}`;
  return `<link rel="preconnect" href="https://mc.yandex.ru" crossorigin>` +
    `<link rel="preload" as="script" href="${tag}">` +
    `<script>window.YM_ID=${JSON.stringify(METRIKA_ID)};` +
    `(function(m,e,t,r,i,k,a){m[i]=m[i]||function(){(m[i].a=m[i].a||[]).push(arguments)};` +
    `m[i].l=1*new Date();for(var j=0;j<e.scripts.length;j++){if(e.scripts[j].src===r){return;}}` +
    `k=e.createElement(t),a=e.getElementsByTagName(t)[0],k.async=1,k.src=r,a.parentNode.insertBefore(k,a)})` +
    `(window,document,'script','${tag}','ym');` +
    `ym(${METRIKA_ID},'init',{ssr:true,webvisor:${YM_WEBVISOR},clickmap:true,ecommerce:"dataLayer",` +
    `accurateTrackBounce:true,trackLinks:true});</script>` +
    `<noscript><div><img src="https://mc.yandex.ru/watch/${METRIKA_ID}" style="position:absolute;left:-9999px" alt=""></div></noscript>`;
}

// Google Ads (конверсии по рекламным кампаниям) и Google Analytics 4 (общая аналитика
// сайта) — разные теги Google, оба необязательны (пусто — не вставляется). Если задан
// хоть один, грузим библиотеку gtag.js один раз и настраиваем в ней оба счётчика сразу —
// именно так Google рекомендует подключать несколько тегов на одной странице.
const GADS_ID = (process.env.GADS_ID != null ? String(process.env.GADS_ID) : '').trim();
const GA4_ID = (process.env.GA4_ID != null ? String(process.env.GA4_ID) : '').trim();
function gadsTag() {
  const ids = [GADS_ID, GA4_ID].filter(Boolean);
  if (!ids.length) return '';
  return `<script async src="https://www.googletagmanager.com/gtag/js?id=${ids[0]}"></script>` +
    `<script>window.GADS_ID=${JSON.stringify(GADS_ID)};window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}` +
    `gtag('js',new Date());` + ids.map((id) => `gtag('config','${id}');`).join('') + `</script>`;
}

// Клик по номеру телефона или WhatsApp нигде не фиксировался — Google Ads видел только
// заявки из корзины, поэтому не было понятно, какие объявления приводят звонящих клиентов.
// Один обработчик на весь документ (вешается один раз, ловит и ссылки, добавленные позже
// через JS) шлёт в Google Ads конверсионное событие по клику на tel:/wa.me/whatsapp, сам
// переход по ссылке не трогает. Нужен только при включённом GADS_ID (иначе gtag не определён).
function clickTrackTag() {
  if (!GADS_ID) return '';
  return `<script>document.addEventListener('click',function(e){` +
    `var a=e.target.closest('a[href^="tel:"], a[href*="wa.me"], a[href*="whatsapp"]');` +
    `if(!a||typeof gtag!=='function')return;` +
    `var href=a.getAttribute('href')||'';` +
    `var isWa=/wa\\.me|whatsapp/i.test(href);` +
    `gtag('event','conversion',{send_to:isWa?'${GADS_ID}/JLTQCIn0vKsdENaK1rdE':'${GADS_ID}/xye4CIb0vKsdENaK1rdE',value:1.0,currency:'USD'});` +
    `},true);</script>`;
}

const SITE_NAME = 'SIGMA MARKET';

// Значки на карточке товара — тот же список и тот же формат (p.featured JSON-массивом
// ключей — товар может нести сразу несколько), что в public/index.html (cardHtml, клиент)
// и в чекбоксах fFeatured в админке; здесь — для серверной SSR-карточки (productCardHtml).
const BADGES = {
  hit: '⭐ Хит продаж',
  best: '🏆 Лучшая покупка',
  recommend: '👍 Рекомендуем',
  deal: '💰 Выгодная цена',
  gift: '🎁 +Подарок',
};
function featuredBadgesHtml(p, extra) {
  let keys = [];
  // Пока на товаре активна скидка/акция — обычные значки (Хит продаж, Выгодная цена и
  // т.п.) не показываем вообще, чтобы не спорили за внимание с бейджем скидки: скидка
  // и так самая сильная причина купить прямо сейчас.
  try { keys = Array.isArray(p.featured) ? p.featured : JSON.parse(p.featured || '[]'); } catch (e) {}
  // Исключение — "🎁" (ключ gift): не таблетка в общем столбике слева вверху, а отдельный
  // крупный значок в правом нижнем углу картинки (.card-gift). Это отдельное предложение,
  // а не "причина купить", поэтому он виден и при скидке.
  const giftHtml = keys.includes('gift') ? `<span class="card-gift" title="К товару — подарок">🎁</span>` : '';
  keys = p.old_price ? [] : keys.filter(k => k !== 'gift');
  if (!keys.length && !extra) return giftHtml;
  return `<div class="card-badges">${extra || ''}${keys.map(k => BADGES[k] ? `<span class="badge-hit badge-c-${k}">${BADGES[k]}</span>` : '').join('')}</div>${giftHtml}`;
}
// Бейдж для товара со скидкой, заданной процентом — отдельно от featuredBadgesHtml(extra),
// чтобы переиспользовать в карточке каталога и на странице товара одной функцией. Без
// конкретного числа ("% Скидка", не "−15%") — так короче и не нужно гадать, когда цифра
// не влезает на маленьком экране.
function discountBadgeHtml(p) {
  return p.discount_mode === 'percent' ? `<span class="badge-hit badge-discount">% Скидка</span>` : '';
}
// Диагональная лента в углу карточки — для скидки, заданной готовой ценой (без процента),
// вместо обычного бейджа: визуально отличает "обычную" % скидку от акции/спецпредложения.
function discountRibbonHtml(p) {
  return p.discount_mode === 'price' ? `<div class="card-ribbon"><span class="card-ribbon-icon">%</span>Акция</div>` : '';
}
// Пилюля "Экономия N ₸" рядом с ценой — абсолютная сумма скидки, одинаково для обоих
// способов её задать (и процент, и готовая цена сводятся к old_price/price).
function savePillHtml(p, cls) {
  if (!p.old_price) return '';
  return `<span class="${cls}">Экономия ${fmtPriceKzt(p.old_price - p.price)}</span>`;
}
function discountDayWord(n) {
  const n10 = n % 10, n100 = n % 100;
  if (n100 >= 11 && n100 <= 14) return 'дней';
  if (n10 === 1) return 'день';
  if (n10 >= 2 && n10 <= 4) return 'дня';
  return 'дней';
}
// Текст обратного отсчёта до конца скидки ("2 дня 12:30:15") — только если у скидки
// вообще есть дата окончания (discount_until пусто = "пока не отменят", считать нечего).
// Используется и здесь для начального SSR-значения, и в той же форме client-side
// (startCountdowns() в index.html), который досчитывает его на лету каждую секунду —
// по data-until атрибуту элемента, не трогая разметку.
function discountCountdownText(untilStr) {
  if (!untilStr) return null;
  const end = new Date(untilStr + 'T23:59:59');
  const ms = end - new Date();
  if (ms <= 0) return null;
  const sec = Math.floor(ms / 1000);
  const days = Math.floor(sec / 86400);
  const hours = Math.floor((sec % 86400) / 3600);
  const mins = Math.floor((sec % 3600) / 60);
  const secs = sec % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return days > 0
    ? `${days} ${discountDayWord(days)} ${pad(hours)}:${pad(mins)}:${pad(secs)}`
    : `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}
function countdownHtml(p, cls) {
  if (!p.old_price || !p.discount_until) return '';
  const txt = discountCountdownText(p.discount_until);
  if (!txt) return '';
  return `<div class="${cls}" data-until="${esc(p.discount_until)}">⏱ ${txt}</div>`;
}

const DEFAULT_TITLE =
  'SIGMA MARKET — оборудование для автомоек, СТО и клининга в Казахстане';

const DEFAULT_DESC =
  'SIGMA MARKET — продажа и поставка профессионального оборудования для автомоек, СТО и клининга. ' +
  'Автоматические и роботизированные мойки, поломоечные и подметальные машины, оборудование для СТО. ' +
  'Проектирование, монтаж и сервис по Казахстану с 2012 года.';
const ORG = {
  phone: '+7 (707) 420-20-03',
  phoneRaw: '+77074202003',
  email: 'avtomoyki.sales@gmail.com',
  locality: 'Алматы',
  street: 'пр-т Рыскулова 103/18Б, оф. 202',
  country: 'KZ',
};

function baseUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'https').split(',')[0].trim();
  return proto + '://' + req.get('host');
}

const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Миниатюра (до 500px) рядом с полноразмерным фото — см. makeThumb() в server.js.
// Карточки каталога/похожих товаров показывают фото шириной 180-250px, незачем
// качать туда версию до 1200px, нужную только на странице товара.
function thumbIconUrl(icon) {
  const dot = icon.lastIndexOf('.');
  return dot === -1 ? '/icons/' + icon : '/icons/' + icon.slice(0, dot) + '-thumb' + icon.slice(dot);
}

// Обрезать до n символов по границе слова, снять html-теги/переводы строк
function clip(s, n = 160) {
  s = String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  return s.slice(0, n - 1).replace(/[\s.,;:–—-]+\S*$/, '') + '…';
}
// Ручной SEO-текст из админки: отдаём КАК ЕСТЬ (только чистим теги/пробелы), без обрезки.
function clean(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

const jsonLd = (obj) =>
  `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;

// ---- ЧПУ ----
const TRANSLIT = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };
function slugName(s) {
  return String(s || '').toLowerCase()
    .replace(/[а-яё]/g, (ch) => (TRANSLIT[ch] != null ? TRANSLIT[ch] : ch))
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 70).replace(/-+$/, '');
}
function catalogPath(cat, sub) {
  if (!cat || cat === 'all') return '/catalog';
  return '/catalog/' + cat + (sub ? '/' + sub : '');
}
function productPath(p) {
  // p.slug — сохранённый при создании товара, не меняется при переименовании (см.
  // server.js). slugName(p.name) — запасной вариант для старых запросов, которые его
  // почему-то не выбрали (на случай, если где-то забыли добавить slug в SELECT).
  const slug = (p && p.slug) || (p && p.name ? slugName(p.name) : '');
  return '/product/' + p.id + (slug ? '-' + slug : '');
}
function articlePath(a) {
  return '/articles/' + a.slug;
}
// Старый ?category=/?product= → адрес нового формата (для 301)
async function legacyRedirect(req) {
  const q = req.query || {};
  if (q.product) {
    const p = await db.getAsync('SELECT id, name, slug FROM products WHERE id = ?', [q.product]);
    return p ? productPath(p) : null;
  }
  if (q.category) {
    const subs = String(q.subcategory || '').split(',').filter(Boolean);
    if (subs.length > 1) return '/catalog/' + q.category + '?subcategory=' + subs.join(',');
    return catalogPath(q.category, subs[0] || '');
  }
  return null;
}

function orgLd(base) {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: SITE_NAME,
    url: base + '/',
    logo: base + '/assets/icons/logo.png',
    foundingDate: '2012',
    email: ORG.email,
    telephone: ORG.phoneRaw,
    sameAs: ['https://www.instagram.com/b2btech.kz', 'https://www.youtube.com/@B2Btechkz'],
    address: {
      '@type': 'PostalAddress',
      addressCountry: ORG.country,
      addressLocality: ORG.locality,
      streetAddress: ORG.street,
    },
    contactPoint: {
      '@type': 'ContactPoint',
      telephone: ORG.phoneRaw,
      contactType: 'sales',
      areaServed: 'KZ',
      availableLanguage: ['ru', 'kk'],
    },
  };
}

function websiteLd(base) {
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: SITE_NAME,
    url: base + '/',
    inLanguage: 'ru',
    potentialAction: {
      '@type': 'SearchAction',
      target: base + '/?q={search_term_string}',
      'query-input': 'required name=search_term_string',
    },
  };
}

function breadcrumbLd(base, items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(([name, path], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name,
      item: base + path,
    })),
  };
}

// Список товаров на странице каталога/категории — для Google это "Carousel"
// (https://developers.google.com/search/docs/appearance/structured-data/carousel):
// перечисляем только url каждого товара, без дублирования цены/наличия — это уже
// подробно описано в Product/Offer на самой странице товара (см. productSeo). Если
// продублировать Offer тут же, цена может разойтись между двумя страницами при
// следующем изменении — это хуже, чем её не указывать второй раз.
function itemListLd(base, products) {
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    itemListElement: products.map((p, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      url: base + productPath(p),
    })),
  };
}

// LocalBusiness — офис в Алматы, для страниц «Контакты» и «О компании». Адрес и
// телефон — из ORG (как в Organization), часы — те же, что в таблице «График работы»
// на /contacts (Пн–Пт 09:00–18:00, перерыв 13:00–14:00, Сб–Вс выходной): если график
// поменяется, поправить и здесь.
function localBusinessLd(base) {
  const org = orgLd(base);
  const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'];
  return {
    '@context': 'https://schema.org',
    '@type': 'LocalBusiness',
    '@id': base + '/contacts#localbusiness',
    name: SITE_NAME,
    url: base + '/',
    image: base + '/assets/icons/about-photo.jpg',
    logo: org.logo,
    telephone: ORG.phoneRaw,
    email: ORG.email,
    address: org.address,
    areaServed: [
      { '@type': 'Country', name: 'Казахстан' },
      { '@type': 'Country', name: 'Кыргызстан' },
    ],
    openingHoursSpecification: [['09:00', '13:00'], ['14:00', '18:00']].map(([opens, closes]) => ({
      '@type': 'OpeningHoursSpecification',
      dayOfWeek: weekdays,
      opens,
      closes,
    })),
    sameAs: org.sameAs,
  };
}

// ---- VideoObject для роликов YouTube (видео товара, видео проектов подкатегории) ----
// Google требует у VideoObject name, thumbnailUrl и uploadDate. Дату публикации знает
// только YouTube, поэтому берём её со страницы самого ролика: один раз на ролик, в фоне
// (страницу не задерживаем), с кэшем в памяти. Пока данных нет (первый заход после
// перезапуска или YouTube не ответил) — разметку для ролика просто не выводим, а не
// подставляем выдуманную дату. warmVideoMeta() при старте сервера заранее подтягивает
// все ролики, так что к приходу робота кэш обычно уже заполнен.
const VIDEO_META = new Map();            // id -> { ok, name, description, uploadDate, duration, ts }
const VIDEO_TTL_MS = 7 * 24 * 3600e3;    // удачный ответ держим неделю
const VIDEO_RETRY_MS = 6 * 3600e3;       // неудачный — повторяем через 6 часов
const videoInflight = new Map();
function htmlUnesc(s) {
  return String(s || '')
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}
function fetchVideoMeta(id) {
  if (videoInflight.has(id)) return videoInflight.get(id);
  const job = (async () => {
    try {
      const r = await fetch('https://www.youtube.com/watch?v=' + encodeURIComponent(id) + '&hl=ru', {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SigmaMarketBot/1.0)', 'Accept-Language': 'ru' },
        signal: AbortSignal.timeout(10000),
      });
      const h = r.ok ? await r.text() : '';
      const pick = (...res) => {
        for (const re of res) { const m = h.match(re); if (m) return htmlUnesc(m[1]).trim(); }
        return '';
      };
      const uploadDate = pick(/itemprop="uploadDate" content="([^"]+)"/, /"uploadDate":"([^"]+)"/, /"publishDate":"([^"]+)"/);
      VIDEO_META.set(id, /^\d{4}-\d{2}-\d{2}/.test(uploadDate) ? {
        ok: true,
        uploadDate,
        name: pick(/<meta name="title" content="([^"]*)"/, /<meta property="og:title" content="([^"]*)"/),
        description: pick(/<meta name="description" content="([^"]*)"/, /<meta property="og:description" content="([^"]*)"/),
        duration: pick(/itemprop="duration" content="(PT[^"]+)"/),
        ts: Date.now(),
      } : { ok: false, ts: Date.now() });
    } catch (e) {
      VIDEO_META.set(id, { ok: false, ts: Date.now() });
    } finally {
      videoInflight.delete(id);
    }
  })();
  videoInflight.set(id, job);
  return job;
}
function videoMeta(id) {
  const m = VIDEO_META.get(id);
  if (!m || Date.now() - m.ts > (m.ok ? VIDEO_TTL_MS : VIDEO_RETRY_MS)) fetchVideoMeta(id);
  return m && m.ok ? m : null;
}
function videoLd(url, fallbackName, fallbackDesc) {
  const id = youtubeId(url);
  if (!id) return null;
  const m = videoMeta(id);
  if (!m) return null;
  const name = m.name || fallbackName;
  const o = {
    '@context': 'https://schema.org',
    '@type': 'VideoObject',
    name,
    description: clip(m.description || fallbackDesc || name, 300),
    thumbnailUrl: ['https://i.ytimg.com/vi/' + id + '/hqdefault.jpg'],
    uploadDate: m.uploadDate,
    embedUrl: 'https://www.youtube.com/embed/' + id,
    url: 'https://www.youtube.com/watch?v=' + id,
  };
  if (m.duration) o.duration = m.duration;
  return o;
}
function galleryVideoUrls(raw) {
  let items = [];
  try { items = JSON.parse(raw || '[]'); } catch {}
  return Array.isArray(items) ? items.filter((it) => it && it.type === 'video' && it.url).map((it) => it.url) : [];
}
// Прогрев кэша при старте: по очереди, с паузой, чтобы не долбить YouTube.
async function warmVideoMeta() {
  const prods = await db.allAsync(
    "SELECT DISTINCT youtube FROM products WHERE published = 1 AND youtube IS NOT NULL AND youtube <> ''");
  const subs = await db.allAsync(
    "SELECT gallery FROM subcategories WHERE published = 1 AND gallery LIKE '%video%'");
  const ids = new Set();
  for (const r of prods) { const id = youtubeId(r.youtube); if (id) ids.add(id); }
  for (const r of subs) for (const u of galleryVideoUrls(r.gallery)) { const id = youtubeId(u); if (id) ids.add(id); }
  let ok = 0;
  for (const id of ids) {
    if (!VIDEO_META.has(id)) await fetchVideoMeta(id);
    if (VIDEO_META.get(id) && VIDEO_META.get(id).ok) ok++;
    await new Promise((r) => setTimeout(r, 400));
  }
  console.log(`🎬 VideoObject: данные YouTube получены для ${ok} из ${ids.size} роликов`);
}

const STATIC_PAGES = {
  '/about.html': {
    crumb: 'О компании',
    title: 'Оборудование для автомоек, СТО и клининга в Казахстане | SIGMA MARKET',
    desc: 'SIGMA MARKET — продажа и поставка оборудования для автомоек, СТО и клининга в Казахстане. Автоматические и роботизированные мойки, поломоечные и подметальные машины, оборудование для СТО. Проектирование, комплектация, монтаж и сервис.',
  },

  '/delivery.html': {
    crumb: 'Доставка и оплата',
    title: 'Доставка и оплата оборудования для автомоек, СТО и клининга | SIGMA MARKET',
    desc: 'Условия доставки и оплаты оборудования для автомоек, СТО и клининга. Поставка профессионального оборудования по Казахстану, способы оплаты и гарантия',
  },

  '/contacts.html': {
    crumb: 'Контакты',
    title: 'Контакты SIGMA MARKET в Алматы | Автомойки, СТО и клининг',
    desc: 'Контакты SIGMA MARKET в Алматы: оборудование для автомоек, СТО и клининга. Телефон ' + ORG.phone + ', email ' + ORG.email + '. Адрес и часы работы.',
  },

 '/reviews.html': {
    crumb: 'Отзывы',
    title: 'Отзывы клиентов о SIGMA MARKET | Поставка, монтаж и сервис',
    desc: 'Отзывы клиентов SIGMA MARKET о поставке, монтаже и сервисном обслуживании оборудования для автомоек, СТО и клининга по Казахстану.',
  },

  '/privacy.html': {
    crumb: 'Политика конфиденциальности',
    title: 'Политика конфиденциальности | SIGMA MARKET',
    desc: 'Политика конфиденциальности SIGMA MARKET: какие данные собираются на сайте b2btech.kz, как используются и как их можно изменить или удалить.',
  },

  '/bonus-program.html': {
    crumb: 'Бонусная программа',
    title: 'Бонусная программа | SIGMA MARKET',
    desc: 'Условия бонусной программы SIGMA MARKET: как начисляются и списываются бонусные баллы за покупки на b2btech.kz.',
  },
};

// FAQ раздела — редактируется в админке (поле «FAQ» у категории/подкатегории),
// хранится в БД как JSON-массив пар [вопрос, ответ] (см. jsonFaq() в server.js).
function parseFaq(raw) {
  let items;
  try { items = JSON.parse(raw || '[]'); } catch { items = []; }
  return Array.isArray(items) ? items : [];
}

function faqLd(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map(([q, a]) => ({
      '@type': 'Question',
      name: q,
      acceptedAnswer: { '@type': 'Answer', text: a },
    })),
  };
}

// Та же разметка, что и renderCatalogFaq() в index.html рисует через JS. Приоритет —
// как у catalogAboutHtml(): FAQ подкатегории перекрывает FAQ категории, если задан.
async function catalogFaqHtml(catSlug, subSlug) {
  if (!catSlug || catSlug === 'all') return '';
  const cat = await db.getAsync('SELECT faq FROM categories WHERE slug = ?', [catSlug]);
  let faqRaw = (cat && cat.faq) || '[]';
  if (subSlug) {
    const sub = await db.getAsync('SELECT faq FROM subcategories WHERE slug = ?', [subSlug]);
    if (sub && sub.faq && sub.faq !== '[]') faqRaw = sub.faq;
  }
  const items = parseFaq(faqRaw);
  if (!items.length) return '';
  const rows = items.map(([q, a]) => `
    <details class="catalog-faq-item">
      <summary>${esc(q)}</summary>
      <div class="catalog-faq-answer"><p>${esc(a)}</p></div>
    </details>`).join('');
  return `<h2 class="catalog-faq-title">Часто задаваемые вопросы</h2>${rows}`;
}

const CAT_COPY = {
  avtomojka: {
    title: 'Оборудование для автомоек — купить в Казахстане | SIGMA MARKET',
    desc: 'Оборудование для автомоек: автоматические и роботизированные мойки, аппараты высокого давления, пеногенераторы, пылесосы, системы очистки и рециркуляции воды, оборудование для сушки. Поставка и монтаж по Казахстану.',
  },

  sto: {
    title: 'Оборудование для СТО и автосервиса — купить в Казахстане | SIGMA MARKET',
    desc: 'Оборудование для СТО и автосервиса: автоподъёмники, шиномонтажные и балансировочные станки, компрессоры, пневмоинструмент, оборудование для замены масла и технических жидкостей. Поставка по Казахстану.',
  },

  klining: {
    title: 'Оборудование для клининга — купить в Казахстане | SIGMA MARKET',
    desc: 'Профессиональное оборудование для клининга: поломоечные и подметальные машины, пылесосы, пылеводососы, экстракторы и аппараты высокого давления. Подбор, поставка и сервис по Казахстану.',
  },
};

// SEO-текст под товарами на /catalog (весь каталог, без фильтра по категории) — для
// остальных разделов такой текст берётся из description категории/подкатегории в БД
// (см. catalogAboutHtml), а у "всего каталога" своей записи в categories нет, поэтому
// текст здесь, тем же способом, что и CAT_COPY выше.
const ALL_CATALOG_ABOUT = `
<h2>Профессиональное оборудование для автомоек, СТО и клининга в Казахстане</h2>
<p>SIGMA MARKET — поставщик профессионального оборудования для автомоек, станций технического обслуживания (СТО), автосервисов и клининговых компаний. В нашем каталоге представлены моечные установки, аппараты высокого давления, поломоечные и подметальные машины, промышленные пылесосы, автосервисное оборудование и комплектующие.</p>
<p>Мы предлагаем комплексные решения для бизнеса: подбор оборудования, поставку, проектирование и монтаж автомоечных комплексов, пусконаладочные работы и сервисное обслуживание. Работаем с клиентами по всему Казахстану.</p>
<h3>Оборудование для автомоек</h3>
<p>В каталоге представлено <a href="/catalog/avtomojka">оборудование для автомоек</a> различной производительности и назначения:</p>
<ul>
<li><a href="/catalog/avtomojka/avtomaticheskie-moyki-dlya-gruzovyh-avtomobiley">Моечные комплексы для грузовиков, автобусов и спецтехники.</a></li>
<li><a href="/catalog/avtomojka/avtomaticheskie-moyki-dlya-mashin-robotizirovann">Автоматические бесконтактные, роботизированные, портальные и туннельные автомойки.</a></li>
<li><a href="/catalog/avtomojka/apparaty-vysokogo-davleniya-avd">Аппараты высокого давления (АВД) с подогревом и без подогрева воды.</a></li>
<li><a href="/catalog/avtomojka/professionalnye-pylesosy">Профессиональные пылесосы, пылеводососы, пеногенераторы и системы очистки воды.</a></li>
</ul>
<p>Подбираем оборудование для новых автомоечных комплексов и модернизации действующих объектов.</p>
<h3>Оборудование для СТО и автосервисов</h3>
<p>Раздел <a href="https://b2btech.kz/catalog/sto">оборудование для СТО и автосервиса</a>: <a href="https://b2btech.kz/catalog/sto/avtopodemniki-dlya-sto-i-avtoservisa">автоподъемники</a> (<a href="https://b2btech.kz/catalog/sto/dvuhstoechnye-podemniki">двухстоечные</a>, <a href="https://b2btech.kz/catalog/sto/chetyrehstoechnye-podemniki">четырехстоечные</a>, <a href="https://b2btech.kz/catalog/sto/nozhnichnye-podemniki-dlya-avto">ножничные</a>), <a href="https://b2btech.kz/catalog/sto/shinomontazhnoe-oborudovanie">шиномонтажное оборудование</a> и <a href="https://b2btech.kz/catalog/sto/balansirovochnye-stanki-dlya-shinomontazha">балансировочные станки</a> HOFMANN, <a href="https://b2btech.kz/catalog/sto/kompressory-porshnevye-vozdushnye">воздушные компрессоры</a>, <a href="https://b2btech.kz/catalog/sto/pressy-gidravlicheskie-dlya-sto-i-avtoservisa">гидравлические прессы</a>, <a href="https://b2btech.kz/catalog/sto/oborudovanie-dlya-zameny-masla-samoa">оборудование для замены масла</a>, <a href="https://b2btech.kz/catalog/sto/maslorazdatochnoe-oborudovanie">маслораздаточное оборудование</a> и <a href="https://b2btech.kz/catalog/sto/oborudovanie-dlya-konsistentnoy-smazki">нагнетатели консистентной смазки</a>.</p>
<p>Оборудование предназначено для оснащения станций технического обслуживания, шиномонтажных мастерских и автосервисных предприятий.</p>
<h3>Профессиональное оборудование для клининга</h3>
<p>В разделе <a href="/catalog/klining">оборудования для клининга</a> можно выбрать технику для профессиональной уборки коммерческих, промышленных и общественных помещений:</p>
<ul>
<li><a href="/catalog/klining/polomoechnye-mashiny">Поломоечные машины</a> — для влажной уборки полов в торговых центрах, складах, офисах и производственных помещениях.</li>
<li><a href="/catalog/klining/podmetalnye-mashiny">Подметальные машины</a> — для очистки больших площадей от пыли и мусора.</li>
<li><a href="/catalog/klining/professionalnye-pylesosy">Промышленные пылесосы</a> — для сбора сухих и влажных загрязнений.</li>
<li><a href="/catalog/klining/apparaty-vysokogo-davleniya-avd">Аппараты высокого давления, парогенераторы и профессиональное уборочное оборудование.</a></li>
</ul>
<p>В ассортименте представлены решения для клининговых компаний, гостиниц, торговых центров, логистических комплексов и производственных предприятий.</p>
<h3>Купить профессиональное оборудование с доставкой по Казахстану</h3>
<p>SIGMA MARKET предлагает оборудование для бизнеса с доставкой в Алматы, Астану, Шымкент, Караганду, Актобе, Атырау и другие города Казахстана.</p>
<p>Наши специалисты помогут подобрать технику с учётом площади объекта, интенсивности эксплуатации, производительности и бюджета.</p>
<p>Ознакомьтесь с каталогом, сравните характеристики и цены оборудования или свяжитесь с нами для получения консультации и коммерческого предложения.</p>
`.trim();

// ЕДИНЫЙ источник правды для <title>/<meta description> товара.
// Используется и сервером (productSeo ниже), и клиентом (через /api/products/:id → p.seo).
// Меняешь формулу — только здесь.
function productMeta(p) {
  return {
    title: p.seo_title
      ? clean(p.seo_title)
      : clean(p.name + ' купить в Казахстане | ' + SITE_NAME),

    description: p.seo_description
      ? clean(p.seo_description)
      : clean(
          'Купить ' +
          (p.name || p.subtitle || 'оборудование') +
          ' в Казахстане. Характеристики, комплектация, доставка, цена, поставка и сервис от ' +
          SITE_NAME + '.'
        ),
  };
}

async function productSeo(base, id, seo) {
  const p = await db.getAsync(
    `SELECT p.*, c.name AS category_name, c.slug AS category_slug,
            sc.name AS subcategory_name, sc.slug AS subcategory_slug, sc.parent_id AS subcategory_parent_id
     FROM products p JOIN categories c ON p.category_id = c.id
     LEFT JOIN subcategories sc ON p.subcategory_id = sc.id
     WHERE p.id = ? AND p.published = 1`, [id]);

  if (p) applyDiscount(p);
  if (!p) {
    seo.title = 'Страница не найдена — 404 | ' + SITE_NAME;
    seo.description = 'Запрошенный товар не найден — возможно, он был снят с продажи. Посмотрите каталог оборудования SIGMA MARKET.';
    seo.h1 = 'Страница не найдена';
    seo.robots = 'noindex, follow';
    seo.canonical = base + '/';
    seo.notFound = true;
    seo.view = 'notFound';
    return seo;
  }
  seo.view = 'product';
  seo.productRow = p;

  const meta = productMeta(p);
  seo.title = meta.title;
  seo.h1 = p.name;
  seo.description = meta.description;
  seo.canonical = base + productPath(p);

  let gallery = [];
  try { gallery = JSON.parse(p.images || '[]'); } catch {}
  gallery = [...new Set([p.icon, ...gallery].filter(Boolean))].map((f) => base + '/icons/' + f);
  if (gallery.length) seo.image = gallery[0];

  const product = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: seo.title,
    description: seo.description,
    // Google Merchant Center требует id/sku без пробелов (см. справку: "Не добавляйте
    // в значение идентификатора пробелы") — сам article на сайте (карточка, КП) остаётся
    // как есть, пробелы убираем только в значении, которое уходит в структурированные данные.
    sku: (p.article || String(p.id)).replace(/\s+/g, ''),
    // category сюда сознательно не пишем: Google принимает только значение из своего
    // официального классификатора (числовой ID или точный путь по-английски), а не
    // произвольное название подкатегории — с ним Search Console помечает поле как
    // недопустимое. Раз поле необязательное, лучше не указывать его, чем указывать неверно.
  };
  if (gallery.length) product.image = gallery;
  if (p.brand) product.brand = { '@type': 'Brand', name: p.brand };

  // Рейтинг из одобренных отзывов — показывает звёзды прямо в выдаче поиска.
  // Google требует, чтобы отзывы, на которых основан рейтинг, были видны на странице —
  // они и есть, в блоке отзывов на карточке товара (см. reviews в /api/products/:id).
  const approvedReviews = await db.allAsync(
    `SELECT name, rating, text, reply, created_at FROM reviews WHERE product_id = ? AND status = 'approved' ORDER BY id DESC`,
    [p.id]
  );
  seo.productReviews = approvedReviews;
  if (approvedReviews.length) {
    const avg = approvedReviews.reduce((s, r) => s + r.rating, 0) / approvedReviews.length;
    product.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: Math.round(avg * 10) / 10,
      reviewCount: approvedReviews.length,
    };
    product.review = approvedReviews.slice(0, 10).map((r) => ({
      '@type': 'Review',
      author: { '@type': 'Person', name: r.name },
      reviewRating: { '@type': 'Rating', ratingValue: r.rating, bestRating: 5, worstRating: 1 },
      reviewBody: r.text || undefined,
      datePublished: (r.created_at || '').replace(' ', 'T'),
    }));
  }

  if (!p.price_on_request && p.price > 0) {
    product.offers = {
      '@type': 'Offer',
      url: seo.canonical,
      priceCurrency: 'KZT',
      price: String(p.price),
      availability: p.in_stock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      seller: { '@type': 'Organization', name: SITE_NAME },
      // Условия возврата — профессиональное оборудование, это не ТНП: по закону «О защите прав
      // потребителей» товар надлежащего качества возврату/обмену не подлежит (см. текст на
      // странице «Доставка и оплата», раздел «Условия возврата» — структурированные данные
      // должны совпадать с тем, что реально написано на сайте). Исключение — заводской брак
      // по заключению сервисного центра, но это гарантийное право, а не выбор покупателя,
      // поэтому в hasMerchantReturnPolicy (она как раз про добровольный возврат) не отражается.
      hasMerchantReturnPolicy: {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: 'KZ',
        returnPolicyCategory: 'https://schema.org/MerchantReturnNotPermitted',
      },
    };

    // Бесплатная доставка — два реальных порога, оба указаны на странице «Доставка и
    // оплата» (delivery.html): по Алматы от 80 000 ₸, по всему Казахстану от суммы
    // из настроек (по умолчанию 2 000 000 ₸). Ниже 80 000 ₸ стоимость рассчитывается
    // индивидуально транспортной компанией — фиксированного числа нет, а Google требует
    // конкретную ставку, поэтому для таких товаров shippingDetails не даём вовсе:
    // лучше промолчать, чем указать заведомо неверную стоимость.
    const almatyFreeThreshold = 80000;
    let freeDeliveryThreshold = 2000000;
    try {
      const kpRow = await db.getAsync(`SELECT value FROM settings WHERE key = 'kp'`);
      const kpCfg = kpRow && JSON.parse(kpRow.value || '{}');
      if (kpCfg && kpCfg.freeDeliveryThreshold) freeDeliveryThreshold = Number(kpCfg.freeDeliveryThreshold);
    } catch {}
    if (p.price >= freeDeliveryThreshold) {
      product.offers.shippingDetails = {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: '0', currency: 'KZT' },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'KZ' },
        deliveryTime: {
          '@type': 'ShippingDeliveryTime',
          handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
          transitTime: { '@type': 'QuantitativeValue', minValue: 3, maxValue: 7, unitCode: 'DAY' },
        },
      };
    } else if (p.price >= almatyFreeThreshold) {
      product.offers.shippingDetails = {
        '@type': 'OfferShippingDetails',
        shippingRate: { '@type': 'MonetaryAmount', value: '0', currency: 'KZT' },
        shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'KZ', addressRegion: 'Алматы' },
        deliveryTime: {
          '@type': 'ShippingDeliveryTime',
          handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' },
          transitTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: 3, unitCode: 'DAY' },
        },
      };
    }
    // "Цена по запросу" — offers намеренно не добавляем: указать его без price Google не
    // принимает (price там обязателен, сам проверял через Rich Results Test), а выдумывать
    // цену нельзя. Из-за этого GSC будет жаловаться на отсутствие offers/review/
    // aggregateRating у этих товаров — это ожидаемо и закрывается только настоящими
    // отзывами покупателей (aggregateRating/review), другого честного пути нет.
  }

  const crumbs = [['Главная', '/'], ['Товары и услуги', '/catalog'],
    [p.category_name, catalogPath(p.category_slug)]];
  if (p.subcategory_slug) {
    for (const [pName, pPath] of await subcatChain(
        { parent_id: p.subcategory_parent_id }, p.category_slug)) crumbs.push([pName, pPath]);
    crumbs.push([p.subcategory_name, catalogPath(p.category_slug, p.subcategory_slug)]);
  }
  crumbs.push([p.name, productPath(p)]);

  seo.jsonld.push(product, breadcrumbLd(base, crumbs));
  // Видеообзор товара (вкладка «Видео» на странице товара)
  const video = p.youtube ? videoLd(p.youtube, 'Видеообзор: ' + p.name, seo.description) : null;
  if (video) seo.jsonld.push(video);
  return seo;
}

// ЕДИНЫЙ источник правды для <title>/<meta description> статьи — тем же способом,
// что productMeta() выше: используется и сервером (articleSeo), и клиентом (через
// /api/articles/:slug → a.seo) при SPA-переходе, чтобы формула была ровно одна.
function articleMeta(a) {
  return {
    title: a.seo_title ? clean(a.seo_title) : clean(a.title + ' | ' + SITE_NAME),
    description: a.seo_description ? clean(a.seo_description) : clip(a.excerpt || a.content, 160),
  };
}

async function articleListSeo(base, seo) {
  seo.title = 'Статьи и обзоры оборудования — ' + SITE_NAME;
  seo.description = 'Статьи и обзоры о выборе профессионального оборудования для автомоек, СТО и клининга: как подобрать, сравнение моделей, ответы на частые вопросы покупателей.';
  seo.h1 = 'Статьи';
  seo.canonical = base + '/articles';
  seo.jsonld.push(breadcrumbLd(base, [['Главная', '/'], ['Статьи', '/articles']]));
  seo.view = 'articles';
  return seo;
}

async function articleSeo(base, slug, seo) {
  const a = await db.getAsync('SELECT * FROM articles WHERE slug = ? AND published = 1', [slug]);
  if (!a) {
    seo.title = 'Страница не найдена — 404 | ' + SITE_NAME;
    seo.description = 'Запрошенная статья не найдена — возможно, она была удалена. Посмотрите другие статьи SIGMA MARKET.';
    seo.h1 = 'Страница не найдена';
    seo.robots = 'noindex, follow';
    seo.canonical = base + '/articles';
    seo.notFound = true;
    seo.view = 'notFound';
    return seo;
  }
  seo.view = 'article';
  seo.articleRow = a;
  seo.articleComments = await db.allAsync(
    `SELECT name, text, reply, created_at FROM article_comments WHERE article_id = ? AND status = 'approved' ORDER BY id DESC`,
    [a.id]
  );

  const meta = articleMeta(a);
  seo.title = meta.title;
  seo.h1 = a.title;
  seo.description = meta.description;
  seo.canonical = base + articlePath(a);
  if (a.cover) seo.image = base + '/icons/' + a.cover;

  seo.jsonld.push(breadcrumbLd(base, [['Главная', '/'], ['Статьи', '/articles'], [a.title, articlePath(a)]]));
  seo.jsonld.push({
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: a.title,
    description: meta.description,
    url: seo.canonical,
    // даты в БД — UTC без зоны; дата публикации меняется в админке, поэтому
    // dateModified не может быть раньше неё
    datePublished: a.created_at ? a.created_at.replace(' ', 'T') + 'Z' : undefined,
    dateModified: (() => {
      const m = [a.updated_at, a.created_at].filter(Boolean).sort().pop();
      return m ? m.replace(' ', 'T') + 'Z' : undefined;
    })(),
    image: a.cover ? [base + '/icons/' + a.cover] : undefined,
    publisher: { '@type': 'Organization', name: SITE_NAME, logo: { '@type': 'ImageObject', url: base + '/assets/icons/logo.png' } },
    author: { '@type': 'Organization', name: SITE_NAME },
  });
  // FAQ статьи (поле «FAQ» в редакторе статьи) — те же вопросы видны блоком под текстом
  // (articleFaqHtml), Google требует, чтобы FAQPage совпадал с видимым содержимым.
  const faqItems = parseFaq(a.faq);
  if (faqItems.length) seo.jsonld.push(faqLd(faqItems));
  return seo;
}

async function categorySeo(base, slug, subSlug, seo) {
  const cat = await db.getAsync('SELECT * FROM categories WHERE slug = ? AND published = 1', [slug]);
  if (!cat) {
    seo.title = 'Страница не найдена — 404 | ' + SITE_NAME;
    seo.description = 'Запрошенный раздел каталога не найден. Посмотрите каталог оборудования SIGMA MARKET.';
    seo.h1 = 'Страница не найдена';
    seo.robots = 'noindex, follow';
    seo.canonical = base + '/catalog';
    seo.notFound = true;
    seo.view = 'notFound';
    return seo;
  }
  seo.view = 'catalog';

  const subs = String(subSlug || '').split(',').filter(Boolean);
  let sub = null;
  if (subs.length === 1) {
    sub = await db.getAsync(
      'SELECT * FROM subcategories WHERE slug = ? AND category_id = ? AND published = 1', [subs[0], cat.id]);
    // указана ровно одна подкатегория, и такой не существует — это 404, а не тихий
    // показ родительской категории (раньше отдавали 200 с любым выдуманным слагом).
    if (!sub) {
      seo.title = 'Страница не найдена — 404 | ' + SITE_NAME;
      seo.description = 'Запрошенный раздел каталога не найден. Посмотрите каталог оборудования SIGMA MARKET.';
      seo.h1 = 'Страница не найдена';
      seo.robots = 'noindex, follow';
      seo.canonical = base + '/catalog';
      seo.notFound = true;
      seo.view = 'notFound';
      return seo;
    }
    // подкатегория без товаров в поддереве — не индексируем (учитываем и товары,
    // у которых эта подкатегория — дополнительная, см. product_extra_categories)
    const n = await db.getAsync(
      `WITH RECURSIVE tree(id) AS (
         SELECT id FROM subcategories WHERE id = ?
         UNION ALL SELECT s.id FROM subcategories s JOIN tree t ON s.parent_id = t.id
       ) SELECT COUNT(DISTINCT pid) AS c FROM (
         SELECT id AS pid FROM products WHERE subcategory_id IN (SELECT id FROM tree) AND published = 1
         UNION
         SELECT pec.product_id AS pid FROM product_extra_categories pec
         JOIN products xp ON xp.id = pec.product_id
         WHERE pec.subcategory_id IN (SELECT id FROM tree) AND xp.published = 1
       )`, [sub.id]);
    if (!n || !n.c) seo.robots = 'noindex, follow';
  }

  const copy = CAT_COPY[slug] || {};
  // Отдельный H1 из админки, если задан; иначе — название раздела
  seo.h1 = sub ? ((sub.h1 || '').trim() || sub.name) : ((cat.h1 || '').trim() || cat.name);
  if (sub) {
    seo.title = sub.seo_title
      ? clean(sub.seo_title)
      : clean(sub.name + ' — ' + cat.name + ' | ' + SITE_NAME);
    seo.description = sub.seo_description
      ? clean(sub.seo_description)
      : clip(sub.description ||
          (sub.name + ' — ' + cat.name.toLowerCase() + '. Поставка, монтаж и сервис по Казахстану от ' + SITE_NAME + '.'), 175);
    seo.canonical = base + catalogPath(slug, sub.slug);
    if (sub.icon) seo.image = /^https?:/.test(sub.icon) ? sub.icon : base + '/icons/' + sub.icon;
    else if (cat.icon) seo.image = /^https?:/.test(cat.icon) ? cat.icon : base + '/icons/' + cat.icon;
  } else {
    seo.title = cat.seo_title
      ? clean(cat.seo_title)
      : (copy.title || (cat.name + ' — ' + SITE_NAME));
    seo.description = cat.seo_description
      ? clean(cat.seo_description)
      : (copy.desc || clip(cat.description ||
          (cat.name + '. Профессиональное оборудование от ' + SITE_NAME + '. Поставка по Казахстану.'), 175));
    seo.canonical = base + catalogPath(slug);
    if (subs.length > 1) seo.robots = 'noindex, follow';
    if (cat.icon) seo.image = /^https?:/.test(cat.icon) ? cat.icon : base + '/icons/' + cat.icon;
  }

  const crumbs = [['Главная', '/'], ['Товары и услуги', '/catalog'],
    [cat.name, catalogPath(slug)]];
  const chain = sub ? await subcatChain(sub, slug) : [];
  if (sub) {
    for (const [pName, pSlug] of chain) crumbs.push([pName, pSlug]);
    crumbs.push([sub.name, catalogPath(slug, sub.slug)]);
  }
  // Строка хлебных крошек под H1 — та же разметка, что собирает updateBreadcrumb()
  // в public/js/app.js (менять вместе!). Раньше она появлялась только после JS и
  // сдвигала каталог вниз на строку.
  {
    const sep = ' <span style="color:#9aa39a">›</span> ';
    const cs = esc(slug);
    const parts = [
      '<a href="/" onclick="showHome();return false">Главная</a>',
      '<a href="/catalog" onclick="showCatalog(\'all\');return false">Каталог</a>',
      sub ? `<a href="/catalog/${cs}" onclick="showCatalog('${cs}');return false">${esc(cat.name)}</a>` : esc(cat.name),
    ];
    for (const [pName, pPath] of chain) {
      const pSlug = esc(pPath.split('/').filter(Boolean).pop());
      parts.push(`<a href="/catalog/${cs}/${pSlug}" onclick="pickSubcat('${pSlug}');return false">${esc(pName)}</a>`);
    }
    if (sub) parts.push(esc(sub.name));
    seo.crumbTrailHtml = parts.join(sep);
  }
  seo.jsonld.push(breadcrumbLd(base, crumbs));
  const faqItems = parseFaq((sub && sub.faq) || cat.faq);
  if (faqItems.length) seo.jsonld.push(faqLd(faqItems));
  // Видео реализованных проектов (блок «Фото и видео проектов» — есть только у подкатегории)
  if (sub) {
    for (const u of galleryVideoUrls(sub.gallery)) {
      const v = videoLd(u, 'Наш проект: ' + sub.name, '');
      if (v) seo.jsonld.push(v);
    }
  }

  // ItemList — список товаров раздела для Google (см. itemListLd). Не нужен на
  // странице, которую и так просим не индексировать (пустая/составная подкатегория) —
  // незачем звать лишний запрос ради данных, которые Google всё равно не возьмёт.
  if (seo.robots !== 'noindex, follow') {
    const listing = await queryProducts({
      category: slug, subcategory: sub ? sub.slug : '', page: 1, limit: 100, sort: 'default',
    });
    if (listing.products.length) seo.jsonld.push(itemListLd(base, listing.products));
  }

  return seo;
}

// Цепочка родительских подкатегорий (от верхней к нижней), без самой sub
async function subcatChain(sub, catSlug) {
  const out = [];
  let cur = sub;
  const seen = new Set();
  while (cur && cur.parent_id && !seen.has(cur.parent_id)) {
    seen.add(cur.parent_id);
    const par = await db.getAsync('SELECT id, name, slug, parent_id FROM subcategories WHERE id = ?', [cur.parent_id]);
    if (!par) break;
    out.unshift([par.name, catalogPath(catSlug, par.slug)]);
    cur = par;
  }
  return out;
}

/* Собрать SEO-контекст для страницы. relPath — как в middleware ("/index.html", "/about.html"…) */
async function build(req, relPath, opts = {}) {
  const base = baseUrl(req);
  const q = req.query || {};
  const seo = {
    title: DEFAULT_TITLE,
    description: DEFAULT_DESC,
    canonical: base + (relPath === '/index.html' ? '/' : req.path),
    robots: 'index, follow',
    image: base + '/assets/icons/about-photo.jpg',
    jsonld: [orgLd(base), websiteLd(base)],
  };

  // ---- ЧПУ ----
  const pathname = decodeURIComponent(req.path);
  let mp = pathname.match(/^\/product\/(\d+)/);
  if (mp) return productSeo(base, mp[1], seo);
  let mc = pathname.match(/^\/catalog(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/);
  if (mc) {
    if (!mc[1]) {   // /catalog — весь каталог
      seo.title = 'Оборудование для автомоек, СТО и клининга в Казахстане | ' + SITE_NAME;
      seo.h1 = 'Каталог оборудования для автомоек, СТО и клининга';
      seo.canonical = base + '/catalog';
      seo.jsonld.push(breadcrumbLd(base, [['Главная', '/'], ['Товары и услуги', '/catalog']]));
      seo.view = 'catalog';
      return seo;
    }
    return categorySeo(base, mc[1], mc[2] || q.subcategory || '', seo);
  }
  let maArt = pathname.match(/^\/articles(?:\/([^/]+))?\/?$/);
  if (maArt) {
    if (!maArt[1]) return articleListSeo(base, seo);
    return articleSeo(base, maArt[1], seo);
  }

  if (opts.softFallback && req.path !== '/') {
    seo.title = 'Страница не найдена — 404 | ' + SITE_NAME;
    seo.description = 'Запрошенная страница не существует или была перемещена. Посмотрите каталог оборудования SIGMA MARKET.';
    seo.h1 = 'Страница не найдена';
    seo.robots = 'noindex, follow';
    seo.canonical = base + '/';
    seo.notFound = true;
    seo.view = 'notFound';
    return seo;
  }

  if (relPath === '/index.html') {
    if (q.product) return productSeo(base, q.product, seo);
    if (q.category) return categorySeo(base, q.category, q.subcategory, seo);
    if (q.q) {
      seo.title = clean('Поиск: ' + q.q + ' — ' + SITE_NAME);
      seo.description = 'Результаты поиска по каталогу SIGMA MARKET: ' + clip(q.q, 80) + '.';
      seo.h1 = clip('Поиск: ' + q.q, 80);
      seo.robots = 'noindex, follow';
      seo.canonical = base + '/';
      seo.view = 'catalog';
      return seo;
    }
    seo.h1kind = 'home';
    seo.jsonld.push(breadcrumbLd(base, [['Главная', '/']]));
    seo.view = 'home';
    return seo;
  }

  if (relPath === '/account.html') {
    seo.title = 'Личный кабинет — ' + SITE_NAME;
    seo.robots = 'noindex, nofollow';
    return seo;
  }

  if (relPath === '/checkout.html') {
    seo.title = 'Оформление заказа — ' + SITE_NAME;
    seo.robots = 'noindex, nofollow';
    return seo;
  }

  if (relPath === '/payment-result.html') {
    seo.title = 'Результат оплаты — ' + SITE_NAME;
    seo.robots = 'noindex, nofollow';
    return seo;
  }

  const st = STATIC_PAGES[relPath];
  if (st) {
    seo.title = st.title;
    seo.description = st.desc;
    seo.canonical = base + req.path.replace(/\.html$/, '');
    seo.jsonld.push(breadcrumbLd(base, [['Главная', '/'], [st.crumb, seo.canonical.replace(base, '')]]));
    if (relPath === '/contacts.html' || relPath === '/about.html') seo.jsonld.push(localBusinessLd(base));
  }
  return seo;
}

function renderHead(seo) {
  if (NOINDEX) seo.robots = 'noindex, nofollow';   // пред-запусковый режим
  const t = esc(seo.title);
  const d = esc(seo.description);
  const url = esc(seo.canonical);
  const img = esc(seo.image);
  const tags = [
    `<link rel="icon" href="/assets/icons/favicon-square.png">`,
    `<link rel="apple-touch-icon" href="/assets/icons/favicon-square.png">`,
    `<meta name="facebook-domain-verification" content="4cvq63m9vy5d97yxue2tmn26s7eza4" />`,
    `<meta name="description" id="metaDescription" content="${d}">`,
    `<meta name="robots" content="${esc(seo.robots)}">`,
    `<link rel="canonical" id="linkCanonical" href="${url}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${SITE_NAME}">`,
    `<meta property="og:locale" content="ru_RU">`,
    `<meta property="og:title" content="${t}">`,
    `<meta property="og:description" content="${d}">`,
    `<meta property="og:url" content="${url}">`,
    `<meta property="og:image" content="${img}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${t}">`,
    `<meta name="twitter:description" content="${d}">`,
    `<meta name="twitter:image" content="${img}">`,
    `<meta name="theme-color" content="#1B6B37">`,
  ];
  if (NOINDEX) tags.push(`<script>window.SITE_NOINDEX=1</script>`); // чтобы SPA не перезаписал <meta robots>
  for (const obj of seo.jsonld || []) tags.push(jsonLd(obj));
  return tags.join('\n');
}

/* Перетегировать/переписать <h1 id="..."> в статичном html (SPA-заглушка index.html) */
function setH1(html, id, tag, text) {
  const re = new RegExp(`<h1([^>]*\\bid="${id}"[^>]*)>([\\s\\S]*?)<\\/h1>`, 'i');
  return html.replace(re, (m, attrs, inner) =>
    `<${tag}${attrs}>${text != null ? esc(text) : inner}</${tag}>`);
}

// ---- SSR-заглушки для контента, который обычно рисует клиентский JS ----
// Google Search Console (инструмент проверки URL) иногда снимает снимок страницы
// раньше, чем успевает отработать fetch('/api/categories')/fetch('/api/products') —
// в снимке эти блоки выглядят пустыми. Живых посетителей это не касается (JS
// подставляет всё за доли секунды), но чтобы не зависеть от таймингов чужого
// инструмента, отдаём первую порцию категорий/товаров сразу в HTML с сервера.
// Клиентский JS при загрузке всё равно перерисует эти блоки как обычно.
function catEmoji(slug) {
  return { avtomoyki: '🚗', sto: '🔧', klining: '🧹', voda: '💧', aksessuary: '⚙️', promyshlennoe: '🏭' }[slug] || '📦';
}
function catIconUrl(icon) {
  if (!icon) return '/assets/icons/cat-wash.png';
  return /^https?:|^\//.test(icon) ? icon : '/icons/' + icon;
}
function catThumbUrl(icon) {
  return !icon || /^https?:|^\//.test(icon) ? catIconUrl(icon) : thumbIconUrl(icon);
}
function fmtPriceKzt(n) {
  n = Math.round(Number(n) || 0);
  if (!n) return '0 ₸';
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' ₸';
}
function productCardHtml(p, idx) {
  // Сетка каталога на десктопе — несколько колонок в ряд, так что LCP-элементом
  // страницы может оказаться не только самая первая карточка, а любая из первой
  // видимой строки (DevTools Performance находил именно такой случай — "ленивая"
  // карточка не под индексом 0). Не ленивые — первые 4 (с запасом на самую широкую
  // сетку), а fetchpriority="high" — только у настоящей первой (один кандидат на LCP).
  const isFirst = idx === 0;
  const eager = typeof idx === 'number' && idx < 4;
  const imgHtml = p.icon
    ? (isFirst
        ? `<img src="${esc(thumbIconUrl(p.icon))}" alt="${esc(p.name)}" fetchpriority="high" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${esc(p.icon)}'">`
        : eager
        ? `<img src="${esc(thumbIconUrl(p.icon))}" alt="${esc(p.name)}" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${esc(p.icon)}'">`
        : `<img src="${esc(thumbIconUrl(p.icon))}" alt="${esc(p.name)}" loading="lazy" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${esc(p.icon)}'">`)
    : `<span class="card-emoji">${catEmoji(p.category_slug)}</span>`;
  const priceHtml = p.price_on_request
    ? `<div class="card-price-request">Цена по запросу</div>`
    : p.price ? `<div class="card-price-block">
        ${p.old_price ? `<div class="card-price-old">${fmtPriceKzt(p.old_price)}</div>` : ''}
        <span class="card-price${p.old_price ? ' card-price-sale' : ''}">${fmtPriceKzt(p.price)}</span>
      </div>`
    : `<div class="card-price-request">Уточните цену</div>`;
  // Товары "по запросу" тоже можно класть в корзину — renderCart()/submitOrder() в
  // index.html уже давно считают их отдельно ("+ по запросу" в итоге, price:0 в заявке),
  // так что отдельная кнопка "Запросить цену" тут больше не нужна: узнать цену можно,
  // оформив заявку из корзины, как и для обычных товаров.
  // Корзина — в localStorage клиента, здесь на сервере её не видно, поэтому состояние
  // "уже в корзине" эта кнопка не знает (как и раньше) — сразу после загрузки страницы
  // её подменит cardHtml() в index.html, которая это состояние уже учитывает.
  const addBtn = `<button class="btn-buy" data-id="${p.id}" onclick="event.stopPropagation();catalogToggleCart(${p.id})">В корзину</button>`;
  const favBtn = `<button class="card-fav" title="В избранное" onclick="event.stopPropagation();toggleFav(${p.id})">♡</button>`;
  const cmpBtn = `<label class="card-compare" onclick="event.stopPropagation()"><input type="checkbox" onchange="toggleCompare(${p.id})"> Сравнить</label>`;
  const url = productPath(p);
  // Таймер до конца скидки — там же, где бейдж/лента скидки (над картинкой), а не
  // отдельной строкой ниже: это одно и то же сообщение "скидка ограничена по времени".
  // Для процентного бейджа — в том же столбике слева; для ленты "Акция" угол уже занят
  // диагональю, поэтому таймер уходит в свободный угол справа (под сердечком).
  const isRibbon = p.discount_mode === 'price';
  const badgesHtml = featuredBadgesHtml(p, discountBadgeHtml(p) + (isRibbon ? '' : countdownHtml(p, 'card-countdown')));
  const ribbonHtml = discountRibbonHtml(p);
  const ribbonCountdownHtml = isRibbon ? countdownHtml(p, 'card-countdown card-countdown-corner') : '';
  return `<div class="product-card${(badgesHtml || ribbonHtml) ? ' featured' : ''}" onclick="openModal(${p.id})">
    ${ribbonHtml}
    <div class="card-img-wrap">
      ${badgesHtml}
      ${ribbonCountdownHtml}
      ${favBtn}
      ${imgHtml}
    </div>
    <div class="card-body">
      ${p.brand ? `<div class="card-brand">${esc(p.brand)}</div>` : ''}
      <a class="card-name" href="${url}" onclick="event.stopPropagation();openModal(${p.id});return false;">${esc(p.name)}</a>
      ${p.article ? `<div class="card-article">Арт: ${esc(p.article)}</div>` : ''}
    </div>
    <div class="card-footer-row">
      ${priceHtml}
      <div class="card-footer-right">
        ${savePillHtml(p, 'card-save-pill')}
        <a class="btn-detail" href="${url}" onclick="event.stopPropagation();openModal(${p.id});return false;">Подробнее <svg viewBox="0 0 24 24" fill="#087737" aria-hidden="true"><path fill-rule="evenodd" d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24ZM6.5 11.3h8.7l-3-3 1-1L17.9 12l-4.7 4.7-1-1 3-3H6.5Z"/></svg></a>
      </div>
    </div>
    <div class="card-actions-row">${addBtn}${cmpBtn}</div>
  </div>`;
}

// Основной контент карточки товара (заголовок, галерея, описание, цена, характеристики) —
// сейчас в HTML с сервера нет даже <h1> товара, весь блок рисует showProduct() в product.js
// уже после fetch('/api/products/:id'). Даём упрощённую версию сразу в разметке.
function pvBreadcrumbHtml(p) {
  const S = ' <span class="crumb-sep">›</span> ';
  let crumb = `<a href="/catalog">Товары и услуги</a>` +
    S + `<a href="${catalogPath(p.category_slug)}">${esc(p.category_name)}</a>`;
  if (p.subcategory_slug) {
    crumb += S + `<a href="${catalogPath(p.category_slug, p.subcategory_slug)}">${esc(p.subcategory_name)}</a>`;
  }
  crumb += S + `<span class="crumb-current">${esc(p.name)}</span>`;
  return crumb;
}

function pvStars(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }
function pvReviewWord(n) {
  const n10 = n % 10, n100 = n % 100;
  if (n100 >= 11 && n100 <= 14) return 'отзывов';
  if (n10 === 1) return 'отзыв';
  if (n10 >= 2 && n10 <= 4) return 'отзыва';
  return 'отзывов';
}
function pvReviewDateFmt(s) {
  const d = new Date(String(s || '').replace(' ', 'T') + 'Z');
  return isNaN(d) ? '' : d.toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' });
}
// Тот же список отзывов, что уже используется для JSON-LD (aggregateRating/review) —
// Google должен видеть эти отзывы и в самом тексте страницы, не только в разметке.
function pvReviewsHtml(reviews) {
  const rows = reviews || [];
  const avg = rows.length ? Math.round((rows.reduce((s, r) => s + r.rating, 0) / rows.length) * 10) / 10 : 0;
  const summaryHtml = rows.length
    ? `<div class="pv-rating-summary">
         <span class="stars" aria-label="${avg} из 5">${pvStars(Math.round(avg))}</span>
         <span class="pv-rating-count">${avg} · ${rows.length} ${pvReviewWord(rows.length)}</span>
       </div>` : '';
  const listHtml = rows.length
    ? `<div class="pv-review-list">${rows.map((r) => `
        <article class="review-card">
          <div class="stars" aria-label="${r.rating} из 5">${pvStars(r.rating)}</div>
          ${r.text ? `<p>${esc(r.text)}</p>` : ''}
          <div class="review-author">${esc(r.name)} <span class="pv-review-date">· ${pvReviewDateFmt(r.created_at)}</span></div>
          ${r.reply ? `<div class="review-reply"><b>Ответ SIGMA MARKET:</b> ${esc(r.reply)}</div>` : ''}
        </article>`).join('')}</div>`
    : `<p class="pv-review-empty">Отзывов пока нет — будьте первым!</p>`;
  return `<div class="pv-reviews" id="pvReviews"><h3>Отзывы</h3>${summaryHtml}${listHtml}</div>`;
}

// Те же иконки, что в public/js/product.js (PV_ICON_CART/PV_ICON_KP) — скопированы, а не
// импортированы, т.к. один файл выполняется в браузере, другой на сервере.
const PV_ICON_KP = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><path d="M12 11v6"/><path d="M9 14l3 3 3-3"/></svg>';
const PV_ICON_CART = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>';

function productViewHtml(p, reviews, settings) {
  let specs = p.specs;
  if (typeof specs === 'string') { try { specs = JSON.parse(specs); } catch { specs = {}; } }

  let gallery = [];
  try { gallery = JSON.parse(p.images || '[]'); } catch {}
  gallery = [...new Set([p.icon, ...gallery].filter(Boolean))];

  const pvIsRibbon = p.discount_mode === 'price';
  const pvBadgesHtml = featuredBadgesHtml(p, discountBadgeHtml(p) + (pvIsRibbon ? '' : countdownHtml(p, 'pv-countdown')));
  const pvRibbonHtml = discountRibbonHtml(p);
  const pvRibbonCountdownHtml = pvIsRibbon ? countdownHtml(p, 'pv-countdown card-countdown-corner') : '';
  // Лента рисуется вне .pv-img (своей overflow:hidden-рамки у картинки), сразу в
  // .pv-gallery — см. тот же приём и его причину в productCardHtml/cardHtml:
  // так 3D-тень и уголки ленты не обрезаются, а ложатся поверх рамки блока.
  const galleryHtml = (gallery.length
    ? `<div class="pv-img">${pvBadgesHtml}${pvRibbonCountdownHtml}<img src="/icons/${esc(gallery[0])}" alt="${esc(p.name)}" fetchpriority="high"></div>`
    : `<div class="pv-img">${pvBadgesHtml}${pvRibbonCountdownHtml}<span style="font-size:90px">${catEmoji(p.category_slug)}</span></div>`)
    + pvRibbonHtml;

  const priceHtml = p.price_on_request
    ? `<div class="pv-price-req">Цена по запросу — итоговая стоимость зависит от комплектации</div>`
    : p.price ? `<div class="pv-price-block">
        ${p.old_price ? `<div class="pv-price-old">${fmtPriceKzt(p.old_price)}</div>` : ''}
        <div class="pv-price-row">
          <span class="pv-price${p.old_price ? ' pv-price-sale' : ''}">${fmtPriceKzt(p.price)}</span>
          ${savePillHtml(p, 'pv-save-pill')}
        </div>
      </div>` : '';

  const specsHtml = (specs && Object.keys(specs).length)
    ? `<div class="pv-specs"><h3>Технические параметры</h3>
        <table class="specs-table">${Object.entries(specs).map(([k, v]) => `<tr><td>${esc(k)}</td><td><strong>${esc(v)}</strong></td></tr>`).join('')}</table></div>`
    : '';

  // Кнопки "В корзину"/КП — без них Google Merchant Center не находит на странице товара
  // рабочую кнопку покупки (его проверка не всегда дожидается JS): "В корзину"/"Скачать
  // КП"/"Запросить КП" раньше существовали только в client-side рендере (product.js),
  // в самом первом ответе сервера их не было вообще. Те же классы/обработчики, что и
  // там — просто готовая разметка здесь, а не выполнение JS, чтобы встроенные кнопки
  // заработали сразу после того как подключится общий js/product.js.
  const kpInstant = !!(settings && settings.kp && settings.kp.instantDownload);
  const offerBtn = kpInstant
    ? `<button type="button" class="pv-cta pv-cta-kp" onclick="openKpModal(${p.id})"><span class="pv-cta-icon">${PV_ICON_KP}</span><span class="pv-cta-text"><b>Скачать КП</b><small>Коммерческое предложение</small></span></button>`
    : `<button type="button" class="pv-cta pv-cta-kp" onclick="requestModal(${p.id})"><span class="pv-cta-icon">${PV_ICON_KP}</span><span class="pv-cta-text"><b>Запросить КП</b><small>Коммерческое предложение</small></span></button>`;
  const buyBtn = `<button type="button" class="pv-cta pv-cta-cart" onclick="pvToggleCart(${p.id})"><span class="pv-cta-icon">${PV_ICON_CART}</span><span class="pv-cta-text"><b>Добавить в корзину</b></span></button>`;

  return `<div class="pv-top">
      <div class="pv-gallery">${galleryHtml}</div>
      <div class="pv-info">
        <h1 class="pv-name">${esc(p.name)}</h1>
        ${p.subtitle ? `<div class="pv-subtitle">${esc(p.subtitle)}</div>` : (p.subtype ? `<div class="pv-subtitle">${esc(p.subtype)}</div>` : '')}
        ${p.description ? `<div class="pv-desc-wrap"><div class="pv-desc">${p.description}</div></div>` : ''}
        <div class="pv-meta">
          ${p.brand ? `<span>${esc(p.brand)}</span>` : ''}
          ${p.article ? `<span>Артикул: ${esc(p.article)}</span>` : ''}
        </div>
        ${priceHtml}
        <div class="pv-cta-grid">${buyBtn}${offerBtn}</div>
      </div>
    </div>
    ${specsHtml}
    ${pvReviewsHtml(reviews)}`;
}

function fmtDateRu(s) {
  if (!s) return '';
  const d = new Date(String(s).replace(' ', 'T') + 'Z');
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
}
function articleCardHtml(a) {
  const img = a.cover
    ? `<img src="${esc(thumbIconUrl(a.cover))}" alt="${esc(a.title)}" loading="lazy" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${esc(a.cover)}'">`
    : `<span class="article-card-emoji">📄</span>`;
  return `<a class="article-card" href="${esc(articlePath(a))}">
      <div class="article-card-cover">${img}</div>
      <div class="article-card-body">
        <div class="article-card-date">${esc(fmtDateRu(a.created_at))}</div>
        <h3 class="article-card-title">${esc(a.title)}</h3>
        ${a.excerpt ? `<p class="article-card-excerpt">${esc(clip(a.excerpt, 140))}</p>` : ''}
      </div>
    </a>`;
}
function articleBreadcrumbHtml(a) {
  const S = ' <span class="crumb-sep">›</span> ';
  return `<a href="/articles">Статьи</a>${S}<span class="crumb-current">${esc(a.title)}</span>`;
}
// Тот же принцип, что у pvReviewsHtml выше — видимый на странице текст, не только
// звёзды/разметка: комментарии к статье важны и как свежий уникальный контент для
// индексации, не только как вовлечённость читателей.
function articleCommentsHtml(comments) {
  const rows = comments || [];
  const listHtml = rows.length
    ? `<div class="pv-review-list">${rows.map((c) => `
        <article class="review-card">
          <p>${esc(c.text)}</p>
          <div class="review-author">${esc(c.name)} <span class="pv-review-date">· ${pvReviewDateFmt(c.created_at)}</span></div>
          ${c.reply ? `<div class="review-reply"><b>Ответ SIGMA MARKET:</b> ${esc(c.reply)}</div>` : ''}
        </article>`).join('')}</div>`
    : `<p class="pv-review-empty">Комментариев пока нет — поделитесь мнением первым!</p>`;
  return `<div class="article-comments" id="articleComments"><h3>Обсуждение</h3>${listHtml}</div>`;
}
function articleFaqHtml(raw) {
  const items = parseFaq(raw);
  if (!items.length) return '';
  const rows = items.map(([q, ans]) => `
    <details class="catalog-faq-item">
      <summary>${esc(q)}</summary>
      <div class="catalog-faq-answer"><p>${esc(ans)}</p></div>
    </details>`).join('');
  return `<section class="article-faq"><h2 class="catalog-faq-title">Часто задаваемые вопросы</h2>${rows}</section>`;
}
function articleViewHtml(a, comments) {
  const coverHtml = a.cover
    ? `<div class="article-cover"><img src="/icons/${esc(a.cover)}" alt="${esc(a.title)}" fetchpriority="high"></div>` : '';
  return `<h1 class="article-title">${esc(a.title)}</h1>
    <div class="article-meta">${esc(fmtDateRu(a.created_at))}</div>
    ${coverHtml}
    <div class="article-body catalog-about-text">${a.content || ''}</div>
    ${articleFaqHtml(a.faq)}
    ${articleCommentsHtml(comments)}`;
}

// Короткое имя/описание для карточек направлений на главной — то же самое, что
// CAT_SHORT/CAT_DESC в index.html (держим синхронно вручную, их всего 3 и меняются
// они крайне редко).
const HOME_CAT_SHORT = { avtomojka: 'Автомойка', sto: 'СТО и автосервис', klining: 'Клининг' };
const HOME_CAT_DESC = {
  avtomojka: 'Портальные мойки, АВД, пылесосы, пена',
  sto: 'Подъёмники, шиномонтаж, компрессоры',
  klining: 'Поломоечные, подметальные машины и пылесосы'
};
function homeCategoriesHtml(cats) {
  if (!cats || !cats.length) return '';
  return cats.map((c) => `
    <a class="subcat-slide subcat-slide--cat" href="${catalogPath(c.slug)}">
      <div class="subcat-slide-body">
        <div class="subcat-slide-name">${esc(HOME_CAT_SHORT[c.slug] || c.name)}</div>
        ${HOME_CAT_DESC[c.slug] ? `<div class="subcat-slide-desc">${esc(HOME_CAT_DESC[c.slug])}</div>` : ''}
        <span class="subcat-slide-arrow" aria-hidden="true">→</span>
      </div>
      <div class="subcat-slide-icon"><img src="${esc(catThumbUrl(c.icon))}" alt="${esc(c.name)}" loading="lazy" onerror="this.onerror=null;this.src='${esc(catIconUrl(c.icon))}'"></div>
    </a>`).join('');
}

// Карточки подкатегорий над каталогом — та же разметка, что renderSubcatBar() в
// public/js/app.js (менять вместе!). Раньше блок появлялся только после JS и сдвигал
// вниз весь каталог на ~200px — PageSpeed засчитывал это как сдвиг макета (CLS 0,11–0,14).
// Клиент потом перерисует его той же разметкой, так что ничего не прыгает.
function catalogSubcatBarHtml(catSlug, sel, data) {
  const all = (data && data.facets && data.facets.subcategories) || [];
  if (!catSlug || catSlug === 'all' || all.length < 2) return '';
  const bySlug = all.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  if (sel && !bySlug[sel]) return '';   // такой подкатегории нет — клиент ленту тоже не покажет
  const kidsOf = ps => all.filter(s => s.parent_slug === ps);
  let level = null;
  if (sel) level = kidsOf(sel).length ? sel : (bySlug[sel].parent_slug || null);
  const rowItems = level ? kidsOf(level) : all.filter(s => !s.parent_slug);
  const par = level ? bySlug[level] : null;
  const cat = esc(catSlug);
  const thumb = s => s.thumb
    ? `<span class="subcat-card-img"><img src="${esc(catThumbUrl(s.thumb))}" alt="" width="44" height="44" decoding="async" onerror="this.onerror=function(){this.closest('.subcat-card-img').classList.add('is-empty');this.remove()};this.src='${esc(catIconUrl(s.thumb))}'"></span>`
    : `<span class="subcat-card-img is-empty"></span>`;
  const card = s => `<a class="subcat-card${sel === s.slug ? ' active' : ''}" href="/catalog/${cat}/${esc(s.slug)}" onclick="pickSubcat('${esc(s.slug)}');return false;">
      ${thumb(s)}
      <span class="subcat-card-text"><span class="subcat-card-name">${esc(s.name)}</span><span class="subcat-card-cnt">${s.cnt}</span></span>
    </a>`;
  const ICON_ALL = `<img src="/assets/subcat-icons/_all.webp?v=2" alt="" width="31" height="31" decoding="async">`;
  const ICON_UP = `<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;
  const allTile = (label, cnt, active, onclick, href) => `<a class="subcat-card subcat-card--all${active ? ' active' : ''}" href="${href}" onclick="${onclick};return false;">
      <span class="subcat-card-icon">${ICON_ALL}</span>
      <span class="subcat-card-text"><span class="subcat-card-name">${label}</span>${cnt != null ? `<span class="subcat-card-cnt">${cnt}</span>` : ''}</span>
    </a>`;
  let html = '';
  if (level) {
    const upSlug = par.parent_slug || '';
    const upLabel = upSlug ? bySlug[upSlug].name : 'Все разделы';
    html += `<a class="subcat-card subcat-card--up" href="/catalog/${cat}${upSlug ? '/' + esc(upSlug) : ''}" onclick="pickSubcat('${esc(upSlug)}');return false;">
      <span class="subcat-card-icon">${ICON_UP}</span>
      <span class="subcat-card-text"><span class="subcat-card-name">${esc(upLabel)}</span></span>
    </a>`;
    html += allTile(`Все «${esc(par.name)}»`, par.cnt, sel === level, `pickSubcat('${esc(level)}')`, `/catalog/${cat}/${esc(level)}`);
  } else {
    const total = !sel && data.total ? data.total : rowItems.reduce((n, s) => n + (s.cnt || 0), 0);
    html += allTile('Все категории', total, !sel, 'clearSubcatFilter()', `/catalog/${cat}`);
  }
  html += rowItems.map(card).join('');
  return `<div class="subcat-grid">${html}</div>`;
}

// SEO-текст описания категории/подкатегории (поле «Описание» из админки) —
// тот же блок, что renderCatalogAbout() в index.html рисует через JS.
async function catalogAboutHtml(catSlug, subSlug) {
  if (!catSlug || catSlug === 'all') return '';
  const cat = await db.getAsync('SELECT description FROM categories WHERE slug = ?', [catSlug]);
  let descText = (cat && cat.description) || '';
  if (subSlug) {
    const sub = await db.getAsync('SELECT description FROM subcategories WHERE slug = ?', [subSlug]);
    if (sub && sub.description) descText = sub.description;
  }
  descText = String(descText || '').trim();
  if (!descText.replace(/<[^>]*>/g, '').trim()) return '';
  if (/<[a-z][\s\S]*>/i.test(descText)) return `<div class="catalog-about-text">${descText}</div>`;
  const nl2p = descText.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
  return `<div class="catalog-about-text">${nl2p}</div>`;
}

// Фото/видео реализованных проектов подкатегории (поле «Фото и видео проектов» в
// админке) — тот же блок, что renderCatalogGallery() в index.html рисует через JS.
// У категорий (не подкатегорий) галереи нет — только у конкретной подкатегории.
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([a-zA-Z0-9_-]{6,})/);
  return m ? m[1] : null;
}
function galleryItemHtml(it) {
  if (it.type === 'photo' && it.file) {
    const url = thumbIconUrl(it.file);
    return `<a class="gallery-item gallery-photo" href="${esc(url)}" target="_blank" rel="noopener">
      <img src="${esc(url)}" alt="Наш проект" loading="lazy"></a>`;
  }
  if (it.type === 'video' && it.url) {
    const yid = youtubeId(it.url);
    return yid
      ? `<div class="gallery-item gallery-video"><iframe src="https://www.youtube.com/embed/${yid}"
          title="Видео проекта" loading="lazy" allowfullscreen></iframe></div>`
      : `<a class="gallery-item gallery-video-link" href="${esc(it.url)}" target="_blank" rel="noopener">▶ Смотреть видео</a>`;
  }
  return '';
}
async function catalogGalleryHtml(catSlug, subSlug) {
  if (!catSlug || catSlug === 'all' || !subSlug) return '';
  const sub = await db.getAsync('SELECT gallery FROM subcategories WHERE slug = ?', [subSlug]);
  let items = [];
  try { items = JSON.parse((sub && sub.gallery) || '[]'); } catch (e) {}
  if (!Array.isArray(items) || !items.length) return '';
  return items.map(galleryItemHtml).join('');
}

function catalogProductsHtml(productsData) {
  const rows = (productsData && productsData.products) || [];
  return rows.map((p, i) => productCardHtml(p, i)).join('');
}

// Подставить первую порцию категорий/товаров в готовый html (после inject()).
// Тихо ничего не делает при любой ошибке — это только бонус для первого рендера,
// а не критичный путь: обычный fetch с клиента всё равно подхватит актуальные данные.
// window.__HYDRATE__ — те же данные, что уже пошли на построение HTML ниже, отдаём
// и клиенту, чтобы init()/loadProducts() при первом заходе не запрашивали их с сервера
// повторно (см. loadCategories()/loadProducts() в index.html — они сначала проверяют
// window.__HYDRATE__ и только потом идут в fetch).
function hydrateScript(hydrate) {
  return `<script>window.__HYDRATE__=${JSON.stringify(hydrate).replace(/</g, '\\u003c')};</script>`;
}

async function injectContent(html, seo, req, hydrate) {
  try {
    // Каждый экран (#homeView/#catalogView/#productView/#notFoundView) переключается
    // клиентским setView() через style.display — у всех, кроме home, по умолчанию
    // display:none прямо в разметке партиала. Сервер уже кладёт в HTML только партиал
    // нужного экрана (renderPage/SPA_VIEWS), так что скрывать тут нечего — снимаем
    // display:none сразу, иначе весь наш SSR-контент ниже просто невидим без JS.
    const viewWrapperId = { home: 'homeView', catalog: 'catalogView', product: 'productView', notFound: 'notFoundView', articles: 'articlesView', article: 'articleView' }[seo.view];
    if (viewWrapperId) {
      html = html.replace(
        new RegExp(`(<div id="${viewWrapperId}")\\s+style="display:none"`),
        '$1'
      );
    }

    if (seo.view === 'product' && !seo.notFound && seo.productRow) {
      const bodyHtml = productViewHtml(seo.productRow, seo.productReviews, hydrate && hydrate.settings);
      html = html.replace(
        /<div id="productViewBody">[\s\S]*?Загрузка[\s\S]*?<\/div>\s*<\/div>/,
        `<div id="productViewBody" data-product-id="${seo.productRow.id}">${bodyHtml}</div>`
      );
      html = html.replace(
        '<div class="section-title" id="pvCrumb">Товары и услуги</div>',
        `<div class="section-title" id="pvCrumb">${pvBreadcrumbHtml(seo.productRow)}</div>`
      );
    } else if (seo.view === 'article' && !seo.notFound && seo.articleRow) {
      const bodyHtml = articleViewHtml(seo.articleRow, seo.articleComments);
      html = html.replace(
        /<div id="articleViewBody">[\s\S]*?Загрузка[\s\S]*?<\/div>\s*<\/div>/,
        `<div id="articleViewBody" data-article-slug="${esc(seo.articleRow.slug)}">${bodyHtml}</div>`
      );
      html = html.replace(
        '<div class="section-title" id="articleCrumb">Статьи</div>',
        `<div class="section-title" id="articleCrumb">${articleBreadcrumbHtml(seo.articleRow)}</div>`
      );
    } else if (seo.view === 'articles' && !seo.notFound) {
      const list = await db.allAsync('SELECT * FROM articles WHERE published = 1 ORDER BY created_at DESC, id DESC LIMIT 60');
      const gridHtml = list.map(articleCardHtml).join('');
      html = html.replace(
        /<div class="articles-grid" id="articlesGrid">[\s\S]*?<\/div>\s*<\/div>/,
        `<div class="articles-grid" id="articlesGrid">${gridHtml || '<p class="articles-empty">Пока нет статей.</p>'}</div>`
      );
    } else if (seo.view === 'home') {
      // Баннер квиза раньше был display:none в исходном HTML и появлялся только после
      // JS (даже быстрого, через hydrate) — хоть один кадр без него браузер успевал
      // отрисовать, и Lighthouse всё равно засчитывал это как сдвиг макета (CLS).
      // Теперь настоящий текст уже в первом ответе сервера — сдвигать нечего.
      const quiz = (hydrate && hydrate.settings && hydrate.settings.quiz) || {};
      if (quiz.enabled !== false && quiz.steps && quiz.steps.length) {
        html = html.replace(
          '<div class="quiz-cta" id="quizCta" style="display:none">',
          '<div class="quiz-cta" id="quizCta">'
        );
        if (quiz.title) {
          html = html.replace(
            /<h3 id="quizCtaTitle">[\s\S]*?<\/h3>/,
            `<h3 id="quizCtaTitle">${esc(quiz.title)}</h3>`
          );
        }
        if (quiz.subtitle) {
          html = html.replace(
            /<p id="quizCtaSub">[\s\S]*?<\/p>/,
            `<p id="quizCtaSub">${esc(quiz.subtitle)}</p>`
          );
        }
      }
      const catsHtml = homeCategoriesHtml(hydrate && hydrate.categories);
      if (catsHtml) {
        html = html.replace(
          '<div class="subcat-slider" id="homeSubcatSlider" style="display:none">',
          '<div class="subcat-slider" id="homeSubcatSlider">'
        );
        html = html.replace(
          '<div class="subcat-slider-track is-grid" id="homeSubcatTrack"></div>',
          `<div class="subcat-slider-track is-grid" id="homeSubcatTrack">${catsHtml}</div>`
        );
      }
    } else if (seo.view === 'catalog' && !seo.notFound) {
      const gridHtml = catalogProductsHtml(hydrate && hydrate.products);
      if (gridHtml) {
        html = html.replace(
          /<div class="product-grid" id="productGrid">[\s\S]*?<div class="pagination"/,
          `<div class="product-grid" id="productGrid">${gridHtml}</div>\n          <div class="pagination"`
        );
      }

      const pathname = decodeURIComponent(req.path);
      const mc = pathname.match(/^\/catalog(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/);
      const barHtml = mc && !req.query.subcategory ? catalogSubcatBarHtml(mc[1], mc[2] || null, hydrate && hydrate.products) : '';
      // Хлебные крошки и плашка выбранной подкатегории — тоже сразу в HTML, иначе они
      // появляются после JS и сдвигают каталог (та же разметка, что в app.js).
      const crumbHtml = !mc || req.query.subcategory ? ''
        : mc[1] ? seo.crumbTrailHtml
        : '<a href="/" onclick="showHome();return false">Главная</a> <span style="color:#9aa39a">›</span> <a href="/catalog" onclick="showCatalog(\'all\');return false">Каталог</a>';
      if (crumbHtml) {
        html = html.replace(
          '<nav class="crumb-trail" id="crumbTrail" aria-label="Хлебные крошки"></nav>',
          `<nav class="crumb-trail" id="crumbTrail" aria-label="Хлебные крошки">${crumbHtml}</nav>`
        );
      }
      const subRow = mc && mc[2] && !req.query.subcategory && hydrate && hydrate.products && hydrate.products.facets
        ? (hydrate.products.facets.subcategories || []).find(s => s.slug === mc[2]) : null;
      if (subRow && !req.query.q) {
        html = html.replace(
          '<div class="active-filters" id="activeFilters"></div>',
          `<div class="active-filters" id="activeFilters"><button class="chip" data-i="0">${esc(subRow.name)} ✕</button></div>`
        );
      }
      if (barHtml) {
        html = html.replace(
          '<div class="subcat-bar" id="subcatBar" style="display:none"></div>',
          `<div class="subcat-bar" id="subcatBar" style="display:block">${barHtml}</div>`
        );
      }
      const aboutHtml = mc && mc[1] ? await catalogAboutHtml(mc[1], mc[2])
        : (mc && !mc[1] ? `<div class="catalog-about-text">${ALL_CATALOG_ABOUT}</div>` : '');
      if (aboutHtml) {
        html = html.replace(
          '<section class="section catalog-about" id="catalogAbout" style="display:none">',
          '<section class="section catalog-about" id="catalogAbout">'
        );
        html = html.replace(
          '<div class="catalog-about-inner" id="catalogAboutBody"></div>',
          `<div class="catalog-about-inner" id="catalogAboutBody">${aboutHtml}</div>`
        );
      }

      const galleryHtml = mc && mc[1] ? await catalogGalleryHtml(mc[1], mc[2]) : '';
      if (galleryHtml) {
        html = html.replace(
          '<section class="section catalog-gallery" id="catalogGallery" style="display:none">',
          '<section class="section catalog-gallery" id="catalogGallery">'
        );
        html = html.replace(
          '<div class="catalog-gallery-grid" id="catalogGalleryBody"></div>',
          `<div class="catalog-gallery-grid" id="catalogGalleryBody">${galleryHtml}</div>`
        );
      }

      const faqHtml = mc && mc[1] ? await catalogFaqHtml(mc[1], mc[2]) : '';
      if (faqHtml) {
        html = html.replace(
          '<section class="section catalog-faq" id="catalogFaq" style="display:none">',
          '<section class="section catalog-faq" id="catalogFaq">'
        );
        html = html.replace(
          '<div class="catalog-faq-inner" id="catalogFaqBody"></div>',
          `<div class="catalog-faq-inner" id="catalogFaqBody">${faqHtml}</div>`
        );
      }
    }

    if (hydrate) html = html.replace('</head>', hydrateScript(hydrate) + '\n</head>');
  } catch (e) { console.error('SEO content inject failed:', e.message); }
  return html;
}

/* Вставить SEO в готовый html-документ */
function inject(html, seo) {
  const head = renderHead(seo);
  // Яндекс.Метрика и тег Google Ads — после стиля сайта (а не сразу после <head>):
  // иначе их preload с высоким приоритетом отбирал пропускную способность у CSS и
  // главной картинки на мобильном интернете, замедляя первую отрисовку (LCP).
  const styleAnchor = /<link rel="stylesheet" href="\/style\.css[^>]*>/i;
  const ym = metrikaTag();
  if (ym && !html.includes('mc.yandex.ru/metrika')) {
    html = styleAnchor.test(html) ? html.replace(styleAnchor, (m) => m + '\n' + ym) : html.replace(/<head>/i, '<head>\n' + ym);
  }
  const gads = gadsTag();
  if (gads && !html.includes('googletagmanager.com/gtag/js')) {
    html = styleAnchor.test(html) ? html.replace(styleAnchor, (m) => m + '\n' + gads) : html.replace(/<head>/i, '<head>\n' + gads);
  }
  const clickTrack = clickTrackTag();
  if (clickTrack && !html.includes('isWa=/wa')) {
    html = html.replace(/<\/head>/i, clickTrack + '\n</head>');
  }
  if (/<title>[\s\S]*?<\/title>/i.test(html)) {
    html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${esc(seo.title)}</title>`);
  } else {
    html = html.replace(/<head>/i, `<head>\n<title>${esc(seo.title)}</title>`);
  }

  // Ровно один <h1> на страницу и он соответствует разделу.
  // В index.html два статичных <h1>: #homeH1 (главная) и #catalogTitle (каталог).
  if (seo.h1kind === 'home') {
    html = setH1(html, 'catalogTitle', 'h2');
  } else if (seo.h1) {
    html = setH1(html, 'homeH1', 'h2');
    html = setH1(html, 'catalogTitle', 'h1', seo.h1);
  }

  return html.replace(/<\/head>/i, head + '\n</head>');
}

async function robots(req) {
  const base = baseUrl(req);
  // пред-запусковый режим (SITE_NOINDEX=1) — закрываем весь сайт
  if (NOINDEX) return 'User-agent: *\nDisallow: /\n';
  return [
    'User-agent: *',
    'Allow: /',
    'Disallow: /admin',
    'Disallow: /admin.html',
    'Disallow: /api/',
    // Публичные и безопасные (без личных данных) — открываем отдельно, чтобы
    // рендер страницы у робота не зависел от заблокированного /api/*.
    'Allow: /api/products',
    'Allow: /api/categories',
    'Allow: /api/settings',
    // "Disallow: /*?*q=" тут нарочно НЕ ставим: страница поиска сама помечена <meta
    // name="robots" content="noindex"> — но чтобы Google это увидел, ему нужно разрешить
    // её СКАНИРОВАТЬ. Запрет в robots.txt как раз это и ломал: Google не может дойти до
    // страницы, чтобы прочитать noindex, и держит старую версию в индексе бесконечно
    // (ровно это и жаловалась Search Console — "проиндексировано, несмотря на блокировку").
    '',
    'Sitemap: ' + base + '/sitemap.xml',
    '',
  ].join('\n');
}

async function sitemap(req) {
  const base = baseUrl(req);
  const rows = [];
  const add = (loc, opts = {}) => rows.push({ loc, ...opts });

  add('/', { priority: '1.0', changefreq: 'daily' });
  add('/catalog', { priority: '0.7', changefreq: 'weekly' });
  add('/about', { priority: '0.5', changefreq: 'monthly' });
  add('/delivery', { priority: '0.5', changefreq: 'monthly' });
  add('/contacts', { priority: '0.5', changefreq: 'monthly' });
  add('/reviews', { priority: '0.4', changefreq: 'monthly' });
  add('/articles', { priority: '0.6', changefreq: 'weekly' });
  add('/privacy', { priority: '0.2', changefreq: 'yearly' });
  add('/bonus-program', { priority: '0.2', changefreq: 'yearly' });

  const articles = await db.allAsync('SELECT slug, created_at, updated_at FROM articles WHERE published = 1 ORDER BY created_at DESC, id DESC');
  for (const a of articles) {
    const last = [a.updated_at, a.created_at].filter(Boolean).sort().pop() || '';
    add(articlePath(a), { priority: '0.5', changefreq: 'monthly', lastmod: last.slice(0, 10) || undefined });
  }

  const cats = await db.allAsync('SELECT slug FROM categories WHERE published = 1 ORDER BY id');
  for (const c of cats) add(catalogPath(c.slug), { priority: '0.8', changefreq: 'weekly' });

  const subRows = await db.allAsync(
    `SELECT s.id, s.slug, s.parent_id, c.slug AS cat,
            (SELECT COUNT(DISTINCT pid) FROM (
               SELECT id AS pid FROM products p WHERE p.subcategory_id = s.id AND p.published = 1
               UNION
               SELECT pec.product_id AS pid FROM product_extra_categories pec
               JOIN products xp ON xp.id = pec.product_id
               WHERE pec.subcategory_id = s.id AND xp.published = 1
             )) AS own
     FROM subcategories s JOIN categories c ON s.category_id = c.id
     ORDER BY c.id, s.sort, s.name`);
  const _sm = new Map(subRows.map((r) => [r.id, r]));
  subRows.forEach((r) => { r.cnt = r.own; });
  subRows.forEach((r) => {
    let pid = r.parent_id;
    while (pid && _sm.has(pid)) { _sm.get(pid).cnt += r.own; pid = _sm.get(pid).parent_id; }
  });
  for (const s of subRows.filter((r) => r.cnt > 0)) {
    add(catalogPath(s.cat, s.slug), { priority: '0.7', changefreq: 'weekly' });
  }

  const prods = await db.allAsync('SELECT id, name, slug, created_at FROM products WHERE published = 1 ORDER BY id');
  for (const p of prods) {
    add(productPath(p), {
      priority: '0.6', changefreq: 'weekly',
      lastmod: (p.created_at || '').slice(0, 10) || undefined,
    });
  }

  const body = rows.map((u) => {
    let s = '  <url><loc>' + esc(base + u.loc) + '</loc>';
    if (u.lastmod) s += '<lastmod>' + u.lastmod + '</lastmod>';
    if (u.changefreq) s += '<changefreq>' + u.changefreq + '</changefreq>';
    if (u.priority) s += '<priority>' + u.priority + '</priority>';
    return s + '</url>';
  }).join('\n');

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    body + '\n</urlset>\n';
}

// llms.txt — краткая карта сайта для ИИ-ассистентов (ChatGPT, Claude, Perplexity и т.п.),
// формат https://llmstxt.org: заголовок, цитата-описание, разделы со списками ссылок.
// Разделы каталога и статьи берутся из БД (как в sitemap.xml), поэтому файл сам
// обновляется при добавлении категорий/статей. Пустые подкатегории не попадают.
async function llms(req) {
  const base = baseUrl(req);
  const md = (s) => String(s == null ? '' : s).replace(/[\[\]]/g, '').replace(/\s+/g, ' ').trim();
  const link = (title, path, note) => '- [' + md(title) + '](' + base + path + ')' + (note ? ': ' + md(note) : '');

  const cats = await db.allAsync('SELECT id, slug, name FROM categories WHERE published = 1 ORDER BY id');
  const subRows = await db.allAsync(
    `SELECT s.id, s.slug, s.name, s.parent_id, s.category_id,
            (SELECT COUNT(DISTINCT pid) FROM (
               SELECT id AS pid FROM products p WHERE p.subcategory_id = s.id AND p.published = 1
               UNION
               SELECT pec.product_id AS pid FROM product_extra_categories pec
               JOIN products xp ON xp.id = pec.product_id
               WHERE pec.subcategory_id = s.id AND xp.published = 1
             )) AS own
     FROM subcategories s ORDER BY s.sort, s.name`);
  const byId = new Map(subRows.map((r) => [r.id, r]));
  subRows.forEach((r) => { r.cnt = r.own; });
  subRows.forEach((r) => {
    let pid = r.parent_id;
    while (pid && byId.has(pid)) { byId.get(pid).cnt += r.own; pid = byId.get(pid).parent_id; }
  });
  const articles = await db.allAsync('SELECT slug, title FROM articles WHERE published = 1 ORDER BY created_at DESC, id DESC');

  const out = [
    '# SIGMA MARKET',
    '',
    '> Поставщик профессионального оборудования для автомоек, СТО и клининга в Казахстане. ' +
      'Работаем с 2012 года, офис в Алматы, доставка по всему Казахстану и в Кыргызстан. ' +
      'Цены на сайте указаны в тенге (₸).',
    '',
    'SIGMA MARKET (b2btech.kz) — интернет-магазин и инжиниринговая компания: поставка, ' +
      'монтаж и сервис оборудования для автомоек (в том числе роботизированных и портальных), ' +
      'автосервисов и шиномонтажа, а также поломоечных и подметальных машин, профессиональных ' +
      'пылесосов и другой техники для профессиональной уборки.',
    '',
    '## Основные направления',
    '',
  ];
  const kids = (catId, parentId) => subRows.filter((r) =>
    r.category_id === catId && (r.parent_id || null) === parentId && r.cnt > 0);
  for (const c of cats) {
    out.push(link(c.name, catalogPath(c.slug)));
    for (const s of kids(c.id, null)) {
      out.push('  ' + link(s.name, catalogPath(c.slug, s.slug)));
      for (const ss of kids(c.id, s.id)) out.push('    ' + link(ss.name, catalogPath(c.slug, ss.slug)));
    }
  }
  out.push(link('Весь каталог', '/catalog'));

  out.push('', '## Услуги', '',
    '- Подбор оборудования под задачу и бюджет: консультация, онлайн-подбор на сайте, коммерческое предложение (КП) по товару',
    '- Автомойка под ключ: проектирование, комплектация, поставка, монтаж, пусконаладка и обучение персонала',
    '- Гарантийное и сервисное обслуживание, поставка запасных частей и расходных материалов',
    '- ' + '[Доставка по Казахстану и Кыргызстану](' + base + '/delivery)' + ': бесплатно по Алматы при заказе от 80 000 ₸',
  );

  out.push('', '## Полезная информация', '',
    link('О компании', '/about', 'направления работы, автомойки под ключ, проектирование и монтаж'),
    link('Доставка, оплата и гарантия', '/delivery'),
    link('Контакты', '/contacts', 'адрес в Алматы, телефоны, WhatsApp, e-mail'),
    link('Отзывы клиентов', '/reviews'),
    link('Статьи и обзоры', '/articles'),
    link('Бонусная программа', '/bonus-program'),
  );
  if (articles.length) {
    out.push('', '## Статьи', '');
    for (const a of articles) out.push(link(a.title, articlePath(a)));
  }
  out.push('', '## Optional', '',
    link('Карта сайта (все товары)', '/sitemap.xml'),
    link('Политика конфиденциальности', '/privacy'),
    '');
  return out.join('\n');
}

// Фид товаров для Google Merchant Center (формат RSS 2.0 + namespace g:, тот же, что
// требует Google — https://support.google.com/merchants/answer/7052112). Ссылка на
// этот файл один раз прописывается в Merchant Center, дальше Google сам периодически
// его перечитывает — обновлять вручную не нужно, цены/наличие всегда актуальные.
//
// Товары "цена по запросу" сюда не попадают — Merchant Center требует точную цену
// у каждого товара в фиде, без неё строка просто будет отклонена Google.
// Точные категории из официального классификатора Google (taxonomy-with-ids.en-US.txt)
// для тех типов оборудования, где они реально есть — все они на поверку лежат в ветке
// "Home & Garden" (бытовые аналоги), отдельной ветки для промышленного/коммерческого
// клининг-оборудования у Google просто нет. Для остального (автомойки и т.п.), где
// точного соответствия нет, используем общую 111 — см. комментарий в merchantFeed().
const GOOGLE_CATEGORY_BY_SUBCAT = {
  'Мойка холодной водой': 1226,   // Pressure Washers (АВД)
  'Мойка горячей водой': 1226,    // Pressure Washers (АВД)
  'Поломоечные машины': 543602,   // Floor Scrubbers
  'Подметальные машины': 500016,  // Power Sweepers
  'Профессиональные пылесосы': 619, // Vacuums
};
// Все поломоечные машины (обычные, аккумуляторные, кабельные, с сиденьем для
// оператора — любая подкатегория с этим словом в названии) должны уходить в
// фид с одним и тем же product_type — так попросила Мира, вместо того чтобы
// у каждого варианта подкатегории был свой текст категории.
const FLOOR_SCRUBBER_SUBCAT_RE = /оломоечн/i;
const FLOOR_SCRUBBER_PRODUCT_TYPE = 'Оборудование для клининга > поломоечные машины';
async function merchantFeed(req) {
  const base = baseUrl(req);
  const prods = await db.allAsync(
    `SELECT p.*, c.name AS category_name, sc.name AS subcategory_name, sc.google_category AS subcategory_google_category
     FROM products p JOIN categories c ON p.category_id = c.id
     LEFT JOIN subcategories sc ON p.subcategory_id = sc.id
     WHERE p.price_on_request = 0 AND p.price > 0 AND p.in_feed = 1 AND p.published = 1
     ORDER BY p.id`);

  const items = prods.map((p) => {
    // <g:price> здесь обязан остаться оригинальной (не уценённой) ценой — так Google
    // Merchant Center и показывает зачёркнутую цену + цену со скидкой сам, по правилам
    // sale_price; поэтому applyDiscount() (который подменяет p.price) тут не используем.
    const price = (Math.round(Number(p.price) || 0)).toFixed(2) + ' KZT';
    const today = new Date().toISOString().slice(0, 10);
    const discPct = Math.round(Number(p.discount_percent) || 0);
    const discFixedPrice = Number(p.discount_price) || 0;
    const notExpired = !p.discount_until || String(p.discount_until) >= today;
    // Тот же приоритет, что в applyDiscount (queries.js): процент важнее готовой цены.
    let saleAmount = null;
    if (notExpired && discPct > 0 && discPct < 100) saleAmount = Math.round(p.price * (1 - discPct / 100));
    else if (notExpired && discFixedPrice > 0 && discFixedPrice < p.price) saleAmount = Math.round(discFixedPrice);
    const salePrice = saleAmount != null ? saleAmount.toFixed(2) + ' KZT' : null;
    // У товара кроме главного фото (p.icon) есть ещё и галерея (p.images, JSON-массив) —
    // она показывается на странице товара, но раньше в фид не попадала вообще, поэтому
    // в Merchant Center у всех товаров была только одна картинка. Google принимает до 10
    // доп. фото через additional_image_link.
    let gallery = [];
    try { gallery = JSON.parse(p.images || '[]'); } catch {}
    const additionalImages = [...new Set(gallery.filter(Boolean))]
      .filter((f) => f !== p.icon)
      .slice(0, 10);
    const productType = FLOOR_SCRUBBER_SUBCAT_RE.test(p.subcategory_name || '')
      ? FLOOR_SCRUBBER_PRODUCT_TYPE
      : [p.category_name, p.subcategory_name].filter(Boolean).join(' > ');
    const identifierMissing = !p.brand; // нет бренда → нет и MPN/GTIN, которым можно верить
    const googleCategory = (p.subcategory_google_category && String(p.subcategory_google_category).trim())
      || GOOGLE_CATEGORY_BY_SUBCAT[p.subcategory_name] || null;
    return '  <item>\n' +
      '    <g:id>' + esc(String(p.id)) + '</g:id>\n' +
      '    <title>' + esc(clip(p.name, 150)) + '</title>\n' +
      '    <description>' + esc(clip(p.description || p.name, 5000)) + '</description>\n' +
      '    <link>' + esc(base + productPath(p)) + '</link>\n' +
      (p.icon ? '    <g:image_link>' + esc(base + '/icons/' + p.icon) + '</g:image_link>\n' : '') +
      additionalImages.map((f) => '    <g:additional_image_link>' + esc(base + '/icons/' + f) + '</g:additional_image_link>\n').join('') +
      // Раньше тут всегда стояло "in stock" независимо от p.in_stock — это расходилось с
      // schema.org-разметкой на самой странице товара (см. availability чуть выше в этом
      // файле), а когда у Google в фиде "в наличии", а на странице товара — "нет в наличии",
      // это ровно то несоответствие, которое Google трактует как проблему с качеством фида.
      '    <g:availability>' + (p.in_stock ? 'in stock' : 'out of stock') + '</g:availability>\n' +
      '    <g:price>' + price + '</g:price>\n' +
      (salePrice ? '    <g:sale_price>' + salePrice + '</g:sale_price>\n' : '') +
      '    <g:condition>new</g:condition>\n' +
      // Приоритет: категория, вручную привязанная в админке к подкатегории (Мира может
      // задать её сама для любой подкатегории — текстом, как её показывает сама форма
      // Merchant Center, или числовым ID) → точное соответствие из официального
      // классификатора для части оборудования (GOOGLE_CATEGORY_BY_SUBCAT) → если ничего
      // не задано, тег вообще не отправляем, и Google определяет категорию сам —
      // раньше тут всегда стояла общая "Бизнес и промышленность" (111) по умолчанию,
      // но для новых подкатегорий это часто неточнее, чем автоопределение Google.
      (googleCategory ? '    <g:google_product_category>' + esc(String(googleCategory)) + '</g:google_product_category>\n' : '') +
      (p.brand ? '    <g:brand>' + esc(p.brand) + '</g:brand>\n' : '') +
      (p.article ? '    <g:mpn>' + esc(p.article) + '</g:mpn>\n' : '') +
      (identifierMissing ? '    <g:identifier_exists>false</g:identifier_exists>\n' : '') +
      (productType ? '    <g:product_type>' + esc(productType) + '</g:product_type>\n' : '') +
      '  </item>';
  }).join('\n');

  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n' +
    '<channel>\n' +
    '  <title>' + esc(SITE_NAME) + '</title>\n' +
    '  <link>' + esc(base) + '</link>\n' +
    '  <description>Фид товаров для Google Merchant Center</description>\n' +
    items + '\n' +
    '</channel>\n</rss>\n';
}

module.exports = { build, inject, injectContent, robots, sitemap, llms, merchantFeed, baseUrl, legacyRedirect, productPath, catalogPath, articlePath, slugName, productMeta, articleMeta, warmVideoMeta };
