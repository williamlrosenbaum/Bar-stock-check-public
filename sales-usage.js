// Sales usage import and leakage (unaccounted use) analysis.
//
// A nightly "receipt agent" (not built yet) is expected to read every receipt from the night and write
// one standardized sales usage report per business date. This file:
//   - defines that standard format (barstock.sales-usage.v1, as JSON or CSV),
//   - imports such files and saves them in the database (key bar-stock-check-sales-usage-v1),
//   - can simulate realistic reports from the saved snapshot history, for testing,
//   - compares sales usage with usage estimated from physical counts to estimate unaccounted use.
// It reads the app's globals (products, reports, LOC, esc) from index.html.
(() => {
  const $ = id => document.getElementById(id);
  const KEY = 'bar-stock-check-sales-usage-v1';
  const FORMAT = 'barstock.sales-usage.v1';
  const CSV_COLUMNS = ['business_date', 'location_id', 'category', 'product', 'unit', 'items_sold', 'serving', 'servings_per_unit', 'usage_units', 'receipts_processed'];
  // How many sold items (pours, glasses, cans) make one inventory unit. The receipt agent uses the same table.
  const SERVINGS = {
    'spirits|bottles': [16.9, '1.5 oz pour (750 ml bottle)'],
    'wine|bottles': [5, '5 oz glass (750 ml bottle)'],
    'beer|cases': [24, '12 oz bottle or can'],
    'mixers|bottles': [8, '8 oz serving (2 L bottle)'],
    'mixers|cases': [24, '12 oz can'],
    'supplies|boxes': [100, 'single item']
  };
  const THRESHOLDS = { normal: 0.03, watch: 0.08 };
  // Supplies (napkins, straws) are not rung up on receipts, so they are left out of sales and leakage.
  const NOT_SOLD = new Set(['supplies']);
  const isSold = product => !NOT_SOLD.has(norm(product?.type));

  const appProducts = () => (typeof products !== 'undefined' && Array.isArray(products) ? products : []);
  const appReports = () => (typeof reports !== 'undefined' && Array.isArray(reports) ? reports : []);
  const serviceLocations = () => (typeof LOC !== 'undefined' ? LOC.filter(place => place.kind === 'service') : []);
  const escape = value => { const el = document.createElement('div'); el.textContent = String(value ?? ''); return el.innerHTML; };
  const round = (value, dp = 2) => { const f = 10 ** dp; return Math.round((Number(value) + Number.EPSILON) * f) / f; };
  const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const validDate = text => /^\d{4}-\d{2}-\d{2}$/.test(text) && dayKey(new Date(`${text}T12:00:00`)) === text;
  const money = value => `$${Number(value || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const pct = value => `${value > 0 ? '' : value < 0 ? '−' : ''}${Math.abs(round(value * 100, 1))}%`;
  const shortDate = key => new Date(`${key}T12:00:00`).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const norm = text => String(text ?? '').trim().toLowerCase();

  function servingFor(product) {
    const [perUnit, label] = SERVINGS[`${norm(product.type)}|${norm(product.unit)}`] || [1, `one ${String(product.unit || 'unit').replace(/s$/, '')}`];
    return { perUnit, label };
  }
  function priceFor(product) {
    const row = window.samplePriceLookup?.get(`${norm(product.type)}|${norm(product.name)}|${norm(product.unit)}`);
    const price = Number(row?.unitPrice);
    return Number.isFinite(price) && price >= 0 ? price : null;
  }

  // ---------- Storage ----------
  // nights: [{ date, receipts, source, simulated, importedAt, lines: [[productId, locationId|null, itemsSold, usageUnits]] }]
  let nights = [], unreadable = false;
  try {
    const raw = localStorage.getItem(KEY);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) nights = parsed; else unreadable = true;
    }
  } catch { unreadable = true; }
  function persist() {
    if (unreadable) return false;
    try { localStorage.setItem(KEY, JSON.stringify(nights)); return true; } catch { return false; }
  }
  const sortNights = () => nights.sort((a, b) => a.date.localeCompare(b.date));

  // ---------- Parsing the standard format ----------
  function parseCsv(text) {
    const rows = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some(cell => cell.trim() !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    row.push(field);
    if (row.some(cell => cell.trim() !== '')) rows.push(row);
    if (!rows.length) return [];
    const header = rows[0].map(cell => norm(cell).replace(/\s+/g, '_'));
    return rows.slice(1).map(cells => Object.fromEntries(header.map((name, index) => [name, (cells[index] ?? '').trim()])));
  }
  // Turns a JSON or CSV file into flat line records.
  function fileToLines(text, name = '') {
    const trimmed = text.replace(/^﻿/, '').trim();
    if (!trimmed) throw new Error('The file is empty.');
    if (trimmed.startsWith('{') || trimmed.startsWith('[') || /\.json$/i.test(name)) {
      let data;
      try { data = JSON.parse(trimmed); } catch { throw new Error('The JSON file could not be read.'); }
      const reportsIn = Array.isArray(data) ? data : Array.isArray(data.reports) ? data.reports : [data];
      const out = [];
      reportsIn.forEach((report, index) => {
        if (!report || report.format !== FORMAT) throw new Error(`Report ${index + 1} is not in the ${FORMAT} format.`);
        if (!Array.isArray(report.lines)) throw new Error(`Report ${index + 1} has no lines.`);
        report.lines.forEach(line => out.push({ ...line, business_date: report.business_date, receipts_processed: report.receipts_processed, source: report.source }));
      });
      return out;
    }
    const rows = parseCsv(trimmed);
    if (!rows.length) throw new Error('The CSV file has no data rows.');
    const missing = ['business_date', 'product'].filter(column => !(column in rows[0]));
    if (missing.length) throw new Error(`The CSV is missing the column${missing.length > 1 ? 's' : ''} ${missing.join(', ')}. Download the template to see the format.`);
    return rows;
  }
  function matchProduct(line) {
    const list = appProducts(), name = norm(line.product), unit = norm(line.unit), type = norm(line.category);
    return list.find(p => norm(p.name) === name && norm(p.unit) === unit && (!type || norm(p.type) === type))
      || list.find(p => norm(p.name) === name && (!unit || norm(p.unit) === unit))
      || (line.product_id ? list.find(p => p.id === line.product_id) : null);
  }
  function linesToNights(lines, source) {
    const byDate = new Map(), problems = [], unmatched = new Set();
    const serviceIds = new Set(serviceLocations().map(place => place.id));
    lines.forEach((line, index) => {
      const where = `Row ${index + 1}`;
      const date = String(line.business_date || '').trim();
      if (!validDate(date)) { problems.push(`${where}: business_date must be YYYY-MM-DD.`); return; }
      const product = matchProduct(line);
      if (!product) { unmatched.add(String(line.product || '(blank)')); return; }
      const locationId = line.location_id ? String(line.location_id).trim() : null;
      if (locationId && !serviceIds.has(locationId)) { problems.push(`${where}: location_id "${locationId}" is not a bar (use ${[...serviceIds].join(', ')}).`); return; }
      const items = line.items_sold === '' || line.items_sold === undefined ? null : Number(line.items_sold);
      const perUnit = line.servings_per_unit === '' || line.servings_per_unit === undefined ? servingFor(product).perUnit : Number(line.servings_per_unit);
      let usage = line.usage_units === '' || line.usage_units === undefined ? null : Number(line.usage_units);
      if (usage === null && items !== null && perUnit > 0) usage = items / perUnit;
      if (usage === null || !Number.isFinite(usage) || usage < 0 || (items !== null && (!Number.isFinite(items) || items < 0))) { problems.push(`${where}: needs a non-negative usage_units, or items_sold with servings_per_unit.`); return; }
      if (!byDate.has(date)) byDate.set(date, { date, receipts: null, source: source || line.source || 'import', simulated: false, importedAt: new Date().toISOString(), lines: [] });
      const night = byDate.get(date);
      const receipts = Number(line.receipts_processed);
      if (Number.isFinite(receipts) && receipts >= 0) night.receipts = receipts;
      night.lines.push([product.id, locationId, items === null ? null : round(items, 2), round(usage, 4)]);
    });
    return { nights: [...byDate.values()], problems, unmatched: [...unmatched] };
  }

  function importFile(text, name) {
    if (unreadable) return { ok: false, message: 'Saved sales data could not be read, so imports are blocked.' };
    let lines;
    try { lines = fileToLines(text, name); } catch (error) { return { ok: false, message: error.message }; }
    const result = linesToNights(lines, `file: ${name}`);
    if (!result.nights.length) return { ok: false, message: `Nothing could be imported.${result.problems.length ? ` ${result.problems.slice(0, 3).join(' ')}` : ''}${result.unmatched.length ? ` Unknown products: ${result.unmatched.slice(0, 5).join(', ')}.` : ''}` };
    const replacing = result.nights.filter(night => nights.some(existing => existing.date === night.date));
    if (replacing.length && !window.confirm(`Replace sales data already saved for ${replacing.length} business date${replacing.length === 1 ? '' : 's'}?`)) return { ok: false, message: 'Import cancelled. Nothing was changed.' };
    const dates = new Set(result.nights.map(night => night.date));
    const before = nights;
    nights = nights.filter(night => !dates.has(night.date)).concat(result.nights);
    sortNights();
    if (!persist()) { nights = before; return { ok: false, message: 'The database did not confirm the save. Nothing was changed.' }; }
    const lineCount = result.nights.reduce((sum, night) => sum + night.lines.length, 0);
    return {
      ok: true, dates: result.nights.length, lines: lineCount, replaced: replacing.length,
      message: `Imported ${lineCount} lines for ${result.nights.length} business date${result.nights.length === 1 ? '' : 's'}${replacing.length ? ` (${replacing.length} replaced)` : ''}.${result.unmatched.length ? ` Skipped unknown products: ${result.unmatched.slice(0, 6).join(', ')}${result.unmatched.length > 6 ? '…' : ''}.` : ''}${result.problems.length ? ` ${result.problems.length} row${result.problems.length === 1 ? '' : 's'} skipped: ${result.problems.slice(0, 2).join(' ')}` : ''}`
    };
  }

  // ---------- Simulated receipt-agent output ----------
  function seeded(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
    return ((h >>> 0) % 100000) / 100000;
  }
  // Each product gets a stable "true" leak rate so the demo has a story: most products lose 1-5%
  // (spillage, over-pouring), a few lose 12-22% (something to investigate), and a couple show
  // sales above counted use (a count or delivery error).
  function simulatedLeakRate(product) {
    const r = seeded(`leak|${product.name}`);
    if (r < 0.03) return -0.04 - seeded(`neg|${product.name}`) * 0.03;
    if (r < 0.14) return 0.12 + seeded(`high|${product.name}`) * 0.10;
    return 0.01 + seeded(`base|${product.name}`) * 0.04;
  }
  function inventoryDaily(product) {
    const map = new Map();
    if (!window.RestockEngine) return map;
    try { window.RestockEngine.usageHistory(product, appReports()).days.forEach(day => map.set(dayKey(day.date), day.amount)); } catch {}
    return map;
  }
  function generate({ days = 90, confirmed = false, skipSave = false } = {}) {
    if (unreadable) return { ok: false, message: 'Saved sales data could not be read, so it cannot be replaced.' };
    const list = appProducts().filter(isSold);
    if (!list.length) return { ok: false, message: 'Add or load products first.' };
    const bars = serviceLocations(), weights = [0.45, 0.35, 0.2];
    const generated = new Map();
    list.forEach(product => {
      const { perUnit } = servingFor(product), leak = simulatedLeakRate(product);
      const history = [...inventoryDaily(product)].sort((a, b) => a[0].localeCompare(b[0])).slice(-days);
      history.forEach(([date, counted]) => {
        const noise = (seeded(`${product.id}|${date}`) - 0.5) * 0.08;
        const soldUnits = Math.max(0, counted * (1 - leak) * (1 + noise));
        const totalItems = Math.round(soldUnits * perUnit);
        if (!generated.has(date)) generated.set(date, { date, receipts: 0, source: 'simulated receipt agent', simulated: true, importedAt: new Date().toISOString(), lines: [] });
        const night = generated.get(date);
        let remaining = totalItems;
        bars.forEach((bar, index) => {
          const share = index === bars.length - 1 ? remaining : Math.min(remaining, Math.round(totalItems * (weights[index] ?? 1 / bars.length) * (0.9 + seeded(`${bar.id}|${product.id}|${date}`) * 0.2)));
          remaining -= share;
          if (share > 0) night.lines.push([product.id, bar.id, share, round(share / perUnit, 4)]);
        });
        night.receipts += totalItems;
      });
    });
    if (!generated.size) return { ok: false, message: 'Not enough snapshot history to simulate sales. Save at least two snapshots, or load the sample data.' };
    generated.forEach(night => { night.receipts = Math.max(1, Math.round(night.receipts / 2.4)); });
    const dates = new Set(generated.keys());
    const replacing = nights.filter(night => dates.has(night.date)).length;
    if (!confirmed && replacing && !window.confirm(`Replace sales data already saved for ${replacing} business date${replacing === 1 ? '' : 's'} with simulated data?`)) return { ok: false, message: 'Cancelled. Nothing was changed.' };
    const before = nights;
    nights = nights.filter(night => !dates.has(night.date)).concat([...generated.values()]);
    sortNights();
    if (!skipSave && !persist()) { nights = before; return { ok: false, message: 'The database did not confirm the save. Nothing was changed.' }; }
    return { ok: true, dates: generated.size, replaced: replacing, message: `Simulated ${generated.size} nights of receipt-agent sales usage.` };
  }
  // One-figure correction: items sold for one product at one bar (or the unsplit line) on one business date.
  function previewFigure({ date, productId, locationId = null, itemsSold }) {
    if (unreadable) return { ok: false, code: 'sales_unavailable', message: 'Saved sales data could not be read, so it cannot be changed.' };
    if (!validDate(String(date || ''))) return { ok: false, code: 'invalid_date', message: 'Business date must be YYYY-MM-DD.' };
    const product = appProducts().find(p => p.id === productId);
    if (!product) return { ok: false, code: 'product_unavailable' };
    if (!isSold(product)) return { ok: false, code: 'not_sold', message: 'Supplies are not tracked in sales data.' };
    const place = locationId === null ? null : serviceLocations().find(item => item.id === locationId);
    if (locationId !== null && !place) return { ok: false, code: 'location_unavailable', message: 'Sales are recorded only at the bars: first, second or third.' };
    const items = Number(itemsSold);
    if (!Number.isFinite(items) || items < 0) return { ok: false, code: 'invalid_quantity', message: 'Items sold must be zero or greater.' };
    const night = nights.find(item => item.date === date);
    if (!night) return { ok: false, code: 'date_unavailable', message: `No sales data is saved for ${date}. Import that night first.` };
    const line = night.lines.find(item => item[0] === productId && (item[1] ?? null) === locationId);
    const { perUnit } = servingFor(product);
    return { ok: true, location: place?.name || null, beforeItems: line ? line[2] : null, beforeUsage: line ? round(line[3], 3) : 0, afterUsage: round(items / perUnit, 3), servingsPerUnit: perUnit };
  }
  function setFigure(args) {
    const check = previewFigure(args);
    if (!check.ok) return check;
    const night = nights.find(item => item.date === args.date);
    const before = JSON.stringify(night.lines), items = Number(args.itemsSold), usage = round(items / check.servingsPerUnit, 4);
    const line = night.lines.find(item => item[0] === args.productId && (item[1] ?? null) === (args.locationId ?? null));
    if (line) { line[2] = items; line[3] = usage; } else night.lines.push([args.productId, args.locationId ?? null, items, usage]);
    night.edited = (night.edited || 0) + 1;
    if (!persist()) { night.lines = JSON.parse(before); night.edited--; return { ok: false, code: 'storage_write_failed', message: 'The database did not confirm the save. Nothing was changed.' }; }
    return { ok: true, date: args.date, productId: args.productId, locationId: args.locationId ?? null, beforeItems: check.beforeItems, afterItems: items, afterUsage: usage };
  }
  function clear({ confirmed = false, skipSave = false } = {}) {
    if (!nights.length) return { ok: true, cleared: 0 };
    if (!confirmed && !window.confirm(`Delete sales data for all ${nights.length} business dates? Inventory and snapshots are not affected.`)) return { ok: false, message: 'Cancelled.' };
    const before = nights, count = nights.length;
    nights = [];
    if (!skipSave && !persist()) { nights = before; return { ok: false, message: 'The database did not confirm the save.' }; }
    return { ok: true, cleared: count };
  }

  // ---------- Templates ----------
  function exampleReport() {
    const date = dayKey(new Date(Date.now() - 86400000));
    const pick = appProducts().slice(0, 3);
    const lines = (pick.length ? pick : [{ type: 'Spirits', name: 'Buffalo Trace Bourbon', unit: 'bottles' }]).map((product, index) => {
      const { perUnit, label } = servingFor(product), items = [22, 14, 9][index] || 10;
      return { location_id: serviceLocations()[index % 3]?.id || 'first', category: product.type, product: product.name, unit: product.unit, items_sold: items, serving: label, servings_per_unit: perUnit, usage_units: round(items / perUnit, 4) };
    });
    return { format: FORMAT, business_date: date, generated_at: new Date().toISOString(), source: 'receipt-agent', receipts_processed: 412, lines };
  }
  function toCsv(report) {
    const cell = value => { const text = String(value ?? ''); return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text; };
    return [CSV_COLUMNS.join(','), ...report.lines.map(line => CSV_COLUMNS.map(column => cell(column === 'business_date' ? report.business_date : column === 'receipts_processed' ? report.receipts_processed : line[column])).join(','))].join('\r\n');
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement('a');
    a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exportNights() {
    const byId = new Map(appProducts().map(p => [p.id, p]));
    return nights.map(night => ({
      format: FORMAT, business_date: night.date, generated_at: night.importedAt, source: night.source, receipts_processed: night.receipts,
      lines: night.lines.map(([id, locationId, items, usage]) => { const p = byId.get(id) || {}; const { perUnit, label } = servingFor(p); return { location_id: locationId, category: p.type, product: p.name || id, unit: p.unit, items_sold: items, serving: label, servings_per_unit: perUnit, usage_units: usage }; })
    }));
  }

  // ---------- Analysis ----------
  function salesDaily(productId) {
    const map = new Map();
    nights.forEach(night => {
      let total = 0;
      night.lines.forEach(line => { if (line[0] === productId) total += Number(line[3]) || 0; });
      map.set(night.date, total); // a night report covers every receipt, so a product with no lines sold 0
    });
    return map;
  }
  function status(row) {
    if (row.counted <= 0 && row.sold <= 0) return { key: 'none', label: 'No use' };
    if (row.counted <= 0) return { key: 'over', label: 'Sales > counts' };
    if (row.share <= -THRESHOLDS.normal) return { key: 'over', label: 'Sales > counts' };
    if (row.share < THRESHOLDS.normal) return { key: 'normal', label: 'Normal' };
    if (row.share < THRESHOLDS.watch) return { key: 'watch', label: 'Watch' };
    return { key: 'investigate', label: 'Investigate' };
  }
  // Compares counted use (from snapshots) with sales use over the latest `days` business dates that have both.
  function leakage({ days = 30, productId = null } = {}) {
    if (unreadable) return { ok: false, code: 'sales_unavailable', message: 'Saved sales data could not be read.' };
    if (!nights.length) return { ok: false, code: 'no_sales_data', message: 'No sales usage has been imported yet.' };
    const list = appProducts().filter(p => productId === null || p.id === productId);
    if (productId !== null && !list.length) return { ok: false, code: 'product_unavailable' };
    if (productId !== null && !isSold(list[0])) return { ok: false, code: 'not_sold', message: 'Supplies are not sold on receipts, so there is no sales comparison.' };
    list.splice(0, list.length, ...list.filter(isSold));
    // The window ends at the latest business date that has both sales data and counted use,
    // so a sales file for a night not yet counted does not empty the comparison.
    const invByProduct = new Map(list.map(product => [product.id, inventoryDaily(product)]));
    const countedDates = new Set([...invByProduct.values()].flatMap(map => [...map.keys()]));
    const salesDates = nights.map(night => night.date).filter(date => countedDates.has(date));
    if (!salesDates.length) return { ok: false, code: 'no_overlap', message: 'No business dates have both sales data and snapshot-based usage. Sales dates must match dates with saved snapshots.' };
    const end = salesDates.at(-1), startDate = new Date(`${end}T12:00:00`);
    startDate.setDate(startDate.getDate() - (days - 1));
    const start = dayKey(startDate);
    const rows = [];
    list.forEach(product => {
      const inv = invByProduct.get(product.id), sold = salesDaily(product.id);
      const dates = salesDates.filter(date => date >= start && date <= end && inv.has(date));
      if (!dates.length) return;
      const counted = dates.reduce((sum, date) => sum + inv.get(date), 0);
      const soldUnits = dates.reduce((sum, date) => sum + (sold.get(date) || 0), 0);
      const unaccounted = counted - soldUnits, price = priceFor(product);
      const row = {
        productId: product.id, product: product.name, type: product.type, unit: product.unit, days: dates.length,
        counted: round(counted), sold: round(soldUnits), unaccounted: round(unaccounted),
        share: counted > 0 ? unaccounted / counted : 0,
        unitPrice: price, unaccountedCost: price === null ? null : round(unaccounted * price), countedCost: price === null ? null : round(counted * price)
      };
      row.status = status(row);
      rows.push(row);
    });
    if (!rows.length) return { ok: false, code: 'no_overlap', message: 'No business dates have both sales data and snapshot-based usage.' };
    rows.sort((a, b) => (b.unaccountedCost ?? b.unaccounted) - (a.unaccountedCost ?? a.unaccounted));
    const priced = rows.filter(row => row.unaccountedCost !== null);
    const countedValue = priced.reduce((sum, row) => sum + row.countedCost, 0);
    const lostValue = priced.reduce((sum, row) => sum + Math.max(0, row.unaccountedCost), 0);
    const netValue = priced.reduce((sum, row) => sum + row.unaccountedCost, 0);
    return {
      ok: true, start, end, days, businessDates: salesDates.filter(date => date >= start && date <= end).length,
      totals: { countedValue: round(countedValue), unaccountedValue: round(lostValue), netUnaccountedValue: round(netValue), unaccountedShare: countedValue ? netValue / countedValue : 0, unpricedProducts: rows.length - priced.length },
      counts: ['investigate', 'watch', 'normal', 'over'].reduce((acc, key) => ({ ...acc, [key]: rows.filter(row => row.status.key === key).length }), {}),
      rows,
      thresholds: { normalBelow: THRESHOLDS.normal, investigateFrom: THRESHOLDS.watch },
      caveat: 'Counted use comes from changes between snapshots and can include waste, transfers or count errors. Sales use comes from receipts converted with standard serving sizes. The gap is unaccounted use (over-pouring, spills, comps or voids not rung, theft, or data errors), not proof of loss.'
    };
  }
  function dailyComparison(productId, limit = 14) {
    const product = appProducts().find(p => p.id === productId);
    if (!product) return [];
    const inv = inventoryDaily(product), sold = salesDaily(productId);
    return nights.map(night => night.date).filter(date => inv.has(date)).slice(-limit).map(date => ({ date, counted: round(inv.get(date)), sold: round(sold.get(date) || 0) }));
  }

  // ---------- Rendering ----------
  const pill = s => `<span class="status leak-${s.key}">${s.label}</span>`;
  function leakTableRows(rows, max) {
    return rows.slice(0, max).map(row => `<tr data-product="${escape(row.productId)}" tabindex="0" title="Show ${escape(row.product)} in the chart"><td>${escape(row.product)}<br><span class="hint">${escape(row.type)} · ${row.days} days</span></td><td class="count">${row.counted} ${escape(row.unit)}</td><td class="count">${row.sold} ${escape(row.unit)}</td><td class="count">${row.unaccounted} ${escape(row.unit)}<br><span class="hint">${pct(row.share)}</span></td><td class="count">${row.unaccountedCost === null ? '<span class="hint">No price</span>' : money(row.unaccountedCost)}</td><td>${pill(row.status)}</td></tr>`).join('');
  }
  function renderLeakage() {
    const card = $('leak-card');
    if (!card) return;
    const days = Number($('leak-window')?.value || 30);
    const result = leakage({ days });
    $('leak-empty').classList.toggle('hidden', result.ok);
    $('leak-results').classList.toggle('hidden', !result.ok);
    if (!result.ok) {
      $('leak-empty').innerHTML = result.code === 'no_sales_data'
        ? '<strong>No sales data yet.</strong>Import nightly sales usage, or simulate it, on the <button type="button" class="link-btn" data-go="sales">Sales import</button> page.'
        : `<strong>Nothing to compare yet.</strong>${escape(result.message || '')}`;
    } else {
      const t = result.totals;
      $('leak-range').textContent = `${shortDate(result.start)} – ${shortDate(result.end)} · ${result.businessDates} business dates with sales data`;
      $('leak-kpis').innerHTML = [
        ['Counted use (value)', money(t.countedValue), 'from physical counts'],
        ['Unaccounted use', money(t.netUnaccountedValue), `${pct(t.unaccountedShare)} of counted value`],
        ['To investigate', result.counts.investigate, `over ${THRESHOLDS.watch * 100}% unaccounted`],
        ['To watch', result.counts.watch, `${THRESHOLDS.normal * 100}–${THRESHOLDS.watch * 100}% unaccounted`]
      ].map(([label, value, note]) => `<div class="trend-kpi"><span>${label}</span><strong>${value}</strong><span class="hint">${note}</span></div>`).join('');
      $('leak-body').innerHTML = leakTableRows(result.rows, 12);
      $('leak-more').textContent = result.rows.length > 12 ? `Showing the 12 largest of ${result.rows.length} products. Ask the agent for the rest.` : '';
    }
    renderCompare();
  }
  function renderCompare() {
    const box = $('trend-compare');
    if (!box) return;
    const productId = $('trend-product')?.value;
    const product = appProducts().find(p => p.id === productId);
    const data = product ? dailyComparison(productId, 14) : [];
    if (!product || !data.length) {
      box.innerHTML = `<p class="hint">${nights.length ? 'No business dates with both sales data and counted use for this product.' : 'Import sales data to compare counted use with sales.'}</p>`;
      return;
    }
    const max = Math.max(0.01, ...data.flatMap(d => [d.counted, d.sold]));
    const counted = data.reduce((s, d) => s + d.counted, 0), sold = data.reduce((s, d) => s + d.sold, 0);
    const share = counted ? (counted - sold) / counted : 0;
    box.innerHTML = `<div class="compare-head"><h3>Counted use vs sales · ${escape(product.name)}</h3><div class="compare-legend"><span><i class="sw counted"></i>Counted use</span><span><i class="sw sold"></i>Sales use</span></div></div>
      <p class="hint" style="margin:0 0 10px">Last ${data.length} business dates: ${round(counted)} ${escape(product.unit)} counted, ${round(sold)} sold, ${round(counted - sold)} unaccounted (${pct(share)}).</p>
      <div class="compare-chart">${data.map(d => {
        const gap = d.counted - d.sold, gapShare = d.counted ? gap / d.counted : 0;
        return `<div class="compare-row" title="${shortDate(d.date)}: counted ${d.counted}, sold ${d.sold}, unaccounted ${round(gap)} ${escape(product.unit)}"><span class="compare-date">${shortDate(d.date)}</span><div class="compare-bars"><div class="compare-bar counted" style="width:${(d.counted / max * 100).toFixed(1)}%"></div><div class="compare-bar sold" style="width:${(d.sold / max * 100).toFixed(1)}%"></div></div><span class="compare-gap ${gapShare >= THRESHOLDS.watch ? 'high' : ''}">${round(gap)} <small>${pct(gapShare)}</small></span></div>`;
      }).join('')}</div>
      <p class="hint" style="margin:8px 0 18px">Right column: unaccounted use that day (counted minus sold).</p>`;
  }
  function renderSalesPage() {
    if (!$('sales-view')) return;
    const list = [...nights].reverse();
    const total = nights.reduce((sum, night) => sum + night.lines.reduce((s, line) => s + (Number(line[2]) || 0), 0), 0);
    $('sales-summary').innerHTML = nights.length
      ? `<span>${nights.length} business dates · ${shortDate(nights[0].date)} – ${shortDate(nights.at(-1).date)}${nights.some(n => n.simulated) ? ' · includes simulated data' : ''}</span><strong>${Math.round(total).toLocaleString()} items sold</strong>`
      : '<span>No sales data imported yet.</span><strong>0 business dates</strong>';
    $('clear-sales').disabled = !nights.length;
    $('export-sales').disabled = !nights.length;
    $('sales-empty').classList.toggle('hidden', nights.length > 0);
    $('sales-table-wrap').classList.toggle('hidden', !nights.length);
    const byId = new Map(appProducts().map(p => [p.id, p]));
    $('sales-body').innerHTML = list.slice(0, 30).map(night => {
      const items = night.lines.reduce((s, line) => s + (Number(line[2]) || 0), 0);
      const productsSold = new Set(night.lines.map(line => line[0])).size;
      const top = new Map();
      night.lines.forEach(line => top.set(line[0], (top.get(line[0]) || 0) + (Number(line[2]) || 0)));
      const best = [...top].sort((a, b) => b[1] - a[1])[0];
      return `<tr><td>${shortDate(night.date)}</td><td class="count">${night.receipts ?? '—'}</td><td class="count">${Math.round(items).toLocaleString()}</td><td class="count">${productsSold}</td><td>${best ? `${escape(byId.get(best[0])?.name || best[0])} <span class="hint">(${Math.round(best[1])})</span>` : '—'}</td><td><span class="chip">${night.simulated ? 'Simulated' : 'Imported'}</span>${night.edited ? ` <span class="chip" title="${night.edited} figure${night.edited === 1 ? '' : 's'} corrected after import">Edited</span>` : ''}</td></tr>`;
    }).join('');
    $('sales-more').textContent = list.length > 30 ? `Showing the latest 30 of ${list.length} business dates.` : '';
  }
  function setStatus(message, ok = true) {
    const el = $('sales-status');
    if (el) { el.textContent = message; el.classList.toggle('sales-error', !ok); }
  }
  function refreshAll() {
    renderSalesPage();
    renderLeakage();
    window.renderDashboard?.();
  }

  // ---------- Wiring ----------
  $('choose-sales-file').onclick = () => $('sales-file').click();
  $('sales-file').onchange = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 8 * 1024 * 1024) { setStatus('That file is larger than 8 MB. Split it into smaller files.', false); return; }
    const result = importFile(await file.text(), file.name);
    setStatus(result.message, result.ok);
    if (result.ok) refreshAll();
  };
  $('simulate-sales').onclick = () => {
    const result = generate({ days: 90 });
    setStatus(result.message, result.ok);
    if (result.ok) refreshAll();
  };
  $('clear-sales').onclick = () => {
    const result = clear();
    if (result.ok) { setStatus(`Deleted sales data for ${result.cleared} business dates.`); refreshAll(); }
  };
  $('download-sales-csv').onclick = () => download('sales_usage_template.csv', toCsv(exampleReport()), 'text/csv');
  $('download-sales-json').onclick = () => download('sales_usage_example.json', JSON.stringify(exampleReport(), null, 2), 'application/json');
  $('export-sales').onclick = () => download('sales_usage_export.json', JSON.stringify(exportNights(), null, 2), 'application/json');
  $('leak-window').onchange = renderLeakage;
  $('leak-body').addEventListener('click', event => {
    const row = event.target.closest('tr[data-product]');
    if (!row) return;
    const select = $('trend-product');
    if ([...select.options].some(option => option.value === row.dataset.product)) {
      select.value = row.dataset.product;
      window.renderUsageTrends?.();
      $('trend-compare')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  $('leak-body').addEventListener('keydown', event => { if (event.key === 'Enter') event.target.closest('tr[data-product]')?.click(); });

  // Re-render the comparison whenever the usage trends page re-renders.
  if (typeof window.renderUsageTrends === 'function') {
    const original = window.renderUsageTrends;
    window.renderUsageTrends = function () { const out = original.apply(this, arguments); renderLeakage(); return out; };
  }

  window.BarStockSales = {
    FORMAT, CSV_COLUMNS, SERVINGS,
    nights: () => nights,
    unreadable: () => unreadable,
    importFile, generate, clear, leakage, dailyComparison, exportNights, previewFigure, setFigure,
    persist, render: refreshAll, renderSalesPage
  };
  if (unreadable) setStatus('Saved sales data could not be read. Imports are blocked so the saved data is not overwritten.', false);
  renderSalesPage();
  renderLeakage();
})();
