// Основной скрипт витрины (index.html): маршруты, каталог, фильтры, корзина, сравнение, квиз.
// Раньше лежал прямо в index.html и скачивался заново с каждой страницей.
let state = {
  view: 'home',      // 'home' | 'catalog' | 'favorites'
  category: 'all',
  search: '',
  page: 1,
  limit: 48,    // реальная постраничная загрузка (desktop — кнопки страниц, мобильный —
                // подгрузка при прокрутке, см. initCatalogInfiniteScroll); раньше здесь
                // стояло 500 (фактически без пагинации) — было терпимо, пока товаров было
                // немного, но с ростом каталога единоразовая отрисовка полутысячи карточек
                // стала заметно подвешивать интерфейс. Должен совпадать с limit в
                // server.js buildHydrate() — см. комментарий там.
  total: 0,
  sort: 'default',
  cart: [],
  categories: [],
  settings: { blocks:{}, filters:{}, compare:true, favorites:true, quiz:{} },
  filters: {},          // {subcat:[], brand:[], subtype:[], priceMax, perfMin, perfMax}
  facets: null
};
const lsGet = (k, d) => { try { var v = JSON.parse(localStorage.getItem(k)); return (v === null || v === undefined) ? d : v; } catch (e) { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };

// ===== URL / история =====
let _routing = false;   // true во время разбора URL (popstate/init) — тогда не трогаем историю
function setUrl(url) {
  if (_routing) return;
  const cur = location.pathname + location.search + location.hash;
  if (cur !== url) { try { history.pushState(null, '', url); } catch (e) {} }
}
// Яндекс.Метрика: засчитать просмотр SPA-«страницы». Зовётся из setMeta (когда уже готов
// title) и из popstate. Первый вызов пропускаем — его считает сам счётчик в ym('init').
// Дедуп по URL, чтобы повторный setMeta для той же страницы не плодил просмотры.
let _ymLastHref = null;
function ymHit() {
  var href = location.href;
  if (href === _ymLastHref) return;
  if (_ymLastHref === null) { _ymLastHref = href; return; }   // первый — за счётчиком
  _ymLastHref = href;
  try { if (window.ym && window.YM_ID) ym(window.YM_ID, 'hit', href, { title: document.title }); } catch (e) {}
}
function replaceUrl(url) {
  const cur = location.pathname + location.search + location.hash;
  if (cur !== url) { try { history.replaceState(null, '', url); } catch (e) {} }
}
// ---- ЧПУ ----
const _TRANSLIT = { а:'a',б:'b',в:'v',г:'g',д:'d',е:'e',ё:'e',ж:'zh',з:'z',и:'i',й:'y',к:'k',л:'l',м:'m',н:'n',о:'o',п:'p',р:'r',с:'s',т:'t',у:'u',ф:'f',х:'h',ц:'c',ч:'ch',ш:'sh',щ:'sch',ъ:'',ы:'y',ь:'',э:'e',ю:'yu',я:'ya' };
// Значки на карточке товара — товар может нести сразу несколько (напр. и "Хит продаж",
// и "Выгодная цена"), хранятся в p.featured JSON-массивом ключей, тем же способом, что
// related_ids/bundle_ids/images (см. тот же список в seo.js — там SSR-дубликат карточки,
// и в админке в чекбоксах fFeatured).
const BADGES = {
  hit: '⭐ Хит продаж',
  best: '🏆 Лучшая покупка',
  recommend: '👍 Рекомендуем',
  deal: '💰 Выгодная цена',
  gift: '🎁 +Подарок',
};
function featuredBadgesHtml(p, extra) {
  let keys = [];
  // Пока на товаре активна скидка/акция — обычные значки (Хит продаж и т.п.) прячем,
  // чтобы не спорили за внимание с бейджем скидки.
  try { keys = Array.isArray(p.featured) ? p.featured : JSON.parse(p.featured || '[]'); } catch (e) {}
  // Исключение — "🎁" (ключ gift): не таблетка в общем столбике слева вверху, а отдельный
  // крупный значок в правом нижнем углу картинки (.card-gift). Это отдельное предложение,
  // а не "причина купить", поэтому он виден и при скидке.
  const giftHtml = keys.includes('gift') ? `<span class="card-gift" title="К товару — подарок">🎁</span>` : '';
  keys = p.old_price ? [] : keys.filter(k => k !== 'gift');
  if (!keys.length && !extra) return giftHtml;
  return `<div class="card-badges">${extra || ''}${keys.map(k => BADGES[k] ? `<span class="badge-hit badge-c-${k}">${BADGES[k]}</span>` : '').join('')}</div>${giftHtml}`;
}
function discountBadgeHtml(p) {
  return p.discount_mode === 'percent' ? `<span class="badge-hit badge-discount">% Скидка</span>` : '';
}
function discountRibbonHtml(p) {
  return p.discount_mode === 'price' ? `<div class="card-ribbon"><span class="card-ribbon-icon">%</span>Акция</div>` : '';
}
function savePillHtml(p, cls) {
  return p.old_price ? `<span class="${cls}">Экономия ${formatPrice(p.old_price - p.price)}</span>` : '';
}
function discountDayWord(n) {
  const n10 = n % 10, n100 = n % 100;
  if (n100 >= 11 && n100 <= 14) return 'дней';
  if (n10 === 1) return 'день';
  if (n10 >= 2 && n10 <= 4) return 'дня';
  return 'дней';
}
// Текст обратного отсчёта до конца скидки — та же формула, что в seo.js (SSR), чтобы
// при гидратации клиентом цифры не "прыгали". Таймер есть только если у скидки задана
// discount_until (пусто = "пока не отменят", считать нечего).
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
  const pad = n => String(n).padStart(2, '0');
  return days > 0
    ? `${days} ${discountDayWord(days)} ${pad(hours)}:${pad(mins)}:${pad(secs)}`
    : `${pad(hours)}:${pad(mins)}:${pad(secs)}`;
}
function countdownHtml(p, cls) {
  if (!p.old_price || !p.discount_until) return '';
  const txt = discountCountdownText(p.discount_until);
  if (!txt) return '';
  return `<div class="${cls}" data-until="${p.discount_until}">⏱ ${txt}</div>`;
}
// Один общий интервал на всю страницу (а не по таймеру на карточку) — обновляет текст
// во всех .card-countdown/.pv-countdown по атрибуту data-until раз в секунду; если скидка
// уже истекла прямо во время просмотра — просто убирает элемент (цену при этом не трогаем,
// она подхватит актуальное значение при следующей загрузке с сервера).
function tickCountdowns() {
  document.querySelectorAll('[data-until]').forEach(el => {
    const txt = discountCountdownText(el.dataset.until);
    if (!txt) { el.remove(); return; }
    el.textContent = '⏱ ' + txt;
  });
}
if (!window._countdownInterval) window._countdownInterval = setInterval(tickCountdowns, 1000);
function slugName(s) {
  return String(s || '').toLowerCase()
    .replace(/[а-яё]/g, c => (_TRANSLIT[c] != null ? _TRANSLIT[c] : c))
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70).replace(/-+$/, '');
}
// p.slug — сохранённый на сервере при создании товара, не меняется при переименовании
// (см. productPath в seo.js). slugName(p.name) — запасной вариант для старых данных без slug.
function productUrl(p) {
  const slug = (p && p.slug) || (p && p.name ? slugName(p.name) : '');
  return '/product/' + p.id + (slug ? '-' + slug : '');
}
function catalogUrl() {
  const sub = (state.filters.subcat || []);
  if (state.category === 'all' && !sub.length) return '/catalog';
  let u = '/catalog/' + state.category;
  if (sub.length === 1) u += '/' + sub[0];
  else if (sub.length > 1) u += '?subcategory=' + sub.join(',');
  return u;
}

// ===== SEO: обновление <title>/description/canonical на клиенте =====
const SEO_HOME_TITLE = 'SIGMA MARKET — профессиональное оборудование для автомоек, СТО и клининга';
const SEO_HOME_DESC = 'SIGMA MARKET — профессиональное оборудование для автомоек, СТО и автосервиса, клининга. Поставка, монтаж и сервис по всему Казахстану с 2012 года.';
function setMeta(title, desc, path, robots) {
  if (title) document.title = title;
  const d = document.getElementById('metaDescription');
  if (d && desc) d.setAttribute('content', desc);
  const attr = (sel, name, val) => {
    const el = document.querySelector(sel);
    if (el && val != null) el.setAttribute(name, val);
  };
  if (path) {
    const abs = location.origin + path;
    attr('#linkCanonical', 'href', abs);
    attr('meta[property="og:url"]', 'content', abs);
  }
  if (title) { attr('meta[property="og:title"]', 'content', title); attr('meta[name="twitter:title"]', 'content', title); }
  if (desc) { attr('meta[property="og:description"]', 'content', desc); attr('meta[name="twitter:description"]', 'content', desc); }
  const r = document.querySelector('meta[name="robots"]');
  if (r) r.setAttribute('content', window.SITE_NOINDEX ? 'noindex, nofollow'
    : (robots || (/favorites|Избранное/.test(title || '') ? 'noindex, follow' : 'index, follow')));
  ymHit();   // Метрика: title/URL уже финальные — засчитываем просмотр
}
function seoClip(s, n) {
  s = String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n - 1).replace(/[\s.,;:–—-]+\S*$/, '') + '…';
}
// ручной SEO-текст из админки — без обрезки, только чистка тегов/пробелов
function seoRaw(s) {
  return String(s || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

state.cart      = lsGet('cart', []);
let favIds      = lsGet('favorites', []);
let compareIds  = lsGet('compare', []);
let recentIds   = lsGet('recent', []);

// ===== INIT =====
async function init() {
  try { state.settings = Object.assign({}, state.settings, (await getSettings())); } catch (e) {}
  await loadCategories();
  renderCart();
  renderFavBadge();
  renderCompareBar();
  initQuizCta();
  handleRoute();   // showHome()/showCatalog()/showProduct()/showFavorites() уже сами вызывают renderRecent()
  window.addEventListener('hashchange', handleRoute);
  window.addEventListener('popstate', () => { handleRoute(); ymHit(); });
  document.querySelectorAll('[data-nav="home"]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); closeDrawer(); showHome();
  }));
  document.querySelectorAll('[data-nav="catalog"]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); closeDrawer(); showCatalog('all');
  }));
  document.querySelectorAll('[data-nav="articles"]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); closeDrawer(); showArticles();
  }));
  document.querySelectorAll('[data-nav="favorites"]').forEach(a => a.addEventListener('click', e => {
    e.preventDefault(); closeDrawer(); showFavorites();
  }));
  initCatalogInfiniteScroll();
}

// Мобильная версия каталога: вместо кнопок страниц — подгрузка следующей страницы
// при подскроле к концу списка (кнопки скрыты в style.css для max-width:768px).
function initCatalogInfiniteScroll() {
  const sentinel = document.getElementById('catalogScrollSentinel');
  if (!sentinel || !('IntersectionObserver' in window)) return;
  const mq = window.matchMedia('(max-width: 768px)');
  let loading = false;
  new IntersectionObserver((entries) => {
    if (!entries[0].isIntersecting) return;
    if (!mq.matches) return;                              // только мобильная версия
    if (state.view !== 'catalog') return;                  // не в избранном и не на карточке товара
    if (!state.total) return;                               // первая страница ещё не загрузилась
    if (loading) return;
    if (state.page * state.limit >= state.total) return;   // дальше страниц нет
    loading = true;
    state.page += 1;
    loadProducts({ append: true }).catch(() => { state.page -= 1; }).finally(() => { loading = false; });
  }, { rootMargin: '200px 0px' }).observe(sentinel);
}

// На медленном/нестабильном соединении иногда случается, что /js/product.js не успевает
// (или не смог) загрузиться к моменту, когда init()/handleRoute() доходит до прямой ссылки
// на товар — тогда showProduct(id) падает с "showProduct is not defined", и человек
// остаётся на пустой странице (поймано через лог ошибок в админке). Вместо падения —
// одна попытка перезагрузить страницу (обычно решает проблему сама); если не помогло —
// просто логируем и не зацикливаемся в бесконечные перезагрузки.
function safeShowProduct(id) {
  if (typeof showProduct === 'function') { showProduct(id); return; }
  let retried = false;
  try { retried = sessionStorage.getItem('__productLoadRetry') === location.href; } catch (e) {}
  if (retried) {
    if (window.logClientError) window.logClientError('showProduct всё ещё не определена после перезагрузки', 'route-retry-failed');
    return;
  }
  try { sessionStorage.setItem('__productLoadRetry', location.href); } catch (e) {}
  location.reload();
}

// Та же природа проблемы, что у showProduct() выше, но для кнопки квиза на главной
// ("Uncaught ReferenceError: openQuiz is not defined" — поймано в логе ошибок): если
// кликнуть по ней в первые мгновения после открытия страницы, этот же огромный инлайн-
// скрипт может ещё не дойти до объявления openQuiz(). Тут достаточно короткого ожидания
// и повтора — это обычный клик по кнопке, а не переход по прямой ссылке, так что
// перезагружать всю страницу незачем.
function safeOpenQuiz(tries) {
  tries = tries || 0;
  if (typeof openQuiz === 'function') { openQuiz(); return; }
  if (tries >= 10) {
    if (window.logClientError) window.logClientError('openQuiz всё ещё не определена после ожидания', 'quiz-not-ready');
    return;
  }
  setTimeout(() => safeOpenQuiz(tries + 1), 300);
}

// Разбор URL: ?product= / ?q= / ?category= / #catalog / #favorites / #quiz / #consult / #cart / иначе — главная
function handleRoute() {
  _routing = true;
  try {
    const params = new URLSearchParams(location.search);
    const q = params.get('q');
    const cat = params.get('category');
    const prod = params.get('product');
    if (prod) { safeShowProduct(+prod); return; }
    if (q) {
      const inp = document.getElementById('searchInput');
      if (inp) inp.value = q;
      state.search = q; state.page = 1;
      showCatalog('all');
      return;
    }
    if (cat) { showCatalog(cat, (params.get('subcategory') || '').split(',').filter(Boolean)); return; }
    // ЧПУ
    let mProd = location.pathname.match(/^\/product\/(\d+)/);
    if (mProd) { safeShowProduct(+mProd[1]); return; }
    let mArt = location.pathname.match(/^\/articles(?:\/([^/]+))?\/?$/);
    if (mArt) { mArt[1] ? showArticle(mArt[1]) : showArticles(); return; }
    let mCat = location.pathname.match(/^\/catalog(?:\/([^/]+)(?:\/([^/]+))?)?\/?$/);
    if (mCat) {
      if (!mCat[1]) { showCatalog('all'); return; }
      const qsub = params.get('subcategory');
      const subs = mCat[2] ? [mCat[2]] : (qsub ? qsub.split(',').filter(Boolean) : []);
      showCatalog(mCat[1], subs);
      return;
    }
    if (location.hash === '#catalog') { showCatalog('all'); return; }
    if (location.hash === '#favorites') { showFavorites(); return; }
    if (location.hash === '#quiz') { openQuiz(); return; }
    if (location.hash === '#cart') {
      if (!document.getElementById('cartPanel').classList.contains('open')) toggleCart();
      return;
    }
    // Ссылка "Чат с нами" в футере/письмах — если уже вошли, ведём прямо в личный
    // кабинет на вкладку чата; если нет — открываем окно входа (чат доступен только
    // зарегистрированным клиентам, см. #account-chat в account.js). custState.customer
    // в этот момент ещё может быть не заполнен (приходит асинхронно, см. initAccount()
    // в site.js) — проверяем token: он есть в localStorage сразу, синхронно; если
    // окажется протухшим, account.js сам отправит обратно на "/#chat" (см. его init()).
    if (location.hash === '#chat') {
      if (window.custState && window.custState.token) location.href = '/account#chat';
      else openAccountModal();
      return;
    }
    if (location.pathname === '/') { showHome(); return; }   // чистый "/" → главная
    showNotFound();   // неизвестный адрес → 404
  } finally { _routing = false; }
}

// Подсветка активного пункта меню при SPA-переключении
function setActiveNav(name) {
  document.querySelectorAll('.main-nav [data-nav], .drawer-nav [data-nav]').forEach(a => {
    a.classList.toggle('active', a.dataset.nav === name);
  });
}

async function loadCategories() {
  let cats;
  if (window.__HYDRATE__ && window.__HYDRATE__.categories) {
    cats = window.__HYDRATE__.categories;
    window.__HYDRATE__.categories = null;
  } else {
    // Это часть самого первого запуска приложения — если сеть на телефоне именно
    // сейчас моргнула, не даём этому сорвать весь дальнейший init() навсегда.
    for (let attempt = 0; ; attempt++) {
      try { cats = await apiFetch('/api/categories'); break; }
      catch (e) {
        if (attempt >= 2) { cats = []; break; }
        await new Promise(r => setTimeout(r, 600));
      }
    }
  }
  state.categories = cats;
  renderCatTabs();
  loadHomeSubcats();
}

// Заполняет вкладки категорий в каталоге (у категорий — короткая подпись). Вызывается
// и здесь (на случай если catalogView уже был на странице), и из showCatalog() —
// чтобы вкладки точно появились, даже если каталог подгрузился позже первого захода.
const CAT_SHORT = { avtomojka: 'Автомойка', sto: 'СТО и автосервис', klining: 'Клининг' };
const CAT_DESC = {
  avtomojka: 'Портальные мойки, АВД, пылесосы, пена',
  sto: 'Подъёмники, шиномонтаж, компрессоры',
  klining: 'Поломоечные, подметальные машины и пылесосы'
};
function renderCatTabs() {
  const tabs = document.getElementById('catTabs');
  if (!tabs || tabs.dataset.filled) return;
  const cats = state.categories || [];
  const shortCat = c => CAT_SHORT[c.slug] || String(c.name).replace(/^Оборудование для\s+/i, '').trim() || c.name;
  tabs.innerHTML = `<button class="cat-tab cat-tab--all active" data-slug="all" onclick="selectCategory('all',this)">Все</button>` +
    cats.map(c => `<button class="cat-tab cat-tab--cat" data-slug="${c.slug}" onclick="selectCategory('${c.slug}',this)">${shortCat(c)}</button>`).join('');
  tabs.dataset.filled = '1';
}

const esc = s => String(s || '').replace(/'/g, "\\'");

// ===== Слайдер направлений (только категории) =====
async function loadHomeSubcats() {
  const wrap = document.getElementById('homeSubcatSlider');
  const track = document.getElementById('homeSubcatTrack');
  if (!wrap || !track) return;
  const cats = state.categories || [];
  if (!cats.length) { wrap.style.display = 'none'; return; }

  const iconImg = (icon, alt) => `<div class="subcat-slide-icon"><img src="${catThumbUrl(icon)}" alt="${esc(alt || '')}" loading="lazy"
    onerror="this.onerror=function(){this.onerror=function(){this.closest('.subcat-slide-icon').style.display='none'};this.src='/assets/icons/cat-wash.png'};this.src='${catIconUrl(icon)}'"></div>`;

  wrap.style.display = '';
  track.innerHTML = cats.map(c => `
    <a class="subcat-slide subcat-slide--cat" href="/catalog/${esc(c.slug)}" onclick="showCatalog('${esc(c.slug)}');return false;">
      <div class="subcat-slide-body">
        <div class="subcat-slide-name">${CAT_SHORT[c.slug] || c.name}</div>
        ${CAT_DESC[c.slug] ? `<div class="subcat-slide-desc">${CAT_DESC[c.slug]}</div>` : ''}
        <span class="subcat-slide-arrow" aria-hidden="true">→</span>
      </div>
      ${iconImg(c.icon, c.name)}
    </a>`).join('');
  track.onscroll = updateHomeSubcatBtns;
  requestAnimationFrame(updateHomeSubcatBtns);
}

function updateHomeSubcatBtns() {
  const track = document.getElementById('homeSubcatTrack');
  const wrap = document.getElementById('homeSubcatSlider');
  if (!track || !wrap) return;
  const prev = wrap.querySelector('.subcat-slider-btn.prev');
  const next = wrap.querySelector('.subcat-slider-btn.next');
  const max = track.scrollWidth - track.clientWidth - 2;
  if (prev) prev.disabled = track.scrollLeft <= 2;
  if (next) next.disabled = track.scrollLeft >= max;
}

function slideHomeSubcats(dir) {
  const track = document.getElementById('homeSubcatTrack');
  if (!track) return;
  const step = Math.max(track.clientWidth * 0.8, 240);
  track.scrollBy({ left: dir * step, behavior: 'smooth' });
}

// ===== VIEW SWITCHING =====
// Мгновенная прокрутка (без анимации) — при переходах между разделами на длинных
// страницах плавная анимация растягивалась на 2-3 секунды и выглядела как подвисание.
// Намеренно НЕ используем window.scrollTo({behavior:'instant'}) — на iPhone/Safari
// объектная форма ScrollToOptions в части версий срабатывает не как ожидается и может
// не выполниться вовсе, из-за чего страница товара обрывалась на середине рендера
// (не появлялись кнопки связи). Вместо этого на время отключаем плавность через CSS —
// это работает везде одинаково, включая Safari.
function instantScrollTo(x, y) {
  const prev = document.documentElement.style.scrollBehavior;
  document.documentElement.style.scrollBehavior = 'auto';
  window.scrollTo(x, y);
  document.documentElement.style.scrollBehavior = prev;
}
function scrollToView(id) {
  const el = document.getElementById(id);
  if (!el) return;
  // getBoundingClientRect сразу после смены display (в setView только что) форсировал
  // синхронный пересчёт лейаута прямо посреди скрипта ("Principled reflow" в DevTools
  // Performance) — откладываем чтение на следующий кадр, когда браузер и так считает
  // лейаут сам, без принудительного запроса.
  requestAnimationFrame(() => {
    // Отступ — реальная высота липкой шапки (а не захардкоженное число): после
    // редизайна шапка стала в два ряда и выше, фиксированные 72px оставляли
    // баннер главной торчать полоской сверху при переходе на другой экран.
    const header = document.querySelector('.site-header');
    const headerH = header ? header.offsetHeight : 72;
    const y = Math.max(0, el.getBoundingClientRect().top + window.scrollY - headerH - 8);
    instantScrollTo(0, y);
  });
}

// Разметка каждого экрана (home/catalog/product/notFound) сервер шлёт только для
// того, что реально нужно на этот адрес — остальные подгружаем сюда же по требованию,
// один раз, при первом переходе (дальше уже просто show/hide, как раньше).
const _viewPartial = { home: 'home', catalog: 'catalog', product: 'product', notFound: 'notfound', articles: 'articles', article: 'article' };
const _viewLoading = {};
async function ensureView(name) {
  if (document.getElementById(name + 'View')) return;
  if (!_viewLoading[name]) {
    _viewLoading[name] = fetch('/partials/' + _viewPartial[name] + '.html')
      .then(r => r.text())
      .then(html => {
        if (document.getElementById(name + 'View')) return; // подгрузили, пока ждали (двойной клик и т.п.)
        const tmp = document.createElement('div');
        tmp.innerHTML = html.trim();
        // Вставляем перед catalogAbout, а не recentSection — catalogAbout/catalogFaq
        // статично лежат в index.html РАНЬШЕ recentSection, так что вставка "перед
        // recentSection" на самом деле ставила подгруженный экран ПОСЛЕ about/FAQ —
        // SEO-текст и вопросы оказывались выше каталога/товара, если это первый за
        // визит переход на этот экран (home.html не грузит catalogView заранее).
        document.getElementById('main').insertBefore(tmp.firstElementChild, document.getElementById('catalogAbout'));
      })
      .catch(e => {
        // Сбой сети ("Failed to fetch") иначе навсегда застревал тут — следующий визит
        // на этот экран просто ждал бы уже отклонённый промис. Сбрасываем кэш, чтобы
        // в следующий раз (например, при повторном клике) запрос ушёл заново.
        _viewLoading[name] = null;
        throw e;
      });
  }
  return _viewLoading[name];
}

// catalogView подгружается в DOM лениво (см. ensureView) — если переход на страницу
// товара/статьи случился раньше, чем успел подгрузиться каталог (или подгрузка вовсе
// не удалась из-за обрыва сети), элементов каталога в DOM ещё/уже нет. Без этой
// проверки это валило "Cannot read properties of null (reading 'style')".
function setDisplay(id, value) {
  const el = document.getElementById(id);
  if (el) el.style.display = value;
}
async function setView(name) {
  await ensureView(name);
  // Остальные три экрана могут быть ещё не подгружены вообще (не просто скрыты) —
  // прятать нечего, пропускаем несуществующие.
  ['homeView', 'catalogView', 'productView', 'notFoundView', 'articlesView', 'articleView'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = (id === name + 'View') ? '' : 'none';
  });
  syncViewHeadings(name);
  renderSubcatBar();
  renderCatalogAbout();
  renderCatalogGallery();
  renderCatalogFaq();
}

// На странице должен быть ровно один <h1> — заголовок активного вида.
// Заголовки скрытых видов понижаем до <h2>, чтобы не плодить дубли для SEO.
function retagHeading(el, tag) {
  if (!el || el.tagName === tag) return;
  const n = document.createElement(tag);
  for (const a of el.attributes) n.setAttribute(a.name, a.value);
  n.innerHTML = el.innerHTML;
  el.replaceWith(n);
}
function syncViewHeadings(name) {
  const map = {
    home: document.getElementById('homeH1'),
    catalog: document.getElementById('catalogTitle'),
    product: document.querySelector('#productView .pv-name'),
    notFound: document.getElementById('nfTitle'),
    articles: document.getElementById('articlesTitle'),
    article: document.querySelector('#articleView .article-title'),
  };
  for (const [view, el] of Object.entries(map)) retagHeading(el, view === name ? 'H1' : 'H2');
}

async function showHome() {
  state.view = 'home';
  state.search = '';
  await setView('home');
  initQuizCta();   // если homeView подгрузился только сейчас — баннер квиза ещё не инициализирован
  loadHomeSubcats();   // то же самое для направлений на главной
  setActiveNav('home');
  renderRecent();
  setUrl('/');
  setMeta(SEO_HOME_TITLE, SEO_HOME_DESC, '/');
  instantScrollTo(0, 0);
  window.trackView('/');
}

const SEO_CAT_TITLE = {
  avtomojka: 'Оборудование для автомойки купить в Казахстане | SIGMA MARKET',
  sto: 'Оборудование для СТО и автосервиса купить в Казахстане | SIGMA MARKET',
  klining: 'Оборудование для клининга купить в Казахстане | SIGMA MARKET',
};

const SEO_CAT_DESC = {
  avtomojka: 'Профессиональное оборудование для автомоек: автоматические и роботизированные мойки для легковых и грузовых автомобилей, АВД, пылесосы и системы очистки воды. Доставка, монтаж и сервис по Казахстану.',
  sto: 'Профессиональное оборудование для СТО и автосервиса: подъёмники, компрессоры, шиномонтажное и пневматическое оборудование. Доставка, монтаж и сервис по Казахстану.',
  klining: 'Профессиональное клининговое оборудование: поломоечные и подметальные машины, пылесосы и аппараты высокого давления. Доставка и сервис по Казахстану.',
};
function applyCatalogMeta() {
  const sub = state.filters.subcat || [];
  const cat = (state.categories || []).find(c => c.slug === state.category);
  if (!cat) {
    if (state.search) {
      setMeta('Поиск: ' + state.search + ' — SIGMA MARKET',
        'Результаты поиска по каталогу SIGMA MARKET.', '/catalog', 'noindex, follow');
    } else {
      setMeta('Каталог оборудования для автомоек, СТО и клининга — SIGMA MARKET',
        'Автоматические автомойки AquaShark, АВД, подъемники Nussbaum, шиномонтаж HOFMANN, компрессоры, поломоечные и подметальные машины. Подбор, поставка, монтаж, доставка, пусконаладка и сервис.',
        '/catalog');
    }
    return;
  }
  let subRow = null;
  if (sub.length === 1) {
    subRow = (state.facets && state.facets.subcategories || []).find(s => s.slug === sub[0]) || null;
  }
  const subName = subRow ? subRow.name : '';
  // Title не обрезаем ни ручной, ни авто (Евгений просил)
  const title = subName
    ? (subRow.seo_title ? seoRaw(subRow.seo_title)
        : seoRaw(subName + ' — ' + cat.name + ' | SIGMA MARKET'))
    : (cat.seo_title ? seoRaw(cat.seo_title)
        : (SEO_CAT_TITLE[cat.slug] || (cat.name + ' — SIGMA MARKET')));
  const desc = subName
    ? (subRow.seo_description ? seoRaw(subRow.seo_description)
        : seoClip(subName + ' — ' + cat.name + '. Поставка, монтаж и сервис по Казахстану от SIGMA MARKET.', 175))
    : (cat.seo_description ? seoRaw(cat.seo_description)
        : (SEO_CAT_DESC[cat.slug]
        || seoClip(cat.name + '. Профессиональное оборудование для автомоек, СТО и клининга в Казахстане от SIGMA MARKET. Поставка по Казахстану.', 175)));
  // Несколько подкатегорий сразу — комбинация фильтров: не индексируем, canonical на категорию
  const multiSub = sub.length > 1;
  setMeta(title, desc, multiSub ? '/catalog/' + cat.slug : catalogUrl(), multiSub ? 'noindex, follow' : undefined);
}

// 404: адрес не распознан ЛИБО категория/товар с таким slug/id не существует
async function showNotFound() {
  state.view = 'notfound';
  await setView('notFound');
  setActiveNav('');
  setMeta('Страница не найдена — 404 | SIGMA MARKET',
    'Запрошенная страница не существует или была перемещена. Посмотрите каталог оборудования SIGMA MARKET.',
    location.pathname, 'noindex, follow');
  scrollToView('notFoundView');
}

async function showCatalog(slug, subcat) {
  // категория с таким slug не существует (и это не служебное "все") → 404
  if (slug && slug !== 'all' && state.categories && state.categories.length &&
      !state.categories.some(c => c.slug === slug)) {
    showNotFound();
    return;
  }
  state.view = 'catalog';
  state.category = slug || 'all';
  state.page = 1;
  state.filters = { subcat: Array.isArray(subcat) ? subcat : (subcat ? [subcat] : []) };
  state._builtFor = null;   // заставить перестроить панель фильтров
  setUrl(catalogUrl());
  await setView('catalog');
  renderCatTabs();   // на случай если catalogView подгрузился только сейчас
  setDisplay('catTabs', '');
  setDisplay('catalogFilters', '');
  document.getElementById('catalogLabel').textContent = 'каталог оборудования';
  setActiveNav('catalog');
  updateBreadcrumb();
  document.querySelectorAll('.cat-tab').forEach(t => t.classList.toggle('active', t.dataset.slug === state.category));
  // scrollToView считает высоту по текущему (ещё старому) содержимому сетки товаров —
  // ждём, пока loadProducts() реально вставит новые карточки, иначе на медленном
  // интернете прокрутка целится не туда (см. такой же фикс в product.js/showProduct).
  await loadProducts();
  renderRecent();
  scrollToView('catalogView');
  window.trackView(catalogUrl());
}

async function showFavorites() {
  state.view = 'favorites';
  state.page = 1;
  setUrl('/#favorites');
  await setView('catalog');
  setDisplay('catTabs', 'none');
  setDisplay('catalogFilters', 'none');
  document.getElementById('catalogLabel').textContent = 'сохранённое';
  document.getElementById('catalogTitle').textContent = `Избранное (${favIds.length})`;
  document.getElementById('crumbTrail').innerHTML = '';
  setActiveNav('favorites');
  setMeta('Избранное — SIGMA MARKET', 'Сохранённые товары в SIGMA MARKET.', '/#favorites');
  await loadFavorites();
  renderRecent();
  scrollToView('catalogView');
}

async function selectCategory(slug, btn) {
  state.category = slug;
  state.page = 1;
  state.filters = {};
  state._builtFor = null;
  setUrl(catalogUrl());
  document.querySelectorAll('.cat-tab').forEach(t => t.classList.remove('active'));
  if (btn) btn.classList.add('active');
  updateBreadcrumb();
  await loadProducts();
  scrollToView('catalogView');
}

function updateBreadcrumb() {
  setDisplay('catalogFilters', state.settings.filters.enabled === false ? 'none' : '');
  const cat = state.categories.find(c => c.slug === state.category);
  const sub = state.filters.subcat || [];
  const allSubs = (state.facets && state.facets.subcategories) || [];
  const bySlug = allSubs.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  let subName = '', subChain = [];   // subChain = [[name, slug]...] родители сверху вниз
  if (sub.length === 1) {
    let curS = bySlug[sub[0]];
    subName = curS ? curS.name : sub[0];
    const seen = new Set();
    while (curS && curS.parent_slug && !seen.has(curS.parent_slug)) {
      seen.add(curS.parent_slug);
      const par = bySlug[curS.parent_slug];
      if (!par) break;
      subChain.unshift([par.name, par.slug]);
      curS = par;
    }
  }
  // H1 = самое конкретное название раздела
  // (если в админке задан отдельный H1 — он; в крошках остаётся название)
  let h1 = 'Каталог оборудования для автомоек, СТО и клининга';
  const curSub = sub.length === 1 ? bySlug[sub[0]] : null;
  if (subName) h1 = (curSub && curSub.h1 && curSub.h1.trim()) || subName;
  else if (state.category !== 'all') h1 = cat ? ((cat.h1 && cat.h1.trim()) || cat.name) : state.category;
  document.getElementById('catalogTitle').textContent = h1;
  // Хлебные крошки — отдельной строкой
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const sep = ' <span style="color:#9aa39a">›</span> ';
  const parts = [
    '<a href="/" onclick="showHome();return false">Главная</a>',
    '<a href="/catalog" onclick="showCatalog(\'all\');return false">Каталог</a>',
  ];
  if (state.category !== 'all') {
    const cs = state.category;
    if (subName || sub.length > 1) {
      parts.push(`<a href="/catalog/${esc(cs)}" onclick="showCatalog('${esc(cs)}');return false">${esc(cat ? cat.name : cs)}</a>`);
    } else {
      parts.push(esc(cat ? cat.name : cs));
    }
    for (const [pName, pSlug] of subChain) {
      parts.push(`<a href="/catalog/${esc(cs)}/${esc(pSlug)}" onclick="pickSubcat('${esc(pSlug)}');return false">${esc(pName)}</a>`);
    }
  }
  if (subName) parts.push(esc(subName));
  else if (sub.length > 1) parts.push('подкатегорий: ' + sub.length);
  document.getElementById('crumbTrail').innerHTML = parts.join(sep);
}

// ===== PRODUCTS =====
// Если открыт прямой адрес каталога (/catalog/...) и это самый первый вызов без
// фильтров/поиска/страниц — сервер уже прислал ровно эти же товары в window.__HYDRATE__
// (см. seo.js/buildHydrate в server.js). Берём их вместо повторного похода на /api/products;
// любое изменение фильтров/страницы дальше всё равно идёт обычным fetch-ом.
function hydratedProducts() {
  const hy = window.__HYDRATE__;
  const hyFilter = hy && hy.productsFilter;
  const f = state.filters;
  if (!hy || !hy.products || !hyFilter) return null;
  if (state.page !== 1 || state.sort !== 'default' || state.search) return null;
  if ((f.brand && f.brand.length) || (f.subtype && f.subtype.length)) return null;
  if (f.priceMin || f.priceMax || f.perfMin || f.perfMax) return null;
  if (f.specFilters && Object.values(f.specFilters).some(v =>
    v.type === 'range' ? (v.min || v.max) : (v.values && v.values.length))) return null;
  if (state.category !== hyFilter.category) return null;
  if (((f.subcat && f.subcat[0]) || '') !== hyFilter.subcat) return null;
  const data = hy.products;
  hy.products = null;   // одноразовое использование
  return data;
}

async function loadProducts(opts) {
  const append = !!(opts && opts.append);
  const grid = document.getElementById('productGrid');

  const f = state.filters;
  const hydrated = !append && hydratedProducts();
  let data;
  if (hydrated) {
    data = hydrated;
  } else {
    if (!append) grid.innerHTML = '<div class="spinner"><div class="spin"></div>&nbsp; Загрузка…</div>';
    const qs = new URLSearchParams({ page: state.page, limit: state.limit, sort: state.sort, facets: '1' });
    if (state.category !== 'all') qs.set('category', state.category);
    if (f.subcat && f.subcat.length) qs.set('subcategory', f.subcat.join(','));
    if (state.search) qs.set('search', state.search);
    if (f.brand && f.brand.length) qs.set('brand', f.brand.join(','));
    if (f.subtype && f.subtype.length) qs.set('subtype', f.subtype.join(','));
    if (f.priceMin) qs.set('priceMin', f.priceMin);
    if (f.priceMax) qs.set('priceMax', f.priceMax);
    if (f.perfMin) qs.set('perfMin', f.perfMin);
    if (f.perfMax) qs.set('perfMax', f.perfMax);
    if (f.specFilters) {
      const sf = {};
      for (const [k, v] of Object.entries(f.specFilters)) {
        if (v.type === 'range' ? (v.min || v.max) : (v.values && v.values.length)) sf[k] = v;
      }
      if (Object.keys(sf).length) qs.set('specFilters', JSON.stringify(sf));
    }
    // Сбой сети на мобильном ("Failed to fetch") раньше тихо обрывал всю функцию —
    // сетка товаров застревала на спиннере навсегда. Пробуем ещё пару раз сами.
    for (let attempt = 0; ; attempt++) {
      try { data = await apiFetch('/api/products?' + qs.toString()); break; }
      catch (e) {
        if (attempt >= 2) {
          if (!append) grid.innerHTML = `<div class="spinner">Не удалось загрузить товары — проверьте интернет.
            <button type="button" class="btn-catalog" onclick="loadProducts()" style="margin-top:12px">Повторить</button></div>`;
          return;
        }
        await new Promise(r => setTimeout(r, 600));
      }
    }
  }
  // Сервер отличает «подкатегории вообще нет» от «есть, но пока пусто» — в первом
  // случае это настоящий 404, а не «Ничего не найдено» с пустым каталогом.
  if (data.subcategoryNotFound) { showNotFound(); return; }
  state.total = data.total || 0;

  if (append) {
    // Подгрузка при скролле (мобильная версия) — только дописываем карточки,
    // не трогаем фильтры/хлебные крошки/шапку каталога, чтобы не дёргать страницу.
    grid.insertAdjacentHTML('beforeend', data.products.map(p => cardHtml(p)).join(''));
    renderPagination(data.total);
    return;
  }

  if (data.facets) {
    state.facets = data.facets;
    // Перестраиваем панель фильтров при смене категории ИЛИ подкатегории — набор
    // фильтров по характеристикам (specFacets) зависит от того, какая подкатегория
    // выбрана (см. queries.js), поэтому одной категории уже недостаточно как ключа.
    const builtKey = state.category + '|' + ((f.subcat || []).join(','));
    if (state._builtFor !== builtKey) { buildFilters(); state._builtFor = builtKey; }
    else syncFilterChecks();
  } else {
    setDisplay('catalogFilters', 'none');
    const filtersBtn = document.querySelector('.btn-filters-mobile');
    if (filtersBtn) filtersBtn.style.display = 'none';
  }
  if (state.view === 'catalog') { updateBreadcrumb(); applyCatalogMeta(); }
  renderCatalogAbout();
  renderCatalogGallery();
  renderCatalogFaq();
  renderActiveFilters();
  document.getElementById('resultsCount').textContent = `Найдено: ${data.total} товаров`;

  if (!data.products.length) {
    grid.innerHTML = '<div class="spinner">Ничего не найдено. Попробуйте изменить фильтры.</div>';
    document.getElementById('pagination').innerHTML = '';
    return;
  }
  grid.innerHTML = data.products.map((p, i) => cardHtml(p, i)).join('');
  renderPagination(data.total);
}

async function loadFavorites() {
  const grid = document.getElementById('productGrid');
  document.getElementById('activeFilters').innerHTML = '';
  if (!favIds.length) {
    grid.innerHTML = '<div class="spinner">В избранном пока пусто. Нажмите ♡ на карточке товара.</div>';
    document.getElementById('pagination').innerHTML = '';
    document.getElementById('resultsCount').textContent = '';
    return;
  }
  grid.innerHTML = '<div class="spinner"><div class="spin"></div></div>';
  const items = await Promise.all(favIds.map(id => apiFetch('/api/products/' + id)
    .catch(e => { window.logClientError('Избранное: не загрузился товар #' + id + ': ' + (e && (e.message || e)), 'favorites'); return null; })));
  const products = items.filter(Boolean);
  document.getElementById('resultsCount').textContent = `В избранном: ${products.length}`;
  grid.innerHTML = products.map((p, i) => cardHtml(p, i)).join('');
  document.getElementById('pagination').innerHTML = '';
}

// ===== ФИЛЬТРЫ =====
function buildFilters() {
  const s = state.settings.filters || {};
  if (s.enabled === false) { setDisplay('catalogFilters', 'none'); return; }
  const fc = state.facets; if (!fc) return;
  const f = state.filters;
  let html = '';

  // Подкатегория в панели фильтров убрана по просьбе Миры — для выбора подкатегории
  // уже есть отдельная лента вкладок над каталогом (subcatBar/renderSubcatBar), дублировать
  // тот же выбор ещё и радио-списком в фильтрах не нужно.

  if (s.brand !== false && fc.brands.length) {
    html += `<div class="filter-group"><h4>Бренд</h4>` +
      fc.brands.map(b => `<label class="filter-check"><input type="checkbox" value="${b}"
        ${(f.brand||[]).includes(b)?'checked':''} onchange="toggleArrFilter('brand',this.value)"> ${b === '__none__' ? 'Другой' : b}</label>`).join('') +
      `</div>`;
  }
  // if (s.subtype !== false && fc.subtypes.length) {
  //   html += `<div class="filter-group"><h4>Тип</h4>` +
  //     fc.subtypes.map(b => `<label class="filter-check"><input type="checkbox" value="${b}"
  //       ${(f.subtype||[]).includes(b)?'checked':''} onchange="toggleArrFilter('subtype',this.value)"> ${b}</label>`).join('') +
  //     `</div>`;
  // }
  if (s.price !== false && fc.priceMax > fc.priceMin) {
    html += `<div class="filter-group"><h4>Цена, ₸</h4>
      <div class="filter-range">
        <input type="number" placeholder="от" value="${f.priceMin||''}" oninput="state.filters.priceMin=this.value" onchange="reloadFiltered()">
        <input type="number" placeholder="до ${formatPriceCompact(fc.priceMax)}" value="${f.priceMax||''}" oninput="state.filters.priceMax=this.value" onchange="reloadFiltered()">
      </div></div>`;
  }
  if (s.perf !== false && fc.perfMax > fc.perfMin) {
    html += `<div class="filter-group"><h4>Производительность</h4>
      <div class="filter-range">
        <input type="number" placeholder="от ${fc.perfMin}" value="${f.perfMin||''}" oninput="state.filters.perfMin=this.value" onchange="reloadFiltered()">
        <input type="number" placeholder="до ${fc.perfMax}" value="${f.perfMax||''}" oninput="state.filters.perfMax=this.value" onchange="reloadFiltered()">
      </div></div>`;
  }
  // Фильтры по характеристикам товара (specs) — список берётся из fc.specFacets, который
  // сервер строит по настройке filter_specs КАЖДОЙ подкатегории (см. админку, карточка
  // подкатегории) — какие характеристики показывать фильтром решают там, а не здесь кодом.
  // Единицы измерения для заголовка (как у «Цена, ₸») — только для известных характеристик;
  // для новых, которых здесь нет, заголовок просто без единиц — это не ломает фильтр.
  const SPEC_UNITS = { 'Производительность по площади': ', м²/ч' };
  const specLabel = key => esc(key) + (SPEC_UNITS[key] || '');
  (fc.specFacets || []).forEach(facet => {
    const cur = (f.specFilters || {})[facet.key] || {};
    if (facet.type === 'enum') {
      html += `<div class="filter-group"><h4>${specLabel(facet.key)}</h4>` +
        facet.options.map(v => `<label class="filter-check"><input type="checkbox" value="${esc(v)}"
          ${(cur.values||[]).includes(v)?'checked':''} onchange="toggleSpecFilter('${esc(facet.key)}',this.value)"> ${esc(v)}</label>`).join('') +
        `</div>`;
    } else if (facet.type === 'range' && facet.max > facet.min) {
      html += `<div class="filter-group"><h4>${specLabel(facet.key)}</h4>
        <div class="filter-range">
          <input type="number" placeholder="от ${facet.min}" value="${cur.min||''}" oninput="setSpecRange('${esc(facet.key)}','min',this.value)" onchange="reloadFiltered()">
          <input type="number" placeholder="до ${facet.max}" value="${cur.max||''}" oninput="setSpecRange('${esc(facet.key)}','max',this.value)" onchange="reloadFiltered()">
        </div></div>`;
    }
  });
  const panel = document.getElementById('catalogFilters');
  const mBtn = document.querySelector('.btn-filters-mobile');
  if (!html) {
    panel.style.display = 'none';
    if (mBtn) mBtn.style.display = 'none';
    return;
  }
  panel.style.display = '';
  if (mBtn) mBtn.style.display = '';
  document.getElementById('filtersBody').innerHTML = html;
  renderSubcatBar();
}

function toggleArrFilter(key, val) {
  const arr = state.filters[key] || (state.filters[key] = []);
  const i = arr.indexOf(val);
  i === -1 ? arr.push(val) : arr.splice(i, 1);
  if (key === 'subcat') setUrl(catalogUrl());
  reloadFiltered();
}
// toggleArrFilter, но для фильтров по характеристикам (specFilters), ключ — произвольное
// название характеристики (из filter_specs подкатегории), а не фиксированный список имён.
function toggleSpecFilter(key, val) {
  const sf = state.filters.specFilters || (state.filters.specFilters = {});
  const cur = sf[key] || (sf[key] = { type: 'enum', values: [] });
  const i = (cur.values || (cur.values = [])).indexOf(val);
  i === -1 ? cur.values.push(val) : cur.values.splice(i, 1);
  reloadFiltered();
}
function setSpecRange(key, field, val) {
  const sf = state.filters.specFilters || (state.filters.specFilters = {});
  const cur = sf[key] || (sf[key] = { type: 'range' });
  cur[field] = val;
}
// синхронизирует чекбоксы/поля панели с state.filters (без перестроения DOM)
function syncFilterChecks() {
  const f = state.filters;
  document.querySelectorAll('#filtersBody input[type="checkbox"]').forEach(cb => {
    const m = (cb.getAttribute('onchange') || '').match(/toggleArrFilter\('(\w+)'/);
    if (m) { cb.checked = (f[m[1]] || []).includes(cb.value); return; }
    const m2 = (cb.getAttribute('onchange') || '').match(/toggleSpecFilter\('([^']*)'/);
    if (m2) { const cur = (f.specFilters || {})[m2[1]]; cb.checked = !!(cur && cur.values && cur.values.includes(cb.value)); }
  });
  const curSub = (f.subcat || [])[0] || '';
  document.querySelectorAll('#filtersBody input[name="fltSubcat"]').forEach(r => { r.checked = (r.value === curSub); });
  renderSubcatBar();
}

// Лента подкатегорий над каталогом — «проваливание»: один ряд текущего уровня
function renderSubcatBar() {
  const bar = document.getElementById('subcatBar');
  if (!bar) return;   // catalogView ещё не подгружен (мы на другом экране) — рендерить нечего
  const all = (state.facets && state.facets.subcategories) || [];
  if (state.view !== 'catalog' || state.category === 'all' || all.length < 2) { bar.style.display = 'none'; return; }
  const sel = (state.filters.subcat || [])[0] || null;
  const bySlug = all.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  const kidsOf = ps => all.filter(s => s.parent_slug === ps);

  // раскрытый уровень: выбрана группа с детьми → она сама; выбран лист → его родитель; иначе — верх
  let level = null;
  if (sel && bySlug[sel]) {
    const s = bySlug[sel];
    level = kidsOf(sel).length ? sel : (s.parent_slug || null);
  }
  const rowItems = level ? kidsOf(level) : all.filter(s => !s.parent_slug);
  const par = level ? bySlug[level] : null;
  // Название подкатегории в табе — всегда полностью, как в админке (раньше тут
  // вырезался повторяющийся префикс родителя, но Мира попросила не сокращать).
  // Карточки подкатегорий: фото (иконка подкатегории или первый товар — s.thumb с сервера),
  // полное название и бейдж с количеством; первая плитка — зелёная «Все категории».
  const thumb = s => s.thumb
    ? `<span class="subcat-card-img"><img src="${catThumbUrl(s.thumb)}" alt="" width="66" height="66" decoding="async" onerror="this.onerror=function(){this.closest('.subcat-card-img').classList.add('is-empty');this.remove()};this.src='${catIconUrl(s.thumb)}'"></span>`
    : `<span class="subcat-card-img is-empty"></span>`;
  const card = s => `<a class="subcat-card${sel === s.slug ? ' active' : ''}" href="/catalog/${esc(state.category)}/${esc(s.slug)}" onclick="pickSubcat('${esc(s.slug)}');return false;">
      ${thumb(s)}
      <span class="subcat-card-text"><span class="subcat-card-name">${esc(s.name)}</span><span class="subcat-card-cnt">${s.cnt}</span></span>
    </a>`;
  const ICON_ALL = `<img src="/assets/subcat-icons/_all.webp?v=3" alt="" width="44" height="44" decoding="async">`;
  const ICON_UP = `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>`;
  const allTile = (label, cnt, active, onclick, href) => `<a class="subcat-card subcat-card--all${active ? ' active' : ''}" href="${href}" onclick="${onclick};return false;">
      <span class="subcat-card-icon">${ICON_ALL}</span>
      <span class="subcat-card-text"><span class="subcat-card-name">${label}</span>${cnt != null ? `<span class="subcat-card-cnt">${cnt}</span>` : ''}</span>
    </a>`;

  let html = '', upHtml = '';
  if (level) {
    const upSlug = par.parent_slug || '';
    const upLabel = upSlug ? bySlug[upSlug].name : 'Все разделы';
    // «назад» — узкая карточка слева от сетки (Мира попросила сделать её короче остальных)
    upHtml = `<a class="subcat-card subcat-card--up" href="/catalog/${esc(state.category)}${upSlug ? '/' + esc(upSlug) : ''}" onclick="pickSubcat('${esc(upSlug)}');return false;">
      <span class="subcat-card-icon">${ICON_UP}</span>
      <span class="subcat-card-text"><span class="subcat-card-name">${esc(upLabel)}</span></span>
    </a>`;
    html += allTile(`Все «${esc(par.name)}»`, par.cnt, sel === level, `pickSubcat('${esc(level)}')`, `/catalog/${esc(state.category)}/${esc(level)}`);
  } else {
    // число на «Все категории» — сколько товаров во всём разделе; запоминаем его, пока
    // подкатегория не выбрана, чтобы при выборе подкатегории оно не прыгало
    const noOtherFilters = Object.entries(state.filters).every(([k, v]) => k === 'subcat' || k === 'specFilters' || v == null || v === '' || (Array.isArray(v) && !v.length)) && !state.search;
    if (!sel && state.total && noOtherFilters) state.allSubcatCnt = { cat: state.category, n: state.total };
    const cached = state.allSubcatCnt && state.allSubcatCnt.cat === state.category ? state.allSubcatCnt.n : null;
    const total = cached != null ? cached : rowItems.reduce((n, s) => n + (s.cnt || 0), 0);
    html += allTile('Все категории', total, !sel, 'clearSubcatFilter()', `/catalog/${esc(state.category)}`);
  }
  html += rowItems.map(card).join('');
  bar.style.display = 'block';
  bar.innerHTML = upHtml
    ? `<div class="subcat-wrap">${upHtml}<div class="subcat-grid">${html}</div></div>`
    : `<div class="subcat-grid">${html}</div>`;
}
function pickSubcat(slug) {
  state.filters.subcat = slug ? [slug] : [];
  // Фильтры по характеристикам свои у каждой подкатегории — при переходе в другую
  // (или на "Все") старые выбранные значения могут вообще не существовать там и незаметно
  // отфильтровать все товары (0 найдено без объяснений), поэтому сбрасываем их здесь же.
  state.filters.specFilters = {};
  setUrl(catalogUrl());
  reloadFiltered();
}
function clearSubcatFilter() {
  state.filters.subcat = [];
  state.filters.specFilters = {};
  setUrl(catalogUrl());
  reloadFiltered();
}
function reloadFiltered() { state.page = 1; loadProducts(); }
function openFilters() {
  document.getElementById('catalogFilters').classList.add('open');
  document.getElementById('filtersOverlay').classList.add('open');
}
function closeFilters() {
  document.getElementById('catalogFilters').classList.remove('open');
  document.getElementById('filtersOverlay').classList.remove('open');
}
function resetFilters() {
  state.filters = {};
  state.search = '';
  const inp = document.getElementById('searchInput');
  if (inp) inp.value = '';
  document.querySelectorAll('#filtersBody input').forEach(i => { if (i.type === 'checkbox') i.checked = false; else i.value = ''; });
  setUrl(catalogUrl());
  reloadFiltered();
}
function clearSearch() {
  state.search = '';
  const inp = document.getElementById('searchInput');
  if (inp) inp.value = '';
  reloadFiltered();
}
function renderActiveFilters() {
  const f = state.filters, chips = [];
  // Поиск — отдельная плашка: он не сбрасывается при переключении категорий/подкатегорий
  // и молча продолжает применяться вместе с ними (можно случайно получить «Найдено: 0»
  // из-за забытого поиска), поэтому его тоже нужно уметь снять отдельно.
  if (state.search) chips.push([`Поиск: «${state.search}»`, clearSearch]);
  const subs = (state.facets && state.facets.subcategories) || [];
  (f.subcat || []).forEach(sl => {
    const sc = subs.find(x => x.slug === sl);
    chips.push([sc ? sc.name : sl, () => toggleArrFilter('subcat', sl)]);
  });
  (f.brand || []).forEach(b => chips.push([`Бренд: ${b === '__none__' ? 'Другой' : b}`, () => toggleArrFilter('brand', b)]));
  (f.subtype || []).forEach(b => chips.push([`Тип: ${b}`, () => toggleArrFilter('subtype', b)]));
  if (f.priceMin || f.priceMax) chips.push([`Цена ${f.priceMin||'0'}–${f.priceMax||'∞'}`, () => { f.priceMin=f.priceMax=null; buildFilters(); reloadFiltered(); }]);
  if (f.perfMin || f.perfMax) chips.push([`Произв. ${f.perfMin||'0'}–${f.perfMax||'∞'}`, () => { f.perfMin=f.perfMax=null; buildFilters(); reloadFiltered(); }]);
  Object.entries(f.specFilters || {}).forEach(([key, v]) => {
    if (v.type === 'enum') {
      (v.values || []).forEach(val => chips.push([`${key}: ${val}`, () => toggleSpecFilter(key, val)]));
    } else if (v.type === 'range' && (v.min || v.max)) {
      chips.push([`${key} ${v.min||'0'}–${v.max||'∞'}`, () => { v.min=v.max=null; buildFilters(); reloadFiltered(); }]);
    }
  });
  const el = document.getElementById('activeFilters');
  el.innerHTML = chips.map((c, i) => `<button class="chip" data-i="${i}">${c[0]} ✕</button>`).join('');
  el.querySelectorAll('.chip').forEach((b, i) => b.onclick = chips[i][1]);
}

// thumbIconUrl() теперь определена в site.js (грузится раньше этого файла) — см.
// комментарий там же.
function cardHtml(p, idx) {
  // Сетка каталога на десктопе — несколько колонок в ряд (в зависимости от ширины
  // экрана), так что LCP-элементом страницы может оказаться не только самая первая
  // карточка, а любая из первой видимой строки — DevTools как раз и находил на это
  // "ленивую" карточку не под индексом 0. Поэтому не ленивые — первые 4 (с запасом на
  // самую широкую сетку), а fetchpriority="high" — только у настоящей первой (ровно
  // один кандидат на LCP, как и рекомендует Google).
  const isFirst = idx === 0;
  const eager = typeof idx === 'number' && idx < 4;
  const imgHtml = p.icon
    ? (isFirst
        ? `<img src="${thumbIconUrl(p.icon)}" alt="${p.name}" fetchpriority="high" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${p.icon}'">`
        : eager
        ? `<img src="${thumbIconUrl(p.icon)}" alt="${p.name}" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${p.icon}'">`
        : `<img src="${thumbIconUrl(p.icon)}" alt="${p.name}" loading="lazy" onerror="this.onerror=function(){this.style.display='none'};this.src='/icons/${p.icon}'">`)
    : `<span class="card-emoji">${getCatEmoji(p.category_slug)}</span>`;
  const cardBonus = window.bonusForPrice(p.price);
  // Бонус — первой строкой НАД ценой (в той же колонке card-price-block), а не отдельным
  // блоком сбоку: раньше card-bonus был соседом price-block внутри card-footer-row (это
  // flex-строка), из-за чего бонус оказывался справа от цены на одной линии с ней.
  const priceHtml = p.price_on_request
    ? `<div class="card-price-request">Цена по запросу</div>`
    : p.price ? `<div class="card-price-block">
        ${cardBonus ? `<div class="card-bonus">+${cardBonus.toLocaleString('ru-KZ')} ₸</div>` : ''}
        ${p.old_price ? `<div class="card-price-old">${formatPrice(p.old_price)}</div>` : ''}
        <span class="card-price${p.old_price ? ' card-price-sale' : ''}">${formatPrice(p.price)}</span>
      </div>`
    : `<div class="card-price-request">Уточните цену</div>`;
  // Товары "по запросу" тоже можно класть в корзину — renderCart()/submitOrder() ниже
  // уже давно считают их отдельно ("+ по запросу" в итоге, price:0 в заявке), так что
  // отдельная кнопка "Запросить цену" тут больше не нужна: узнать цену можно, оформив
  // заявку из корзины, как и для обычных товаров.
  const inCartNow = state.cart.some(i => i.id === p.id);
  const addBtn = `<button class="btn-buy${inCartNow ? ' in-cart' : ''}" data-id="${p.id}" onclick="event.stopPropagation();catalogToggleCart(${p.id})">${inCartNow ? '✅ В корзине' : 'В корзину'}</button>`;
  const favOn = favIds.includes(p.id);
  const cmpOn = compareIds.includes(p.id);
  const favBtn = state.settings.favorites !== false
    ? `<button class="card-fav${favOn?' on':''}" title="В избранное" onclick="event.stopPropagation();toggleFav(${p.id})">${favOn?'♥':'♡'}</button>` : '';
  const cmpBtn = state.settings.compare !== false
    ? `<label class="card-compare" onclick="event.stopPropagation()"><input type="checkbox" ${cmpOn?'checked':''} onchange="toggleCompare(${p.id})"> Сравнить</label>` : '';
  // Таймер до конца скидки — там же, где бейдж/лента скидки (над картинкой), не отдельной
  // строкой ниже: это одно и то же сообщение "скидка ограничена по времени". Для ленты
  // "Акция" угол уже занят диагональю, поэтому таймер уходит вправо, под сердечко.
  const isRibbon = p.discount_mode === 'price';
  const badgesHtml = featuredBadgesHtml(p, discountBadgeHtml(p) + (isRibbon ? '' : countdownHtml(p, 'card-countdown')));
  const ribbonHtml = discountRibbonHtml(p);
  const ribbonCountdownHtml = isRibbon ? countdownHtml(p, 'card-countdown card-countdown-corner') : '';

  return `<div class="product-card${(badgesHtml||ribbonHtml)?' featured':''}" onclick="openModal(${p.id})">
    ${ribbonHtml}
    <div class="card-img-wrap">
      ${badgesHtml}
      ${ribbonCountdownHtml}
      ${favBtn}
      ${imgHtml}
    </div>
    <div class="card-body">
      ${p.brand ? `<div class="card-brand">${p.brand}</div>` : ''}
      <a class="card-name" href="${productUrl(p)}" onclick="event.stopPropagation();openModal(${p.id});return false;">${p.name}</a>
      ${p.article ? `<div class="card-article">Арт: ${p.article}</div>` : ''}
    </div>
    <div class="card-footer-row">
      ${priceHtml}
      <div class="card-footer-right">
        ${savePillHtml(p, 'card-save-pill')}
        <a class="btn-detail" href="${productUrl(p)}" onclick="event.stopPropagation();openModal(${p.id});return false;">Подробнее <svg viewBox="0 0 24 24" fill="#087737" aria-hidden="true"><path fill-rule="evenodd" d="M12 0a12 12 0 1 0 0 24 12 12 0 0 0 0-24ZM6.5 11.3h8.7l-3-3 1-1L17.9 12l-4.7 4.7-1-1 3-3H6.5Z"/></svg></a>
      </div>
    </div>
    <div class="card-actions-row">${addBtn}${cmpBtn}</div>
  </div>`;
}

function renderPagination(total) {
  const pages = Math.ceil(total / state.limit);
  const el = document.getElementById('pagination');
  if (pages <= 1) { el.innerHTML=''; return; }
  let html = '';
  if (state.page > 1) html += `<button class="page-btn" onclick="goPage(${state.page-1})">← Назад</button>`;
  for (let i = Math.max(1, state.page-2); i <= Math.min(pages, state.page+2); i++) {
    html += `<button class="page-btn${i===state.page?' active':''}" onclick="goPage(${i})">${i}</button>`;
  }
  if (state.page < pages) html += `<button class="page-btn" onclick="goPage(${state.page+1})">Вперёд →</button>`;
  el.innerHTML = html;
}

async function goPage(p) { state.page = p; await loadProducts(); instantScrollTo(0, 300); }
function applySort(v) { state.sort = v; state.page = 1; loadProducts(); }

// ===== КАРТОЧКА ТОВАРА =====
// Вынесена в /js/product.js: showProduct, openModal, closeModal, miniCard,
// requestModal, renderPvFav, pvSetImg, pvNav, ytEmbed

// ===== CART =====
function addToCart(id) {
  const existing = state.cart.find(i => i.id === id);
  if (existing) { existing.qty++; saveCart(); renderCart(); showToast('✅ Количество обновлено', 'green'); return; }
  fetch(`/api/products/${id}`).then(r=>r.json()).then(p => {
    state.cart.push({ id:p.id, name:p.name, price:p.price, price_on_request:p.price_on_request, icon:p.icon, brand:p.brand, category_slug:p.category_slug, qty:1 });
    saveCart(); renderCart(); showToast('✅ Добавлено в корзину', 'green');
  });
}
function removeFromCart(id) {
  state.cart = state.cart.filter(i=>i.id!==id);
  saveCart(); renderCart();
  // Если это тот же товар, что сейчас открыт на странице товара — синхронизируем и
  // главную кнопку "В корзине" там обратно на "Добавить в корзину" (см. pvToggleCart
  // в product.js) — иначе она соврёт, если убрали товар прямо из попапа корзины.
  const pvBtn = document.getElementById('pvCtaCart');
  if (pvBtn && state.productId === id) {
    pvBtn.classList.remove('in-cart');
    pvBtn.innerHTML = `<span class="pv-cta-icon">${typeof PV_ICON_CART !== 'undefined' ? PV_ICON_CART : '🛒'}</span><span class="pv-cta-text"><b>Добавить в корзину</b></span>`;
  }
  // Кнопки "В корзину" в каталоге/похожих товарах — та же синхронизация (см. cardHtml,
  // catalogToggleCart ниже): таких кнопок на один и тот же товар может быть несколько
  // на экране разом (сетка + "похожие"), обновляем все сразу.
  document.querySelectorAll(`.btn-buy[data-id="${id}"]`).forEach(btn => {
    btn.classList.remove('in-cart');
    btn.textContent = 'В корзину';
  });
}
// Кнопка "В корзину" в каталоге/похожих товарах (см. cardHtml) — та же логика, что и
// pvToggleCart на странице товара: не в корзине — добавляет и открывает корзину; уже в
// корзине — просто открывает корзину, товар не трогаем.
function catalogToggleCart(id) {
  const inCart = state.cart.some(i => i.id === id);
  const panel = document.getElementById('cartPanel');
  if (inCart) {
    if (panel && !panel.classList.contains('open')) toggleCart();
    return;
  }
  addToCart(id);
  if (panel && !panel.classList.contains('open')) toggleCart();
  document.querySelectorAll(`.btn-buy[data-id="${id}"]`).forEach(btn => {
    btn.classList.add('in-cart');
    btn.textContent = '✅ В корзине';
  });
}
function changeQty(id, d) { const i = state.cart.find(i=>i.id===id); if(i){ i.qty=Math.min(20,Math.max(1,i.qty+d)); saveCart(); renderCart(); } }
function saveCart() {
  try { localStorage.setItem('cart', JSON.stringify(state.cart)); } catch (e) {}
  document.getElementById('cartCount').textContent = state.cart.reduce((s,i)=>s+i.qty,0);
}
function renderCart() {
  // Корзина восстанавливается из localStorage сразу при загрузке скрипта — если в этот
  // момент разметка header/корзины ещё не успела распарситься (боты/краулеры иногда
  // обрывают или по-своему выполняют JS), элементов ещё нет — тихо выходим, а не падаем.
  const cartCountEl = document.getElementById('cartCount');
  if (!cartCountEl) return;
  cartCountEl.textContent = state.cart.reduce((s,i)=>s+i.qty,0);
  refreshCartBonus();
  const el = document.getElementById('cartItems');
  if (!el) return;
  if (!state.cart.length) {
    el.innerHTML = `<div class="cart-empty"><span>🛒</span>Корзина пуста.<br>Добавьте товары из каталога.</div>`;
    document.getElementById('cartTotal').textContent = '0 ₸';
    refreshCartRegisterNudge(0);
    refreshCartEarnPreview(0);
    return;
  }
  el.innerHTML = state.cart.map(item=>`
    <div class="cart-item">
      <div class="cart-item-img">${item.icon?`<img src="${thumbIconUrl(item.icon)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='/icons/${item.icon}'">`:getCatEmoji(item.category_slug||'')}</div>
      <div class="cart-item-info">
        <div class="cart-item-name">${item.name}</div>
        <div class="cart-item-price ${item.price_on_request?'request':''}">${item.price_on_request?'По запросу':formatPrice(item.price*item.qty)}</div>
        <div class="qty-control">
          <button class="qty-btn" onclick="changeQty(${item.id},-1)">−</button>
          <span class="qty-val">${item.qty}</span>
          <button class="qty-btn" onclick="changeQty(${item.id},1)">+</button>
        </div>
      </div>
      <button class="cart-remove" onclick="removeFromCart(${item.id})">🗑</button>
    </div>`).join('');
  const total = state.cart.filter(i=>!i.price_on_request).reduce((s,i)=>s+i.price*i.qty,0);
  const hasReq = state.cart.some(i=>i.price_on_request);
  const bonusUsed = cartBonusToUse(total);
  document.getElementById('cartTotal').textContent = formatPrice(total - bonusUsed)+(hasReq?' + по запросу':'')+(bonusUsed?` (списано ${formatPrice(bonusUsed)} бонусов)`:'');
  refreshCartRegisterNudge(total);
  refreshCartEarnPreview(total - bonusUsed);
}
// Сколько бонусов клиент получил бы с этого заказа, если бы зарегистрировался —
// показываем гостю в корзине как стимул войти (см. cartBonusRow — то же самое,
// но для уже вошедших, там речь о списании накопленного).
function refreshCartRegisterNudge(total) {
  const box = document.getElementById('cartRegisterNudge');
  if (!box) return;
  const loggedIn = window.custState && window.custState.customer;
  const b = state.settings && state.settings.bonus;
  const hide = () => { box.style.display = 'none'; };
  if (loggedIn || !b || !b.visible || !b.enabled) return hide();
  // Показываем оба стимула сразу, когда оба настроены: разовый бонус за регистрацию
  // и процент с покупок. Есть товары в корзине — процент считаем от суммы именно
  // этого заказа; пустая корзина — просто называем ставку (% с каждой покупки),
  // чтобы предложение зарегистрироваться было понятно и до того, как положили товар.
  const regBonus = b.register_bonus > 0 ? formatPrice(b.register_bonus) : null;
  const orderAmount = (total && b.earn_percent) ? Math.round(total * b.earn_percent / 100) : 0;
  let text = '';
  if (orderAmount > 0) {
    text = regBonus
      ? `🎁 Зарегистрируйтесь — получите <b>${regBonus}</b> за регистрацию и ещё <b>${formatPrice(orderAmount)}</b> бонусами с этого заказа`
      : `🎁 Зарегистрируйтесь — получите <b>${formatPrice(orderAmount)}</b> бонусами с этого заказа`;
  } else if (regBonus) {
    text = b.earn_percent > 0
      ? `🎁 Зарегистрируйтесь — получите <b>${regBonus}</b> бонусами за регистрацию и <b>с каждой покупки</b>`
      : `🎁 Зарегистрируйтесь — получите <b>${regBonus}</b> бонусами за регистрацию`;
  }
  if (!text) return hide();
  box.style.display = '';
  document.getElementById('cartRegisterText').innerHTML = text;
}
// Сколько бонусов реально спишем: не больше остатка клиента и не больше суммы заказа.
function cartBonusToUse(total) {
  const cb = document.getElementById('cartUseBonus');
  const c = window.custState && window.custState.customer;
  if (!cb || !cb.checked || !c) return 0;
  return Math.max(0, Math.min(c.bonusBalance || 0, total));
}
window.refreshCartBonus = function () {
  const row = document.getElementById('cartBonusRow');
  if (!row) return;
  const c = window.custState && window.custState.customer;
  if (c && c.bonusBalance > 0) {
    row.style.display = '';
    document.getElementById('cartBonusAvail').textContent = c.bonusBalance;
    document.getElementById('cartUseBonus').checked = window.getUseBonusPref();
  } else {
    row.style.display = 'none';
  }
};
// "Вы получите N ₸ бонусами с этого заказа" — то же самое, что на /checkout (см.
// updateEarnPreview в checkout.js), процент от суммы к оплате уже с учётом списания.
function refreshCartEarnPreview(payTotal) {
  const box = document.getElementById('cartEarnPreview');
  if (!box) return;
  const c = window.custState && window.custState.customer;
  const b = state.settings && state.settings.bonus;
  const amount = (c && b && b.visible && b.enabled && b.earn_percent && payTotal)
    ? Math.round(payTotal * b.earn_percent / 100) : 0;
  box.style.display = amount > 0 ? '' : 'none';
  if (amount > 0) document.getElementById('cartEarnAmount').textContent = formatPrice(amount);
}
function toggleCart() {
  const p = document.getElementById('cartPanel');
  const o = document.getElementById('cartOverlay');
  const open = !p.classList.contains('open');
  p.classList.toggle('open', open);
  o.classList.toggle('open', open);
}
// ===== ИЗБРАННОЕ =====
function toggleFav(id) {
  const i = favIds.indexOf(id);
  const adding = i === -1;
  adding ? favIds.push(id) : favIds.splice(i, 1);
  lsSet('favorites', favIds);
  renderFavBadge();
  showToast(adding ? '♥ Добавлено в избранное' : 'Убрано из избранного', adding ? 'green' : '');
  // Если клиент вошёл в аккаунт — дублируем на сервер, чтобы избранное было видно
  // с любого устройства (см. личный кабинет /account). Не критично для UX каталога,
  // поэтому без ожидания и без обработки ошибок.
  if (window.custState && window.custState.customer) {
    adding ? apiFetch('/api/me/favorites', 'POST', { productId: id }) : apiFetch('/api/me/favorites/' + id, 'DELETE');
  }
  // обновляем сердечки на месте, без перезагрузки списка
  document.querySelectorAll(`.card-fav`).forEach(btn => {
    const m = (btn.getAttribute('onclick') || '').match(/toggleFav\((\d+)\)/);
    if (m && +m[1] === id) { btn.classList.toggle('on', adding); btn.textContent = adding ? '♥' : '♡'; }
  });
  if (state.view === 'favorites') showFavorites();
}
function renderFavBadge() {
  document.querySelectorAll('.fav-count').forEach(el => {
    el.textContent = favIds.length;
    el.style.display = favIds.length ? '' : 'none';
  });
}

// ===== СРАВНЕНИЕ =====
function toggleCompare(id) {
  const i = compareIds.indexOf(id);
  if (i === -1) {
    if (compareIds.length >= 4) { showToast('Можно сравнить до 4 товаров'); return renderCatalogChecks(); }
    compareIds.push(id);
  } else compareIds.splice(i, 1);
  lsSet('compare', compareIds);
  renderCompareBar();
}
function renderCatalogChecks() {
  document.querySelectorAll('.card-compare input').forEach(cb => {
    const m = (cb.getAttribute('onchange') || '').match(/toggleCompare\((\d+)\)/);
    if (m) cb.checked = compareIds.includes(+m[1]);
  });
}
async function renderCompareBar() {
  const bar = document.getElementById('compareBar');
  document.getElementById('compareCount').textContent = compareIds.length;
  if (compareIds.length < 1) { bar.classList.remove('show'); return; }
  bar.classList.add('show');
  const items = await Promise.all(compareIds.map(id => apiFetch('/api/products/' + id)
    .catch(e => { window.logClientError('Сравнение: не загрузился товар #' + id + ': ' + (e && (e.message || e)), 'compare'); return null; })));
  document.getElementById('compareThumbs').innerHTML = items.filter(Boolean).map(p =>
    `<div class="cmp-thumb">${p.icon ? `<img src="${thumbIconUrl(p.icon)}" onerror="this.onerror=function(){this.replaceWith('📦')};this.src='/icons/${p.icon}'">` : getCatEmoji(p.category_slug)}
      <button onclick="toggleCompare(${p.id})">✕</button></div>`).join('');
}
function clearCompare() { compareIds = []; lsSet('compare', compareIds); renderCompareBar(); renderCatalogChecks(); }
async function openCompare() {
  if (compareIds.length < 2) { showToast('Выберите минимум 2 товара'); return; }
  const items = (await Promise.all(compareIds.map(id => apiFetch('/api/products/' + id)
    .catch(e => { window.logClientError('Сравнение: не загрузился товар #' + id + ': ' + (e && (e.message || e)), 'compare'); return null; })))).filter(Boolean);
  const specKeys = Array.from(new Set(items.reduce((acc, p) => {
    let s = p.specs; if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = {}; } }
    return acc.concat(Object.keys(s || {}));
  }, [])));
  const specOf = (p, k) => { let s = p.specs; if (typeof s === 'string') { try { s = JSON.parse(s); } catch (e) { s = {}; } } return (s || {})[k] || '—'; };
  const row = (label, cells) => `<tr><th>${label}</th>${cells.map(c => `<td>${c}</td>`).join('')}</tr>`;
  document.getElementById('compareTable').innerHTML =
    row('', items.map(p => `<button class="modal-close" style="position:static" onclick="toggleCompare(${p.id});openCompare()">✕</button>`)) +
    row('Название', items.map(p => `<strong>${p.name}</strong>`)) +
    row('Бренд', items.map(p => p.brand || '—')) +
    row('Цена', items.map(p => p.price_on_request ? 'По запросу' : (p.price ? formatPrice(p.price) : '—'))) +
    row('Производительность', items.map(p => p.perf ? p.perf + ' ' + (p.perf_unit || '') : '—')) +
    specKeys.map(k => row(k, items.map(p => specOf(p, k)))).join('') +
    row('', items.map(p => `<button class="btn-buy${state.cart.some(i => i.id === p.id) ? ' in-cart' : ''}" data-id="${p.id}" onclick="catalogToggleCart(${p.id})">${state.cart.some(i => i.id === p.id) ? '✅ В корзине' : 'В корзину'}</button>`));
  document.getElementById('compareModal').classList.add('open');
}
function closeCompare() { document.getElementById('compareModal').classList.remove('open'); }

// ===== НЕДАВНО ПРОСМОТРЕННЫЕ =====
function pushRecent(id) {
  recentIds = [id].concat(recentIds.filter(x => x !== id)).slice(0, 10);
  lsSet('recent', recentIds);
  renderRecent();
}
async function renderRecent() {
  const sec = document.getElementById('recentSection');
  const ids = recentIds.slice(0, 8);
  if (state.settings.blocks.recent === false || ids.length < 2 || state.view === 'favorites') { sec.style.display = 'none'; return; }
  const items = (await Promise.all(ids.map(id => apiFetch('/api/products/' + id)
    .catch(e => { window.logClientError('Недавние: не загрузился товар #' + id + ': ' + (e && (e.message || e)), 'recent'); return null; })))).filter(Boolean);
  if (items.length < 2) { sec.style.display = 'none'; return; }
  document.getElementById('recentStrip').innerHTML = items.map(miniCard).join('');
  sec.style.display = '';
}

// ===== ОПИСАНИЕ РАЗДЕЛА (SEO-текст внизу каталога) =====
// Текст для "всего каталога" (без категории) — своей записи в categories у него нет,
// поэтому текст здесь же, тем же способом, что и ALL_CATALOG_ABOUT в seo.js (держать
// в двух местах — тот же приём, что уже используется для BADGES/featuredBadgesHtml).
const ALL_CATALOG_ABOUT = `
<h2>Профессиональное оборудование для автомоек, СТО и клининга в Казахстане</h2>
<p>SIGMA MARKET — поставщик профессионального оборудования для автомоек, станций технического обслуживания (СТО), автосервисов и клининговых компаний. В нашем каталоге представлены моечные установки, аппараты высокого давления, поломоечные и подметальные машины, промышленные пылесосы, автосервисное оборудование и комплектующие.</p>
<p>Мы предлагаем комплексные решения для бизнеса: подбор оборудования, поставку, проектирование и монтаж автомоечных комплексов, пусконаладочные работы и сервисное обслуживание. Работаем с клиентами по всему Казахстану.</p>
<h3>Оборудование для автомоек</h3>
<p>В каталоге представлено <a href="/catalog/avtomojka">оборудование для автомоек</a> различной производительности и назначения:</p>
<ul>
<li><a href="/catalog/avtomojka/avtomaticheskie-moyki-dlya-gruzovyh-avtomobiley">Моечные комплексы для легковых автомобилей, грузовиков, автобусов и спецтехники.</a></li>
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
function renderCatalogAbout() {
  const sec = document.getElementById('catalogAbout');
  if (state.view === 'catalog' && state.category === 'all' && !state.search) {
    document.getElementById('catalogAboutBody').innerHTML = `<div class="catalog-about-text">${ALL_CATALOG_ABOUT}</div>`;
    sec.style.display = '';
    return;
  }
  const cat = (state.categories || []).find(c => c.slug === state.category);
  // показываем только на странице категории/подкатегории (не поиск, не избранное, не «Все»)
  if (state.view !== 'catalog' || !cat || state.search) { sec.style.display = 'none'; return; }

  const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const nl2p = t => escH(t).trim().split(/\n{2,}/).map(x => `<p>${x.replace(/\n/g, '<br>')}</p>`).join('');

  const allSubs = (state.facets && state.facets.subcategories) || [];
  const bySlug = allSubs.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  const curSub = (state.filters && state.filters.subcat) || [];
  const sel = curSub.length === 1 ? curSub[0] : null;
  const selRow = sel ? bySlug[sel] : null;

  // только поле «Описание» из админки; нет описания → блок не показываем
  const descText = selRow ? (selRow.description || '') : (cat.description || '');

  if (!descText || !String(descText).replace(/<[^>]*>/g, '').trim()) { sec.style.display = 'none'; return; }
  // если в описании есть html-теги (задано редактором в админке) — вставляем как есть,
  // иначе — простой текст разбиваем на абзацы по пустой строке
  const bodyHtml = /<[a-z][\s\S]*>/i.test(descText) ? descText : nl2p(descText);
  document.getElementById('catalogAboutBody').innerHTML =
    `<div class="catalog-about-text">${bodyHtml}</div>`;
  sec.style.display = '';
}

// Ссылка на YouTube в любом виде (watch?v=, youtu.be/, shorts/) → ID ролика для embed;
// null, если ссылка не похожа на YouTube (тогда в галерее просто покажем ссылку).
function youtubeId(url) {
  const m = String(url || '').match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([a-zA-Z0-9_-]{6,})/);
  return m ? m[1] : null;
}
function galleryItemHtml(it) {
  if (it.type === 'photo' && it.file) {
    return `<a class="gallery-item gallery-photo" href="${thumbIconUrl(it.file)}" target="_blank" rel="noopener">
      <img src="${thumbIconUrl(it.file)}" alt="Наш проект" loading="lazy"></a>`;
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
// Галерея проектов — только у подкатегорий (поле «Фото и видео проектов» в админке),
// показывается сразу под «Описание раздела» на той же странице.
function renderCatalogGallery() {
  const sec = document.getElementById('catalogGallery');
  const allSubs = (state.facets && state.facets.subcategories) || [];
  const bySlug = allSubs.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  const curSub = (state.filters && state.filters.subcat) || [];
  const sel = curSub.length === 1 ? curSub[0] : null;
  const selRow = sel ? bySlug[sel] : null;
  let items = [];
  try { items = JSON.parse((selRow && selRow.gallery) || '[]'); } catch (e) {}
  if (state.view !== 'catalog' || state.search || !Array.isArray(items) || !items.length) { sec.style.display = 'none'; return; }
  document.getElementById('catalogGalleryBody').innerHTML = items.map(galleryItemHtml).join('');
  sec.style.display = '';
}

// FAQ раздела — редактируется в админке (поле «FAQ» у категории/подкатегории),
// приходит с сервера как JSON-строка в поле faq. Приоритет как у «Описание»:
// FAQ подкатегории перекрывает FAQ категории, если задан.
function parseFaq(raw) {
  let items;
  try { items = JSON.parse(raw || '[]'); } catch (e) { items = []; }
  return Array.isArray(items) ? items : [];
}

function renderCatalogFaq() {
  const sec = document.getElementById('catalogFaq');
  if (state.view !== 'catalog') { sec.style.display = 'none'; return; }

  const cat = (state.categories || []).find(c => c.slug === state.category);
  if (!cat) { sec.style.display = 'none'; return; }

  const allSubs = (state.facets && state.facets.subcategories) || [];
  const bySlug = allSubs.reduce((o, s) => { o[s.slug] = s; return o; }, {});
  const curSub = (state.filters && state.filters.subcat) || [];
  const sel = curSub.length === 1 ? curSub[0] : null;
  const selRow = sel ? bySlug[sel] : null;

  const faqRaw = (selRow && selRow.faq && selRow.faq !== '[]') ? selRow.faq : cat.faq;
  const items = parseFaq(faqRaw);
  if (!items.length) { sec.style.display = 'none'; return; }

  const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g,
    c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const rows = items.map(([q, a]) => `
    <details class="catalog-faq-item">
      <summary>${escH(q)}</summary>
      <div class="catalog-faq-answer"><p>${escH(a)}</p></div>
    </details>`).join('');
  document.getElementById('catalogFaqBody').innerHTML =
    `<h2 class="catalog-faq-title">Часто задаваемые вопросы</h2>${rows}`;
  sec.style.display = '';
}

// ===== КВИЗ ПОДБОРА =====
let quizAns = {};
function initQuizCta() {
  const q = state.settings.quiz || {};
  const cta = document.getElementById('quizCta');
  if (!cta) return;   // homeView ещё не подгружен (первый заход не на главную)
  if (q.enabled === false || !q.steps || !q.steps.length) { cta.style.display = 'none'; return; }
  document.getElementById('quizCtaTitle').textContent = q.title || 'Подбор оборудования';
  document.getElementById('quizCtaSub').textContent = q.subtitle || '';
  cta.style.display = '';
}
function openQuiz() {
  const q = state.settings.quiz || {};
  if (!q.steps || !q.steps.length) { showToast('Подбор временно недоступен'); return; }
  window.trackClick('quiz');
  quizAns = {};
  renderQuizStep(0);
  document.getElementById('quizModal').classList.add('open');
}
function closeQuiz() { document.getElementById('quizModal').classList.remove('open'); }
// Шаг может ветвиться по ответу на предыдущий (branchBy/optionsByBranch) — свой набор
// вариантов на каждый выбор бизнеса, вместо одного общего списка (step.options).
function quizStepOptions(step) {
  if (step.options) return step.options;
  if (step.optionsByBranch) return step.optionsByBranch[quizAns[step.branchBy]] || [];
  return [];
}
function renderQuizStep(i) {
  const q = state.settings.quiz;
  const step = q.steps[i];
  const total = q.steps.length;
  const options = quizStepOptions(step);
  document.getElementById('quizBody').innerHTML = `
    <div class="quiz-progress">${q.steps.map((s, n) => `<span class="${n <= i ? 'on' : ''}"></span>`).join('')}</div>
    <div class="quiz-step-label">Шаг ${i + 1} из ${total}</div>
    <h3 class="modal-name">${step.label}</h3>
    <div class="quiz-options">
      ${options.map(o => `<button class="quiz-opt" onclick="quizPick('${step.key}','${o.id}',${i})">${o.label}</button>`).join('')}
    </div>
    ${i > 0 ? `<button class="quiz-back" onclick="renderQuizStep(${i - 1})">← Назад</button>` : ''}`;
}
function quizPick(key, id, i) {
  quizAns[key] = id;
  const q = state.settings.quiz;
  // Не у каждого ответа есть следующий шаг (напр. у "Пылеводосос" выбор уже закончен,
  // а у "Аппараты высокого давления" есть ещё уточнение) — ищем ближайший шаг дальше,
  // у которого реально есть варианты для уже выбранного пути, иначе сразу к результатам.
  for (let j = i + 1; j < q.steps.length; j++) {
    if (quizStepOptions(q.steps[j]).length) { renderQuizStep(j); return; }
  }
  quizSubmit();
}
// Результаты квиза — с пагинацией ("Ещё") и возможностью отметить "Сравнить" прямо
// в списке подбора, как на обычных карточках каталога (см. toggleCompare/compareIds).
let quizResults = [];
let quizHasMore = false;
let quizTotal = 0;
function quizResultCardHtml(p, isFirst) {
  const cmpOn = compareIds.includes(p.id);
  return `<div class="quiz-result-card" onclick="closeQuiz()">
    ${miniCard(p, isFirst)}
    <label class="card-compare" onclick="event.stopPropagation()"><input type="checkbox" ${cmpOn?'checked':''} onchange="toggleCompare(${p.id})"> Сравнить</label>
  </div>`;
}
function renderQuizResults() {
  const left = quizTotal - quizResults.length;
  document.getElementById('quizBody').innerHTML = `
    <h3 class="modal-name">${quizResults.length ? 'Рекомендуем для вас' : 'Не нашли точного совпадения'}</h3>
    <p class="quiz-step-label">${quizResults.length ? 'Подобрано по вашим ответам. Уточните детали у менеджера.' : 'Оставьте заявку — подберём вручную.'}</p>
    <div class="mini-row" id="quizResultsGrid">${quizResults.map((p, i) => quizResultCardHtml(p, i === 0)).join('')}</div>
    <div class="quiz-result-actions">
      ${quizHasMore ? `<button class="btn-catalog" id="quizMoreBtn" onclick="quizLoadMore()">Показать ещё${left > 0 ? ' (' + Math.min(left, 8) + ')' : ''}</button>` : ''}
      <button class="quiz-back" onclick="quizAns={};renderQuizStep(0)">Пройти заново</button>
    </div>`;
}
async function quizSubmit() {
  document.getElementById('quizBody').innerHTML = '<div class="spinner"><div class="spin"></div>&nbsp; Подбираем…</div>';
  try {
    const res = await apiFetch('/api/products/quiz', 'POST', Object.assign({}, quizAns, { offset: 0 }));
    quizResults = res.products || [];
    quizHasMore = !!res.hasMore;
    quizTotal = res.total || quizResults.length;
    renderQuizResults();
  } catch (e) {
    // Без этого при сбое сети человек видел бы вечную надпись "Подбираем…" без
    // объяснений и без кнопки что-то сделать дальше.
    window.logClientError(e && (e.message || e), 'quizSubmit');
    document.getElementById('quizBody').innerHTML = `<div class="spinner">Не удалось подобрать оборудование — проверьте интернет.
      <button type="button" class="btn-catalog" onclick="quizAns={};renderQuizStep(0)" style="margin-top:12px">Начать заново</button></div>`;
  }
}
async function quizLoadMore() {
  const btn = document.getElementById('quizMoreBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Загрузка…'; }
  try {
    const res = await apiFetch('/api/products/quiz', 'POST', Object.assign({}, quizAns, { offset: quizResults.length }));
    quizResults = quizResults.concat(res.products || []);
    quizHasMore = !!res.hasMore;
    quizTotal = res.total || quizTotal;
    renderQuizResults();
  } catch (e) {
    window.logClientError(e && (e.message || e), 'quizLoadMore');
    if (btn) { btn.disabled = false; btn.textContent = 'Повторить'; }
    showToast('❌ Не удалось загрузить ещё. Попробуйте ещё раз.');
  }
}

// ===== UTILS =====
// toggleDrawer/closeDrawer, toggleSearch,
// showToast, apiFetch, formatPrice — в /js/site.js (общие для всех страниц)
function getCatEmoji(slug) {
  return {avtomoyki:'🚗',sto:'🔧',klining:'🧹',voda:'💧',aksessuary:'⚙️',promyshlennoe:'🏭'}[slug]||'📦';
}
function catIconUrl(icon) {
  if (!icon) return '/assets/icons/cat-wash.png';
  return /^https?:|^\//.test(icon) ? icon : '/icons/' + icon;
}
// Миниатюра фото категории (до 500px) — на главной оно показывается шириной 200–350px
function catThumbUrl(icon) {
  return !icon || /^https?:|^\//.test(icon) ? catIconUrl(icon) : thumbIconUrl(icon);
}

document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeModal(); closeCompare(); closeQuiz(); }
});

init();
