/* ============================================================
   SIGMA MARKET — общий скрипт (header, footer, drawer, формы)
   Подключается на всех страницах. На index.html поверх него
   работает основной SPA-скрипт каталога/корзины.
   ============================================================ */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };

  // Доступ к localStorage безопасно оборачиваем: в некоторых мобильных браузерах
  // (приватный режим, отключённое хранилище политиками и т.п.) window.localStorage
  // сам оказывается null — обращение .getItem() тогда роняет весь скрипт целиком.
  // "Запомнить меня" (чекбокс в форме входа, по умолчанию включён) — токен в
  // localStorage (переживает закрытие браузера) или в sessionStorage (только эта
  // вкладка/сессия), если человек явно снял галочку.
  function tokenGet() {
    try { return localStorage.getItem('customerToken') || sessionStorage.getItem('customerToken'); } catch (e) { return null; }
  }
  function tokenSet(v, remember) {
    try {
      if (remember === false) { sessionStorage.setItem('customerToken', v); localStorage.removeItem('customerToken'); }
      else { localStorage.setItem('customerToken', v); sessionStorage.removeItem('customerToken'); }
    } catch (e) {}
  }
  function tokenRemove() {
    try { localStorage.removeItem('customerToken'); sessionStorage.removeItem('customerToken'); } catch (e) {}
  }

  // Миниатюра (до 500px) рядом с полноразмерным фото — см. makeThumb() в server.js.
  // Живёт здесь (а не в index.html), потому что это самый первый подключаемый скрипт —
  // product.js вызывает её из miniCard()/showProduct() при рендере карточек, а он
  // загружается и выполняется раньше index.html. Если бы функция была объявлена только
  // в index.html, иногда (в т.ч. при нестандартном кешировании у части посетителей)
  // к моменту вызова она ещё не успевала определиться — "thumbIconUrl is not defined".
  window.thumbIconUrl = function (icon) {
    var dot = icon.lastIndexOf('.');
    return dot === -1 ? '/icons/' + icon : '/icons/' + icon.slice(0, dot) + '-thumb' + icon.slice(dot);
  };

  /* ---------- ТЁМНАЯ ТЕМА (переключатель в шапке) ---------- */
  // Саму тему (атрибут data-theme на <html>) уже выставил инлайн-скрипт в <head>
  // каждой страницы — до того, как браузер успел что-то нарисовать, иначе при
  // открытии страницы с тёмной темой было бы видно вспышку светлого фона. Здесь —
  // только переключение по клику.
  window.toggleTheme = function () {
    var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
    var next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('theme', next); } catch (e) {}
  };

  /* ---------- ЛОГ ОШИБОК (видно в админке, раздел «Ошибки») ---------- */
  // Не должен сам ничего ломать: fetch фоном, ошибки отправки просто игнорируем.
  window.logClientError = function (message, context) {
    try {
      fetch('/api/log-error', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: String(message || '').slice(0, 2000), context: context || '', url: location.href })
      }).catch(function () {});
    } catch (e) {}
  };
  // По просьбе Миры — ничего не скрываем, даже ошибки от чужих скриптов (расширения,
  // встроенные браузеры и т.п.): пусть всё пишется в журнал, лучше больше видно.
  window.addEventListener('error', function (e) {
    window.logClientError(e.message + ' (' + (e.filename || '') + ':' + (e.lineno || '') + ')', 'window.onerror');
  });
  window.addEventListener('unhandledrejection', function (e) {
    var r = e.reason;
    window.logClientError((r && (r.message || r.toString())) || 'unhandled promise rejection', 'unhandledrejection');
  });

  /* ---------- СТАТИСТИКА ПРОСМОТРОВ (видно в админке, раздел «Статистика») ---------- */
  // Считаем именно на клиенте: после первой загрузки переходы внутри SPA идут через
  // JS без обращения к серверу, поэтому серверный лог их бы не увидел.
  // Источник (откуда пришли — реклама/поиск/напрямую) у САМОЙ ПЕРВОЙ страницы визита —
  // настоящий document.referrer/location.search. А у всех следующих переходов внутри
  // того же визита (SPA, без перезагрузки) источником ставим текущую страницу сайта —
  // trafficSource() на сервере увидит в ней b2btech.kz и покажет "Другая страница
  // сайта", а не повторно "Google Ads": по рекламе кликнули один раз, дальше это уже
  // просто навигация по сайту, а не новый переход с объявления.
  var _entryRef = document.referrer || '';
  var _entryQuery = location.search || '';
  var _firstView = true;
  window.trackView = function (path, refId) {
    try {
      var isFirst = _firstView;
      _firstView = false;
      fetch('/api/track-view', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          type: refId ? 'product_view' : 'pageview', path: path || location.pathname, refId: refId || null,
          ref: isFirst ? _entryRef : location.href, entryQuery: isFirst ? _entryQuery : ''
        })
      }).catch(function () {});
    } catch (e) {}
  };

  // Клики по ключевым кнопкам ("Подобрать оборудование", "Запросить КП", "Позвонить",
  // "Написать в WhatsApp") — видно в админке, раздел «Статистика». productId — если клик
  // с карточки/страницы конкретного товара, чтобы знать, по какому товару чаще звонят/пишут.
  window.trackClick = function (kind, productId, phone) {
    try {
      fetch('/api/track-click', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: kind, path: location.pathname, productId: productId || null, phone: phone || null })
      }).catch(function () {});
    } catch (e) {}
  };

  /* ---------- РАБОЧЕЕ ВРЕМЯ ---------- */
  // Пн–Пт 09:00–18:00 по Алматы (см. /contacts.html «График работы») — время берём
  // именно по таймзоне Алматы, а не по часам устройства посетителя (он может быть
  // в другом часовом поясе или с неверно настроенными часами).
  window.isWorkingHours = function () {
    try {
      var parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Almaty', weekday: 'short', hour: 'numeric', hourCycle: 'h23'
      }).formatToParts(new Date());
      var get = function (t) { var p = parts.find(function (x) { return x.type === t; }); return p && p.value; };
      var weekday = get('weekday');
      var hour = parseInt(get('hour'), 10);
      var isWeekday = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].indexOf(weekday) !== -1;
      return isWeekday && hour >= 9 && hour < 18;
    } catch (e) { return true; }   // не смогли определить — лучше не пугать лишним текстом
  };
  // Текст для тоста после отправки заявки — с учётом графика работы.
  window.contactSoonText = function () {
    return window.isWorkingHours()
      ? 'Мы свяжемся с вами.'
      : 'Мы свяжемся с вами в ближайший рабочий день.';
  };

  /* ---------- ПРОВЕРКА ТЕЛЕФОНА ---------- */
  // Казахстанский номер: 11 цифр, начинается с 7 или 8 (+7 700 123 45 67, 8 700 123 45 67 …).
  window.isValidPhone = function (phone) {
    var digits = String(phone || '').replace(/\D/g, '');
    return /^[78]\d{10}$/.test(digits);
  };
  // Маска +7 (xxx) xxx-xx-xx во всех полях type="tel" (cPhone, oPhone, rvPhone).
  // Буквы и прочие символы не печатаются, номер собирается заново из введённых цифр.
  function formatKzPhone(digits) {
    if (!digits) return '';
    var out = '+7 (' + digits.slice(0, 3);
    if (digits.length >= 3) out += ')';
    if (digits.length > 3) out += ' ' + digits.slice(3, 6);
    if (digits.length > 6) out += '-' + digits.slice(6, 8);
    if (digits.length > 8) out += '-' + digits.slice(8, 10);
    return out;
  }
  // Настоящие цифры номера храним отдельно (el.dataset.phoneDigits) — не пытаемся
  // каждый раз заново вычислять их из уже отформатированного текста, иначе backspace
  // над скобкой/дефисом (символом маски, а не цифрой) визуально ничего не удаляет.
  function renderPhone(el) {
    el.value = formatKzPhone(el.dataset.phoneDigits || '');
    var pos = el.value.length;
    el.setSelectionRange(pos, pos);
  }
  // Предзаполнить tel-поле уже известным номером (напр. при редактировании в /account) —
  // нужно и значение, и dataset.phoneDigits, иначе маска при следующем вводе собьётся.
  window.fillPhoneField = function (el, phone) {
    if (!el) return;
    el.dataset.phoneDigits = String(phone || '').replace(/\D/g, '').slice(-10);
    el.value = formatKzPhone(el.dataset.phoneDigits);
  };
  // Галочка "Списать бонусы" — общая между попапом корзины (index.html) и /checkout
  // (отдельная страница, отдельная загрузка). localStorage — чтобы выбор, сделанный в
  // одном месте, не терялся при переходе в другое (раньше на /checkout приходилось
  // отмечать её заново).
  window.getUseBonusPref = function () {
    try { return localStorage.getItem('useBonus') === '1'; } catch (e) { return false; }
  };
  window.setUseBonusPref = function (v) {
    try { localStorage.setItem('useBonus', v ? '1' : '0'); } catch (e) {}
  };
  document.addEventListener('keydown', function (e) {
    var el = e.target;
    if (!el || el.tagName !== 'INPUT' || el.type !== 'tel') return;
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    e.preventDefault();
    var hasSelection = el.selectionStart !== el.selectionEnd;
    var digits = hasSelection ? '' : (el.dataset.phoneDigits || '').slice(0, -1);
    el.dataset.phoneDigits = digits;
    renderPhone(el);
  });
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || el.tagName !== 'INPUT' || el.type !== 'tel') return;
    // Backspace/Delete перехвачены выше на keydown — сюда доходит только то, что
    // реально напечатали/вставили (всегда добавляется в конец, курсор мы держим там же).
    var prevDigits = el.dataset.phoneDigits || '';
    var allDigits = el.value.replace(/\D/g, '');
    var added;
    if (prevDigits) {
      // уже показан наш "+7 (" — это ровно одна лишняя цифра '7' перед prevDigits.
      added = allDigits.slice(1 + prevDigits.length);
    } else {
      added = allDigits;
      // Каждая набранная цифра сразу появляется в поле — никакой скрытой логики при
      // обычном наборе с клавиатуры (раньше первая "8" молча "проглатывалась" как замена
      // +7, и это выглядело как будто цифра не печатается). Срезаем код страны только
      // когда это однозначно вставка/автозаполнение готового номера — сразу 11+ цифр.
      if (added.length > 10) added = added.slice(added.length - 10);
    }
    el.dataset.phoneDigits = (prevDigits + added).slice(0, 10);
    renderPhone(el);
  });

  // Маска кода входа: только цифры, не больше 4.
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (!el || el.id !== 'accCode') return;
    el.value = el.value.replace(/\D/g, '').slice(0, 4);
  });

  /* ---------- МОБИЛЬНОЕ МЕНЮ ---------- */
  window.openDrawer = function () {
    if ($('drawer')) $('drawer').classList.add('open');
    if ($('drawerOverlay')) $('drawerOverlay').classList.add('open');
    if ($('hdrBurger')) $('hdrBurger').classList.add('active');
    document.body.style.overflow = 'hidden';
  };
  window.closeDrawer = function () {
    if ($('drawer')) $('drawer').classList.remove('open');
    if ($('drawerOverlay')) $('drawerOverlay').classList.remove('open');
    if ($('hdrBurger')) $('hdrBurger').classList.remove('active');
    document.body.style.overflow = '';
  };
  window.toggleDrawer = function () {
    if ($('drawer') && $('drawer').classList.contains('open')) window.closeDrawer();
    else window.openDrawer();
  };

  /* ---------- ПОИСК ---------- */
  window.toggleSearch = function () {
    var d = $('searchDropdown');
    if (!d) return;
    var show = !d.style.display || d.style.display === 'none';
    d.style.display = show ? 'block' : 'none';
    if (show && $('searchInput')) $('searchInput').focus();
    else hideSuggest();
  };

  // Живые подсказки при наборе — чтобы не нужно было дожидаться "Найти" и попадать в
  // точное написание: сервер (/api/products/suggest) уже сам матчит по названию, артикулу,
  // бренду и характеристикам без учёта пробелов/дефисов и регистра (см. queries.js).
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }
  function fmtPrice(p) {
    if (p.price_on_request || !p.price) return 'По запросу';
    return Math.round(p.price).toLocaleString('ru-RU') + ' ₸';
  }
  var _suggestTimer = null;
  var _suggestReqId = 0;
  function hideSuggest() {
    var box = $('searchSuggest');
    if (box) { box.style.display = 'none'; box.innerHTML = ''; }
  }
  function renderSuggest(items, q) {
    var box = $('searchSuggest');
    if (!box) return;
    if (!items.length) {
      box.innerHTML = '<div class="search-suggest-empty">Ничего не найдено по запросу «' + escHtml(q) + '»</div>';
      box.style.display = 'block';
      return;
    }
    var html = items.map(function (p) {
      var img = p.icon ? window.thumbIconUrl(p.icon) : '/assets/icons/logo-176.webp';
      return '<a class="search-suggest-item" href="/product/' + p.id + '">' +
        '<img src="' + img + '" alt="" loading="lazy" onerror="this.style.display=\'none\'">' +
        '<span class="ssi-name">' + escHtml(p.name) + '</span>' +
        '<span class="ssi-price">' + fmtPrice(p) + '</span></a>';
    }).join('');
    html += '<a class="search-suggest-more" href="/?q=' + encodeURIComponent(q) + '">Показать все результаты →</a>';
    box.innerHTML = html;
    box.style.display = 'block';
  }
  function onSearchInput(e) {
    var q = e.target.value.trim();
    clearTimeout(_suggestTimer);
    if (q.length < 2) { hideSuggest(); return; }
    _suggestTimer = setTimeout(function () {
      var myReqId = ++_suggestReqId;
      fetch('/api/products/suggest?q=' + encodeURIComponent(q))
        .then(function (r) { return r.json(); })
        .then(function (items) {
          if (myReqId !== _suggestReqId) return; // пришёл ответ на уже не актуальный запрос
          renderSuggest(items || [], q);
        })
        .catch(function () {});
    }, 250);
  }
  document.addEventListener('DOMContentLoaded', function () {
    var inp = $('searchInput');
    if (inp) inp.addEventListener('input', onSearchInput);
    document.addEventListener('click', function (e) {
      var dd = $('searchDropdown');
      if (dd && dd.style.display === 'block' && !dd.contains(e.target) && e.target.id !== 'searchInput') hideSuggest();
    });
  });

  /* ---------- КОРЗИНА (счётчик на всех страницах) ---------- */
  function cartCount() {
    try {
      return JSON.parse(localStorage.getItem('cart') || '[]')
        .reduce(function (s, i) { return s + (i.qty || 1); }, 0);
    } catch (e) { return 0; }
  }
  window.updateCartBadge = function () {
    var el = $('cartCount');
    if (el) el.textContent = cartCount();
  };
  window.handleCart = function () {
    if (typeof window.toggleCart === 'function' && $('cartPanel')) window.toggleCart();
    else window.location.href = '/#cart';
  };

  /* ---------- АКТИВНЫЙ ПУНКТ МЕНЮ ---------- */
  function markActiveNav() {
    var path = window.location.pathname.replace(/index\.html$/, '') || '/';
    document.querySelectorAll('[data-nav]').forEach(function (a) {
      var t = a.getAttribute('data-nav');
      var on = (t === 'home' && path === '/') ||
               (t !== 'home' && (path === '/' + t || path.indexOf('/' + t) === 0));
      a.classList.toggle('active', on);
    });
  }

  /* ---------- ТОСТ ---------- */
  window.showToast = function (msg, type) {
    var t = $('toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'toast';
      t.className = 'toast';
      document.body.appendChild(t);
    }
    t.textContent = msg;
    t.className = 'toast show' + (type ? ' ' + type : '');
    // подтверждения вроде "заявка принята" стали длиннее одной строки — 3с мало, чтобы
    // прочитать и понять, что заявка ушла (иначе люди отправляют её повторно)
    clearTimeout(t._hideTimer);
    t._hideTimer = setTimeout(function () { t.className = 'toast'; }, 5000);
  };

  /* ---------- API ---------- */
  window.apiFetch = async function (url, method, body) {
    var opts = { method: method || 'GET', headers: { 'Content-Type': 'application/json' } };
    var custToken = tokenGet();
    if (custToken) opts.headers['x-customer-token'] = custToken;
    if (body) opts.body = JSON.stringify(body);
    // Пока сервер перезапускается (деплой, pm2 restart), nginx отдаёт свою HTML-страницу
    // 502/504 вместо JSON — r.json() тогда падает с "Unexpected token '<'". Для GET это
    // такой же временный сбой, как обрыв сети: ниже повторяем запрос.
    try {
      var r = await fetch(url, opts);
      return await r.json();
    } catch (e) {
      // "Failed to fetch" — обрыв сети (слабый мобильный интернет и т.п.), не ошибка
      // сервера. Для чтения данных (GET) одна быстрая повторная попытка решает
      // большинство таких случаев, вместо пустого блока на странице у посетителя.
      // POST (заявки, отзывы и т.п.) не повторяем — нельзя случайно продублировать.
      if (opts.method !== 'GET') throw e;
      // Перезапуск Node занимает пару секунд — одной попытки через 0.6с не хватало
      // (так и появилась ошибка «Unexpected token '<'» в отзывах товара #153).
      // Пробуем ещё дважды: через ~0.8с и через ~2.5с.
      var delays = [800, 2500], lastErr = e;
      for (var i = 0; i < delays.length; i++) {
        await new Promise(function (res) { setTimeout(res, delays[i]); });
        try {
          var r2 = await fetch(url, opts);
          return await r2.json();
        } catch (e2) { lastErr = e2; }
      }
      throw lastErr;
    }
  };

  // /api/settings нужен и здесь (initAccount — кнопка «Войти»), и основному скрипту
  // страницы (state.settings) — оба зовутся почти одновременно при загрузке страницы.
  // Кэшируем один и тот же промис, чтобы запрос уходил на сервер только один раз.
  // Если запрос не удался (сбой сети на мобильном) — не запоминаем провал навсегда:
  // иначе телефон/WhatsApp/квиз и т.п. остаются пустыми до перезагрузки страницы,
  // хотя следующая попытка вполне может пройти успешно.
  var _settingsPromise = null;
  window.getSettings = function () {
    if (!_settingsPromise) {
      // Сервер уже прислал настройки с первым HTML-ответом (см. buildHydrate() в
      // server.js) — без этого блок квиза на главной появлялся только после отдельного
      // похода на /api/settings и «прыгал» вниз всё, что ниже него (CLS).
      if (window.__HYDRATE__ && window.__HYDRATE__.settings) {
        _settingsPromise = Promise.resolve(window.__HYDRATE__.settings);
        window.__HYDRATE__.settings = null;
      } else {
        _settingsPromise = window.apiFetch('/api/settings').catch(function (e) {
          _settingsPromise = null;
          throw e;
        });
      }
    }
    return _settingsPromise;
  };

  /* ---------- ЛИЧНЫЙ КАБИНЕТ: регистрация, вход, бонусы ---------- */
  // customer = {id,name,phone,email,bonusBalance} | null. Токен — в localStorage,
  // не привязан к устройству/сессии (простая долгоживущая «корзина»-подобная модель).
  window.custState = { token: tokenGet() || '', customer: null };

  var HDR_ACCOUNT_ICON = '<svg class="hdr-account-icon" width="21" height="21" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="8" r="4"/><path d="M4 20c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>';
  window.refreshAccountUI = function () {
    var btn = $('hdrAccount');
    if (!btn) return;
    var c = window.custState.customer;
    // ID клиента (client_no) — тот же номер, что в личном кабинете и в админке,
    // с ведущими нулями до 6 знаков: "ID:002262".
    var idStr = c && c.clientNo ? ' ID:' + String(c.clientNo).padStart(6, '0') : '';
    btn.innerHTML = HDR_ACCOUNT_ICON + (c
      ? '<span class="acc-name">' + c.name.split(' ')[0] + idStr + '</span>'
      : '<span class="acc-name">Войти</span>');
  };

  function showAccStep(step) {
    ['email', 'code', 'password', 'complete', 'tgphone', 'reset-code', 'reset-newpass'].forEach(function (s) {
      var el = $('acc-step-' + s);
      if (el) el.style.display = (s === step) ? '' : 'none';
    });
  }
  window.openAccountModal = function () {
    if (window.custState.customer) { location.href = '/account'; return; }
    var ov = $('accountOverlay');
    if (!ov) return;
    showAccStep('email');
    $('accEmail').value = ''; $('accCode').value = ''; $('accPassword').value = '';
    $('accPhone2').value = ''; $('accNewPassword').value = '';
    $('accResetCode').value = ''; $('accResetNewPassword').value = '';
    $('accWebsite').value = '';
    // Логотипы окна лежат в data-src — окно есть на каждой странице, но открывают его редко
    [].forEach.call(ov.querySelectorAll('img[data-src]'), function (im) {
      im.src = im.getAttribute('data-src'); im.removeAttribute('data-src');
    });
    ov.classList.add('open');
  };
  window.closeAccountModal = function () { var ov = $('accountOverlay'); if (ov) ov.classList.remove('open'); };

  window.togglePwd = function (id, btn) {
    var el = $(id); if (!el) return;
    var show = el.type === 'password';
    el.type = show ? 'text' : 'password';
    btn.textContent = show ? '🙈' : '👁';
  };
  window.isValidEmail = function (email) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || '').trim()); };

  var accResendTimer = null;
  var accPendingEmail = '';
  var accPendingRegToken = '';
  // Шаг 1: email → уже зарегистрирован (есть пароль) — сразу просим пароль; иначе
  // шлём код на почту (аналог старого шага "код на телефон", см. acc-step-code).
  window.custRequestCode = async function (isResend) {
    var email = $('accEmail').value.trim();
    if (!window.isValidEmail(email)) { window.showToast('⚠️ Введите корректный email'); return; }
    var res = await window.apiFetch('/api/auth/email/request-code', 'POST', { email: email, website: $('accWebsite').value });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    accPendingEmail = email;
    if (res.needPassword) { showAccStep('password'); return; }
    showAccStep('code');
    $('accCodeSentTo').textContent = 'Код отправлен на ' + email;
    if (!isResend) $('accCode').value = '';
    var btn = $('accResendBtn');
    btn.disabled = true; var left = 60;
    clearInterval(accResendTimer);
    var tick = function () { btn.textContent = left > 0 ? 'Отправить ещё раз (' + left + ')' : 'Отправить код ещё раз'; if (left <= 0) { btn.disabled = false; clearInterval(accResendTimer); } left--; };
    tick(); accResendTimer = setInterval(tick, 1000);
  };
  // Шаг 2: код подтверждён → regToken разрешает следующий шаг (телефон + пароль)
  // без повторной отправки кода.
  window.custVerifyCode = async function () {
    var code = $('accCode').value.trim();
    if (!code) { window.showToast('⚠️ Введите код из письма'); return; }
    var res = await window.apiFetch('/api/auth/email/verify-code', 'POST', { email: accPendingEmail, code: code });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    accPendingRegToken = res.regToken;
    showAccStep('complete');
  };
  // Шаг 3 (новый клиент): телефон (для бонусов) + пароль → аккаунт создан.
  window.custCompleteRegistration = async function () {
    var phone = $('accPhone2').value.trim();
    var password = $('accNewPassword').value;
    if (!window.isValidPhone(phone)) { window.showToast('⚠️ Введите корректный номер телефона'); return; }
    if (password.length < 6) { window.showToast('⚠️ Пароль должен быть не короче 6 символов'); return; }
    var remember = $('accRemember2').checked;
    var res = await window.apiFetch('/api/auth/email/complete-registration', 'POST',
      { email: accPendingEmail, regToken: accPendingRegToken, phone: phone, password: password, website: $('accWebsite').value });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    custAuthed(res, remember);
  };
  // Уже зарегистрирован — вход паролем, без кода.
  window.custLogin = async function () {
    var password = $('accPassword').value;
    if (!password) { window.showToast('⚠️ Введите пароль'); return; }
    var remember = $('accRemember').checked;
    var res = await window.apiFetch('/api/auth/email/login', 'POST', { email: accPendingEmail, password: password });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    custAuthed(res, remember);
  };
  // "Забыли пароль?" с шага входа паролем — код на тот же email (уже известен из
  // accPendingEmail), затем новый пароль (см. acc-step-reset-code/reset-newpass).
  var accResetResendTimer = null;
  window.custForgotPassword = async function (isResend) {
    var res = await window.apiFetch('/api/auth/email/request-reset-code', 'POST', { email: accPendingEmail });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    showAccStep('reset-code');
    $('accResetCodeSentTo').textContent = 'Код отправлен на ' + accPendingEmail;
    if (!isResend) $('accResetCode').value = '';
    var btn = $('accResetResendBtn');
    btn.disabled = true; var left = 60;
    clearInterval(accResetResendTimer);
    var tick = function () { btn.textContent = left > 0 ? 'Отправить ещё раз (' + left + ')' : 'Отправить код ещё раз'; if (left <= 0) { btn.disabled = false; clearInterval(accResetResendTimer); } left--; };
    tick(); accResetResendTimer = setInterval(tick, 1000);
  };
  window.custVerifyResetCode = async function () {
    var code = $('accResetCode').value.trim();
    if (!code) { window.showToast('⚠️ Введите код из письма'); return; }
    var res = await window.apiFetch('/api/auth/email/verify-code', 'POST', { email: accPendingEmail, code: code });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    accPendingRegToken = res.regToken;
    showAccStep('reset-newpass');
    $('accResetNewPassword').value = '';
  };
  window.custResetPassword = async function () {
    var password = $('accResetNewPassword').value;
    if (password.length < 6) { window.showToast('⚠️ Пароль должен быть не короче 6 символов'); return; }
    var res = await window.apiFetch('/api/auth/email/reset-password', 'POST',
      { email: accPendingEmail, regToken: accPendingRegToken, password: password });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    custAuthed(res, true);
  };
  // После входа через Telegram без телефона — донести его отдельным шагом (бонусы
  // начисляются по номеру телефона).
  window.custSetTelegramPhone = async function () {
    var phone = $('accTgPhone').value.trim();
    if (!window.isValidPhone(phone)) { window.showToast('⚠️ Введите корректный номер телефона'); return; }
    var res = await window.apiFetch('/api/me/phone', 'POST', { phone: phone });
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    if (window.custState.customer) window.custState.customer.phone = phone;
    window.showToast('✅ Телефон сохранён', 'green');
    window.closeAccountModal();
    finishLoginRedirect();
  };

  function applyAuthResult(res, remember) {
    tokenSet(res.token, remember !== false);
    window.custState.token = res.token;
    window.custState.customer = res.customer;
    window.refreshAccountUI();
    if (typeof window.refreshCartBonus === 'function') window.refreshCartBonus();
    if (typeof window.renderCart === 'function') window.renderCart();
    // Избранное, накопленное в этом браузере до входа, переносим на аккаунт —
    // дальше оно доступно из /account с любого устройства.
    try {
      var localFavs = JSON.parse(localStorage.getItem('favorites') || '[]');
      if (localFavs.length) window.apiFetch('/api/me/favorites', 'POST', { ids: localFavs });
    } catch (e) {}
  }
  function finishLoginRedirect() {
    // Вошли прямо из корзины (кнопка "Войти" в подсказке про бонусы) — остаёмся
    // на месте, чтобы не потерять оформление заказа; иначе ведём в личный кабинет.
    var cartPanel = document.getElementById('cartPanel');
    var midCartFlow = cartPanel && cartPanel.classList.contains('open');
    if (location.pathname !== '/account' && !midCartFlow) location.href = '/account';
  }
  function custAuthed(res, remember) {
    applyAuthResult(res, remember);
    window.closeAccountModal();
    window.showToast(res.isNew ? '✅ Добро пожаловать! Начислен бонус за регистрацию' : '✅ Вы вошли в аккаунт', 'green');
    finishLoginRedirect();
  }

  // Колбэк виджета "Войти через Telegram" (data-onauth, см. renderTelegramWidget) —
  // Telegram сам вызывает эту глобальную функцию с данными пользователя, подписанными
  // токеном бота; подпись проверяется на сервере (см. auth.verifyTelegramAuth).
  window.onTelegramAuth = async function (user) {
    var res = await window.apiFetch('/api/auth/telegram/callback', 'POST', user);
    if (res.error) { window.showToast('❌ ' + res.error); return; }
    applyAuthResult(res, true);
    if (res.needPhone) { showAccStep('tgphone'); return; }
    window.closeAccountModal();
    window.showToast(res.isNew ? '✅ Добро пожаловать! Начислен бонус за регистрацию' : '✅ Вы вошли через Telegram', 'green');
    finishLoginRedirect();
  };
  // Кнопку виджета рисует сам Telegram через свой <script> — вставляем его динамически,
  // т.к. username бота известен только из настроек (см. settings.telegram в /api/settings),
  // не зашит заранее в HTML. Ничего не рисуем, пока бот не настроен в админке.
  function renderTelegramWidget(tg) {
    var wrap = $('accTelegramWrap'), divider = $('accTgDivider');
    if (!wrap) return;
    if (!tg || !tg.enabled || !tg.bot_username) { wrap.innerHTML = ''; if (divider) divider.style.display = 'none'; return; }
    if (divider) divider.style.display = '';
    wrap.innerHTML = '';
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://telegram.org/js/telegram-widget.js?22';
    s.setAttribute('data-telegram-login', tg.bot_username);
    s.setAttribute('data-size', 'large');
    s.setAttribute('data-radius', '8');
    s.setAttribute('data-onauth', 'onTelegramAuth(user)');
    s.setAttribute('data-request-access', 'write');
    wrap.appendChild(s);
  }

  window.custLogout = async function () {
    try { await window.apiFetch('/api/logout', 'POST'); } catch (e) {}
    tokenRemove();
    window.custState = { token: '', customer: null };
    window.refreshAccountUI();
    window.showToast('Вы вышли из аккаунта');
    if (location.pathname === '/account') location.href = '/';
  };

  async function initAccount() {
    var btn = $('hdrAccount');
    try {
      var s = await window.getSettings();
      if (btn) btn.style.display = (s.bonus && s.bonus.visible) ? '' : 'none';
      renderTelegramWidget(s.telegram);
    } catch (e) {}
    if (!window.custState.token) { window.refreshAccountUI(); return; }
    try {
      var res = await window.apiFetch('/api/me');
      if (res.customer) {
        window.custState.customer = res.customer;
        // Всё, что зависит от "вошёл ли клиент", успевает отрисоваться ДО того, как
        // придёт этот ответ (корзина — сразу при загрузке страницы, отзывы — сразу при
        // открытии вкладки «Отзывы»): без пересчёта тут гость-стимул "Зарегистрируйтесь"
        // в корзине и "войдите, чтобы оставить отзыв" висели бы даже у уже вошедшего
        // клиента. Те же вызовы, что и после интерактивного входа — см. applyAuthResult.
        if (typeof window.refreshCartBonus === 'function') window.refreshCartBonus();
        if (typeof window.renderCart === 'function') window.renderCart();
        if (typeof window.loadProductReviews === 'function' && typeof state !== 'undefined' && state.view === 'product' && state.productId) {
          window.loadProductReviews(state.productId);
        }
        // Имя/телефон/email на /checkout — та же гонка: страница уже отрисовала пустые
        // поля до того, как стало известно, что клиент вошёл.
        if (typeof window.prefillCheckoutContact === 'function') window.prefillCheckoutContact();
        // То же самое для бонусов в карточках каталога/избранного (cardHtml в index.html,
        // "+N ₸ бонусов" над ценой) — без этого они пропадали именно после обновления
        // страницы (F5): к первой отрисовке сетки клиент ещё не был известен.
        if (typeof state !== 'undefined') {
          if (state.view === 'catalog' && typeof window.loadProducts === 'function') window.loadProducts();
          else if (state.view === 'favorites' && typeof window.loadFavorites === 'function') window.loadFavorites();
        }
      }
      else { tokenRemove(); window.custState.token = ''; }
    } catch (e) {}
    window.refreshAccountUI();
  }
  window.formatPrice = function (n) {
    if (!n) return '0 ₸';
    return Number(n).toLocaleString('ru-KZ', { maximumFractionDigits: 0 }) + ' ₸';
  };
  // Сокращённая запись для мест, где мало места (например placeholder узкого поля
  // "до N ₸" в фильтре цены) — иначе "41 000 000 ₸" физически не влезает в поле и
  // обрезается браузером, визуально выглядя как "41 000" (без лишних нулей).
  window.formatPriceCompact = function (n) {
    n = Number(n) || 0;
    // Без "₸" на конце — рядом с полем и так есть заголовок группы "Цена, ₸",
    // а тут каждый символ на счету (поле физически узкое).
    if (n >= 1000000) {
      const m = Math.round(n / 100000) / 10;
      return (Number.isInteger(m) ? m.toFixed(0) : m.toFixed(1).replace('.', ',')) + ' млн';
    }
    return Number(n).toLocaleString('ru-KZ', { maximumFractionDigits: 0 });
  };
  // Сколько бонусов получит вошедший клиент при покупке товара по этой цене —
  // 0, если клиент не вошёл, бонусы выключены/скрыты в админке, или у товара нет цены.
  window.bonusForPrice = function (price) {
    var s = (typeof state !== 'undefined') ? state.settings : null;
    var b = s && s.bonus;
    if (!window.custState || !window.custState.customer) return 0;
    if (!b || !b.visible || !b.enabled || !b.earn_percent || !price) return 0;
    return Math.round(price * b.earn_percent / 100);
  };

  /* ---------- КОНТАКТЫ: WhatsApp + звонок ---------- */
  // Цифры номера в международном формате для wa.me / tel: ("8 (707)…" -> "7707…")
  window.waDigits = function (raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length === 11 && d.charAt(0) === '8') d = '7' + d.slice(1);
    return d;
  };
  var WA_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' +
    '<path d="M17.5 14.4c-.3-.2-1.7-.9-2-1-.3-.1-.5-.1-.7.1-.2.3-.7 1-.9 1.2-.2.2-.3.2-.6.1-1.7-.9-2.9-1.6-4-3.6-.3-.5.3-.5.8-1.6.1-.2 0-.4 0-.5 0-.2-.7-1.6-.9-2.2-.2-.6-.5-.5-.7-.5h-.6c-.2 0-.5.1-.8.4-.3.3-1 1-1 2.5s1.1 2.9 1.2 3.1c.2.2 2.1 3.3 5.2 4.6 2 .8 2.7.9 3.7.8.6-.1 1.7-.7 2-1.4.2-.7.2-1.2.2-1.4-.1-.1-.3-.2-.6-.3zM12 2a10 10 0 0 0-8.6 15l-1.3 4.7 4.8-1.3A10 10 0 1 0 12 2z"/></svg>';
  var CALL_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">' +
    '<path d="M6.6 10.8a15.9 15.9 0 0 0 6.6 6.6l2.2-2.2c.3-.3.7-.4 1-.2 1.1.4 2.3.6 3.5.6.6 0 1 .5 1 1V20c0 .6-.4 1-1 1A17 17 0 0 1 3 4c0-.6.5-1 1-1h3.5c.6 0 1 .4 1 1 0 1.2.2 2.4.6 3.5.1.4 0 .8-.3 1l-2.2 2.3z"/></svg>';
  var attr = function (s) { return String(s == null ? '' : s).replace(/"/g, '&quot;'); };

  // contacts = { phone1, phone2 } из настроек; primary = '1' | '2' | '' (какой номер первым).
  // opts.text — предзаполненное сообщение для WhatsApp; opts.compact — версия для карточки.
  // Один номер → кнопки ведут сразу. Два → клик открывает маленькое окно выбора номера.
  window.contactActions = function (contacts, primary, opts) {
    contacts = contacts || {};
    opts = opts || {};
    var nums = [[contacts.phone1, contacts.name1], [contacts.phone2, contacts.name2]]
      .map(function (pair) { return { raw: (pair[0] || '').trim(), wa: window.waDigits(pair[0]), name: (pair[1] || '').trim() }; })
      .filter(function (c) { return c.wa.length >= 10; });
    if (!nums.length) return '';
    if (String(primary) === '2' && nums.length > 1) nums.reverse();

    var q = opts.text ? '?text=' + encodeURIComponent(opts.text) : '';
    var pid = opts.productId || '';
    var wa, call;

    // opts.card — крупный вариант кнопки (страница товара): иконка в кружке и вторая
    // строка подписи, вместо обычной тонкой кнопки с одной подписью.
    var label = function (svg, title, subtitle) {
      if (!opts.card) return svg + '<span>' + title + '</span>';
      return '<span class="pv-cta-icon">' + svg + '</span>' +
        '<span class="pv-cta-text"><b>' + title + '</b><small>' + subtitle + '</small></span>';
    };
    var cls = opts.card ? ' pv-cta' : '';

    if (nums.length > 1) {
      var data = attr(JSON.stringify(nums));
      wa = '<button type="button" class="btn-wa' + cls + '" data-ck="wa" data-q="' + attr(q) + '" data-nums="' + data + '" data-pid="' + pid + '" ' +
        'onclick="event.stopPropagation();contactPick(this)" aria-label="Написать в WhatsApp">' + label(WA_SVG, 'WhatsApp', 'Быстрый ответ') + '</button>';
      call = '<button type="button" class="btn-call' + cls + '" data-ck="call" data-nums="' + data + '" data-pid="' + pid + '" ' +
        'onclick="event.stopPropagation();contactPick(this)" aria-label="Позвонить">' + label(CALL_SVG, 'Позвонить', 'Получить консультацию') + '</button>';
    } else {
      // Подпись под «Позвонить» в карточном варианте — сам номер (а не общая фраза),
      // чтобы его было видно сразу, без наведения/клика.
      var c = nums[0], tel = '+' + c.wa;
      wa = '<a class="btn-wa' + cls + '" href="https://wa.me/' + c.wa + q + '" target="_blank" rel="noopener" ' +
        'onclick="event.stopPropagation();trackClick(\'whatsapp\',' + (pid || 'null') + ',' + attr(JSON.stringify(tel)) + ')" aria-label="Написать в WhatsApp ' + tel + '">' + label(WA_SVG, 'WhatsApp', 'Быстрый ответ') + '</a>';
      call = '<a class="btn-call' + cls + '" href="tel:' + tel + '" onclick="event.stopPropagation();trackClick(\'call\',' + (pid || 'null') + ',' + attr(JSON.stringify(tel)) + ')" aria-label="Позвонить ' + tel + '">' +
        label(CALL_SVG, 'Позвонить', c.raw || tel) + '</a>';
    }
    if (opts.card) return wa + call;
    return '<div class="contact-actions' + (opts.compact ? ' contact-actions--compact' : '') + '">' +
      '<div class="contact-row">' + wa + call + '</div></div>';
  };

  // Маленькое окно выбора номера (когда номеров два)
  window.contactPick = function (el) {
    var kind = el.getAttribute('data-ck');
    var q = el.getAttribute('data-q') || '';
    var pid = el.getAttribute('data-pid') || '';
    var nums;
    try { nums = JSON.parse(el.getAttribute('data-nums') || '[]'); } catch (e) { nums = []; }
    if (!nums.length) return;

    var ov = document.getElementById('cpickOverlay');
    if (!ov) {
      ov = document.createElement('div');
      ov.id = 'cpickOverlay';
      ov.className = 'cpick-overlay';
      ov.addEventListener('click', function (e) { if (e.target === ov) ov.classList.remove('open'); });
      document.body.appendChild(ov);
    }
    var close = "document.getElementById('cpickOverlay').classList.remove('open')";
    var rows = nums.map(function (c) {
      var href = kind === 'wa' ? 'https://wa.me/' + c.wa + q : 'tel:+' + c.wa;
      var tgt = kind === 'wa' ? ' target="_blank" rel="noopener"' : '';
      var tel = c.raw || ('+' + c.wa);
      var track = "trackClick('" + (kind === 'wa' ? 'whatsapp' : 'call') + "'," + (pid || 'null') + ',' + attr(JSON.stringify(tel)) + ')';
      var label = c.name ? c.name + ': ' + tel : tel;
      return '<a class="cpick-num" href="' + href + '"' + tgt + ' onclick="' + track + ';' + close + '">' +
        (kind === 'wa' ? WA_SVG : CALL_SVG) + '<span>' + label + '</span></a>';
    }).join('');
    ov.innerHTML = '<div class="cpick">' +
      '<div class="cpick-head">' + (kind === 'wa' ? 'Написать в WhatsApp' : 'Позвонить') + '</div>' +
      rows +
      '<button type="button" class="cpick-cancel" onclick="' + close + '">Отмена</button>' +
      '</div>';
    ov.classList.add('open');
  };

  /* ---------- ГЕРОЙ-СЛАЙДЕР ---------- */
  // Кнопка слайда: если открыт SPA каталога (index) — переключаем вид без перезагрузки,
  // иначе даём ссылке отработать обычным переходом на "/?category=...".
  window.heroGo = function (cat, sub) {
    if (typeof window.showCatalog === 'function') {
      var subs = sub ? String(sub).split(',').filter(Boolean) : [];
      window.showCatalog(cat, subs);
      return false;
    }
    return true;
  };

  function initHeroSlider() {
    var section = document.getElementById('heroSlider');
    if (!section) return;
    var slides = [].slice.call(section.querySelectorAll('.hero-slide-img'));
    var dotsWrap = document.getElementById('heroDots');
    if (slides.length < 2) { if (dotsWrap) dotsWrap.style.display = 'none'; return; }

    var idx = 0, timer = null;
    function render() {
      slides.forEach(function (s, i) { s.classList.toggle('is-active', i === idx); });
      if (dotsWrap) [].forEach.call(dotsWrap.children, function (d, i) {
        d.classList.toggle('is-active', i === idx);
      });
    }
    // Скрытые слайды — loading="lazy", браузер не качает их, пока они не показаны. Чтобы при
    // смене слайда не мелькал пустой баннер, следующий подгружаем заранее.
    function warmNext() {
      var im = slides[(idx + 1) % slides.length].querySelector('img');
      if (im) im.loading = 'eager';
    }
    function go(n) { idx = (n % slides.length + slides.length) % slides.length; render(); warmNext(); restart(); }
    function restart() { clearInterval(timer); timer = setInterval(function () { go(idx + 1); }, 5000); }

    window.heroStep = function (d) { go(idx + d); };

    if (dotsWrap) {
      slides.forEach(function (_, i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'hero-dot';
        b.setAttribute('aria-label', 'Слайд ' + (i + 1));
        b.addEventListener('click', function () { go(i); });
        dotsWrap.appendChild(b);
      });
    }
    // пауза только когда вкладка не активна — иначе слайдер крутится всегда
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) clearInterval(timer); else restart();
    });
    render();
    restart();
    if (document.readyState === 'complete') warmNext(); else window.addEventListener('load', warmNext);
  }

  /* ---------- ИНИЦИАЛИЗАЦИЯ ---------- */
  document.addEventListener('DOMContentLoaded', function () {
    markActiveNav();
    window.updateCartBadge();
    initHeroSlider();
    initAccount();

    // аккордеоны в мобильном меню
    document.querySelectorAll('.drawer-group-head').forEach(function (b) {
      b.addEventListener('click', function () { b.parentNode.classList.toggle('open'); });
    });
    // клик по ссылке в меню закрывает панель
    document.querySelectorAll('.drawer a').forEach(function (a) {
      a.addEventListener('click', function () { setTimeout(window.closeDrawer, 60); });
    });
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') window.closeDrawer();
  });

  /* ---------- Внутренние страницы: сразу к контенту (герой остаётся выше) ---------- */
  if (document.body.classList.contains('subpage') && !location.hash) {
    var jumpToContent = function () {
      var main = document.querySelector('main');
      if (!main) return;
      var header = document.querySelector('.site-header');
      var offset = (header ? header.offsetHeight : 64) + 8;
      var y = main.getBoundingClientRect().top + window.pageYOffset - offset;
      if (y > 4) window.scrollTo(0, y);
    };
    window.addEventListener('load', jumpToContent);
    // подстраховка, если картинка героя долистала лейаут
    setTimeout(jumpToContent, 400);
  }
})();
