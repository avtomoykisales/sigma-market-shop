/* ============================================================
   Оплата картой онлайн через платёжный шлюз Bank CenterCredit
   (BCC e-Commerce WEBVIEW). Документация банка:
   https://documenter.getpostman.com/view/23274245/2s7YYo95nr

   Важно про PCI DSS: номер карты/CVC клиент вводит НЕ у нас, а на
   странице банка (test3ds.bcc.kz / 3dsecure.bcc.kz) — мы собираем
   и подписываем (MAC) только служебные поля заказа (сумма, номер
   заказа, реквизиты магазина) и отправляем их браузером клиента
   на адрес банка. К номеру карты наш сервер отношения не имеет.

   Все реквизиты — в deploy/ecosystem.config.js (env). По умолчанию
   здесь тестовые значения банка (терминал 88888881, тестовый ключ
   MAC) — safe fallback для разработки, но для реальных платежей
   нужно подставить значения, которые пришлёт банк после подключения.
   ============================================================ */
const crypto = require('crypto');

function cfg() {
  return {
    // Тест: https://test3ds.bcc.kz:5445/cgi-bin/cgi_link
    // Прод:  https://3dsecure.bcc.kz/webview
    url: process.env.BCC_GATEWAY_URL || 'https://test3ds.bcc.kz:5445/cgi-bin/cgi_link',
    merchantId: process.env.BCC_MERCHANT_ID || '00000001',
    // ЗАГЛАВНЫМИ буквами, латиницей, максимум 21 символ — так требует банк.
    merchName: process.env.BCC_MERCH_NAME || 'SIGMA MARKET',
    terminalId: process.env.BCC_TERMINAL_ID || '88888881',
    // Тестовый ключ — результат XOR двух тестовых компонент из документации банка.
    // Для боевого терминала банк пришлёт два своих компонента — их тоже надо
    // сложить через XOR (можно на https://xor.pw/) и подставить сюда результат.
    macKey: process.env.BCC_MAC_KEY || '6BB0AC02E47BDF73D98FEB777F3B5294',
  };
}

function pad2(n) { return String(n).padStart(2, '0'); }
// Формат ГГГГММДДЧЧММСС по Гринвичу — так требует банк (MERCH_GMT=0, время в UTC).
function timestamp() {
  const d = new Date();
  return '' + d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) +
    pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds());
}
function randomHex(bytes) { return crypto.randomBytes(bytes).toString('hex').toUpperCase(); }

// Подпись запроса (P_SIGN). Алгоритм и порядок полей — из раздела МАКИРОВАНИЕ (MAC)
// документации банка: HMAC-SHA1 от строки, где перед каждым значением стоит его
// длина в десятичном виде (без разделителей), ключ — HEX-декодированные байты
// (не сама строка ключа).
function macSign(values, macKeyHex) {
  const src = values.map(v => String(v).length + String(v)).join('');
  const key = Buffer.from(macKeyHex, 'hex');
  return crypto.createHmac('sha1', key).update(src, 'utf8').digest('hex').toUpperCase();
}

// Номер заказа у банка должен быть числовым и не короче 6 цифр — у нас заказы
// часто меньше (например №41), поэтому дополняем нулями слева. Назад разбирается
// обычным Number() — "000041" → 41, см. notify-обработчик в server.js.
function bccOrderId(orderId) {
  return String(orderId).padStart(6, '0');
}

// Данные браузера клиента для 3D-Secure (M_INFO) — банк в документации привёл
// только пример набора полей, не полный список. Берём стандартный для EMV 3-D
// Secure 2.x набор (он одинаков у всех банков, не специфичен для BCC) — если банк
// в тестах попросит что-то ещё, это единственное место, которое нужно будет
// дополнить.
function buildMInfo(clientInfo, phone) {
  const digits = String(phone || '').replace(/\D/g, '').slice(-11);
  const info = {
    browserScreenHeight: String((clientInfo && clientInfo.screenHeight) || ''),
    browserScreenWidth: String((clientInfo && clientInfo.screenWidth) || ''),
    browserColorDepth: String((clientInfo && clientInfo.colorDepth) || ''),
    browserJavaEnabled: !!(clientInfo && clientInfo.javaEnabled),
    browserLanguage: (clientInfo && clientInfo.language) || 'ru-RU',
    browserTZ: String((clientInfo && clientInfo.tz) != null ? clientInfo.tz : ''),
    browserUserAgent: (clientInfo && clientInfo.userAgent) || '',
    browserAcceptHeader: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
  };
  if (digits.length >= 10) {
    info.mobilePhone = { cc: digits.slice(0, digits.length - 10), subscriber: digits.slice(-10) };
  }
  if (clientInfo && clientInfo.city) info.billAddrLine1 = String(clientInfo.city).slice(0, 50);
  return Buffer.from(JSON.stringify(info), 'utf8').toString('base64');
}

// Собирает поля формы "Покупка" (TRTYPE=1), шаг №1 — без данных карты (её вводят
// уже на странице банка). order — строка из таблицы orders; clientInfo — данные
// браузера клиента (см. buildMInfo) для 3D-Secure.
function buildPurchaseFields(order, { backrefUrl, notifyUrl, clientIp, clientInfo }) {
  const c = cfg();
  const ts = timestamp();
  const nonce = randomHex(16);
  const amount = Number(order.total || 0).toFixed(2);
  const merchGmt = '0';
  const bccOrder = bccOrderId(order.id);
  const sign = macSign(
    [amount, '398', bccOrder, c.merchantId, c.terminalId, merchGmt, ts, '1', nonce],
    c.macKey
  );
  return {
    url: c.url,
    fields: {
      AMOUNT: amount,
      CURRENCY: '398',
      ORDER: bccOrder,
      MERCH_RN_ID: randomHex(8),
      DESC: `Zakaz No${order.id}, SIGMA MARKET`,
      MERCHANT: c.merchantId,
      MERCH_NAME: c.merchName,
      TERMINAL: c.terminalId,
      TIMESTAMP: ts,
      MERCH_GMT: merchGmt,
      TRTYPE: '1',
      BACKREF: backrefUrl,
      LANG: 'ru',
      NONCE: nonce,
      P_SIGN: sign,
      NOTIFY_URL: notifyUrl,
      CLIENT_IP: clientIp || '',
      M_INFO: buildMInfo(clientInfo, order.phone),
      EMAIL: order.email || '',
      NAME: order.name || '',
    },
  };
}

// Возврат (TRTYPE=14) или отмена той же суммы day-in-day (TRTYPE=22) — поля запроса
// и порядок MAC у них одинаковые, отличается только само значение TRTYPE. По
// документации банка: "Отмена" — если возвращаете в ТОТ ЖЕ день, что была покупка
// (деньги вернутся клиенту мгновенно); "Возврат" — в любой другой день, но не позже
// 30 дней после покупки (деньги вернутся на следующий день). Какой из двух выбрать —
// решает вызывающий код (см. /api/admin/orders/:id/bcc-refund в server.js), тут
// только сборка полей. order должен содержать payment_rrn, payment_int_ref и
// payment_amount — то, что мы сохранили из ответа банка на саму покупку.
function buildReversalFields(order, { trtype, amount, backrefUrl, notifyUrl }) {
  const c = cfg();
  const ts = timestamp();
  const nonce = randomHex(16);
  const bccOrder = bccOrderId(order.id);
  const orgAmount = Number(order.payment_amount || order.total || 0).toFixed(2);
  const refundAmount = Number(amount != null ? amount : orgAmount).toFixed(2);
  const sign = macSign(
    [bccOrder, orgAmount, refundAmount, '398', order.payment_rrn, order.payment_int_ref, c.terminalId, ts, String(trtype), nonce],
    c.macKey
  );
  return {
    url: c.url,
    fields: {
      ORG_AMOUNT: orgAmount,
      AMOUNT: refundAmount,
      CURRENCY: '398',
      ORDER: bccOrder,
      MERCH_RN_ID: randomHex(8),
      RRN: order.payment_rrn || '',
      INT_REF: order.payment_int_ref || '',
      TERMINAL: c.terminalId,
      TIMESTAMP: ts,
      MERCH_GMT: '0',
      TRTYPE: String(trtype),
      BACKREF: backrefUrl || '',
      LANG: 'ru',
      NONCE: nonce,
      P_SIGN: sign,
      NOTIFY_URL: notifyUrl || '',
    },
  };
}

module.exports = { buildPurchaseFields, buildReversalFields, bccOrderId, cfg };
