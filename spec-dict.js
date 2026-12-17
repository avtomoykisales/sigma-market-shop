// Справочник характеристик товаров (таблица spec_dictionary).
// Характеристики у товара по-прежнему хранятся в products.specs как объект
// { "Название": "Значение" } — справочник лишь фиксирует допустимые НАЗВАНИЯ, чтобы в
// карточке товара их выбирали из списка, а не печатали заново (отсюда и плодились
// "Длинна"/"Длина", "Макс.давление"/"Максимальное давление" и т.п.).
// Переименование и объединение пунктов справочника сразу правят и сами товары, и списки
// фильтров подкатегорий (subcategories.filter_specs), которые ссылаются на названия.

// Нормализованный вид названия — для поиска "почти таких же": регистр, ё/е, пробелы,
// точки/запятые не различаем.
const normSpecName = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, '');

async function ensureSpecDictTable(db) {
  await db.runAsync(`CREATE TABLE IF NOT EXISTS spec_dictionary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    unit TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
}

// Все названия, которые реально есть у товаров и в фильтрах, — в справочник (если их там
// ещё нет). Вызывается при запуске и после сохранения товара, так что даже то, что
// пришло не через админку (скрипты импорта), не "теряется" мимо справочника.
async function syncSpecDictFromProducts(db) {
  await db.runAsync(
    `INSERT OR IGNORE INTO spec_dictionary (name)
     SELECT DISTINCT trim(je.key) FROM products p, json_each(p.specs) je
     WHERE json_valid(p.specs) AND trim(je.key) <> ''`);
  await db.runAsync(
    `INSERT OR IGNORE INTO spec_dictionary (name)
     SELECT DISTINCT trim(je.value) FROM subcategories s, json_each(s.filter_specs) je
     WHERE json_valid(s.filter_specs) AND trim(je.value) <> ''`);
}

async function registerSpecNames(db, names) {
  for (const n of names) {
    const name = String(n || '').trim();
    if (name) await db.runAsync(`INSERT OR IGNORE INTO spec_dictionary (name) VALUES (?)`, [name]);
  }
}

// Переименовать/слить характеристику `from` в `to` у всех товаров и фильтров.
// Порядок строк у товара сохраняется (новое название встаёт на место старого). Если у
// товара уже есть `to`, строка `from` просто убирается (это был дубль той же информации).
// unit — если значение было голым числом ("6"), дописываем единицу ("6 бар").
async function renameSpecEverywhere(db, from, to, unit) {
  if (!from || !to || from === to) return 0;
  const rows = await db.allAsync(
    `SELECT p.id, p.specs FROM products p
     WHERE json_valid(p.specs) AND EXISTS (SELECT 1 FROM json_each(p.specs) je WHERE je.key = ?)`, [from]);
  for (const r of rows) {
    let obj; try { obj = JSON.parse(r.specs); } catch { continue; }
    const hasTarget = Object.prototype.hasOwnProperty.call(obj, to);
    const out = {};
    for (const [k, v] of Object.entries(obj)) {
      if (k !== from) { out[k] = v; continue; }
      if (hasTarget) continue;
      let val = String(v == null ? '' : v).trim();
      if (unit && /^\d+([.,]\d+)?$/.test(val)) val = `${val} ${unit}`;
      out[to] = val;
    }
    await db.runAsync(`UPDATE products SET specs = ? WHERE id = ?`, [JSON.stringify(out), r.id]);
  }
  const subs = await db.allAsync(`SELECT id, filter_specs FROM subcategories WHERE filter_specs LIKE ?`, [`%${from}%`]);
  for (const s of subs) {
    let arr; try { arr = JSON.parse(s.filter_specs || '[]'); } catch { continue; }
    if (!Array.isArray(arr) || !arr.includes(from)) continue;
    const next = [...new Set(arr.map(k => (k === from ? to : k)))];
    await db.runAsync(`UPDATE subcategories SET filter_specs = ? WHERE id = ?`, [JSON.stringify(next), s.id]);
  }
  return rows.length;
}

module.exports = { normSpecName, ensureSpecDictTable, syncSpecDictFromProducts, registerSpecNames, renameSpecEverywhere };
