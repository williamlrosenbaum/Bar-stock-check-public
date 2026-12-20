(() => {
  const HISTORY_DAYS = 90;
  const dayMs = 24 * 60 * 60 * 1000;
  const catalog = window.barInventorySampleCatalog;
  window.barInventorySampleCatalog = catalog;

  function round(value) { return Math.round(value * 100) / 100; }
  function seeded(text, index = 0) {
    let hash = index + 17;
    for (const char of text) hash = (hash * 31 + char.charCodeAt(0)) % 104729;
    return hash;
  }
  function realisticLocations(item, index, updated, date = new Date(), initial = false) {
    const weekday = date.getDay();
    const busyNight = weekday === 5 || weekday === 6;
    const variation = seeded(item[1], index + date.getDate() + date.getMonth() * 31);
    const defaults = DEFAULT[item[0]];
    let counts;

    if (item[2] === 'bottles') {
      // Keep a small working quantity at each bar and at most ten bottles in back stock.
      const barMax = busyNight ? 2 : 3;
      const bars = [0, 1, 2].map(bar => 1 + ((variation + bar * 7) % barMax));
      const backStock = variation % (initial ? 6 : 11);
      const fridge = Math.ceil(backStock / 2);
      const basement = backStock - fridge;
      counts = [...bars, fridge, basement];
    } else if (item[0] === 'Beer' && item[2] === 'cases') {
      // Beer cases are a small shared reserve: 2–4 total, with less on busy nights.
      const total = busyNight ? 2 + variation % 2 : 2 + variation % 3;
      counts = [0, 0, 0, 0, 0];
      let remaining = total;
      for (let place = 0; place < 3 && remaining > 0; place++) {
        const amount = Math.min(remaining, (variation + place) % 2);
        counts[place] = amount;
        remaining -= amount;
      }
      counts[3] = Math.min(remaining, 2);
      remaining -= counts[3];
      counts[4] = remaining;
    } else if (item[2] === 'cases') {
      const total = 2 + variation % 3;
      counts = [0, 0, 0, 0, 0];
      counts[0] = 1;
      counts[1] = total > 2 ? 1 : 0;
      counts[3] = total - counts[0] - counts[1];
    } else {
      const total = 1 + variation % 3;
      counts = [1, 0, 0, total > 1 ? 1 : 0, total > 2 ? 1 : 0];
    }

    return LOC.map((place, placeIndex) => ({
      ...place,
      current: counts[placeIndex],
      minimum: place.kind === 'service' ? defaults[0] : null,
      urgent: place.kind === 'service' ? defaults[1] : null,
      updated
    }));
  }
  const categoryWeights = catalog.reduce((totals, item) => ({ ...totals, [item[0]]: (totals[item[0]] || 0) + item[3] }), {});
  // Category totals represent all catalog products combined, in their inventory units.
  const dailyCategoryUsage = { Spirits: 6.2, Beer: 2.2, Wine: 1.4, Mixers: 2.4, Supplies: 0.3 };
  function intervalUsage(item, date, period) {
    const weekday = date.getDay();
    let multiplier;
    if (period === 'lunch') multiplier = weekday === 0 ? 0.58 : weekday === 5 ? 0.18 : weekday === 6 ? 0.22 : 0.12;
    else multiplier = weekday === 5 ? 2.7 : weekday === 6 ? 3.0 : weekday === 0 ? 1.05 : 0.72;
    const variation = 0.88 + seeded(item[1], date.getDate() + date.getMonth() * 31 + (period === 'closing' ? 401 : 0)) % 25 / 100;
    return round(dailyCategoryUsage[item[0]] * multiplier * item[3] / categoryWeights[item[0]] * variation);
  }
  function applyUsage(item, locations, amount, updated) {
    const next = locations.map(place => ({ ...place, updated }));
    let remaining = amount;
    const barIndexes = [0, 1, 2];
    for (let i = 0; i < barIndexes.length && remaining > 0; i++) {
      const place = next[barIndexes[i]], barsLeft = barIndexes.length - i;
      const share = remaining / barsLeft, used = Math.min(place.current, share);
      place.current = round(place.current - used); remaining = round(remaining - used);
    }
    for (const index of [3, 4]) {
      if (remaining <= 0) break;
      const place = next[index], used = Math.min(place.current, remaining);
      place.current = round(place.current - used); remaining = round(remaining - used);
    }
    return { locations: next, depleted: round(amount - remaining) };
  }
  function addStock(item, locations, amount, updated) {
    const next = locations.map(place => ({ ...place, updated }));
    let remaining = amount;
    const maxService = item[2] === 'cases' ? 1 : 3;
    for (const index of [0, 1, 2]) {
      if (remaining <= 0) break;
      const room = Math.max(0, maxService - next[index].current);
      const added = Math.min(room, remaining);
      next[index].current = round(next[index].current + added);
      remaining = round(remaining - added);
    }
    const backStockLimit = item[2] === 'cases' ? 1 : 10;
    for (const index of [3, 4]) {
      if (remaining <= 0) break;
      const backStock = next[3].current + next[4].current;
      const room = Math.max(0, backStockLimit - backStock);
      const added = Math.min(room, remaining);
      next[index].current = round(next[index].current + added);
      remaining = round(remaining - added);
    }
    return { locations: next, added: round(amount - remaining) };
  }
  function productTotal(product) {
    return product.locations.reduce((total, place) => total + Number(place.current || 0), 0);
  }
  function restockTarget(product, item, weeklyUsage) {
    const capacity = item[2] === 'cases' ? 4 : 19;
    return Math.min(capacity, Math.max(Number(product.totalMinimum) || 0, weeklyUsage * 1.2));
  }
  function sampleMinimum(item) {
    if (item[0] === 'Beer' || (item[0] === 'Mixers' && item[2] === 'cases')) return 4;
    if (item[0] === 'Supplies') return 4;
    return 8;
  }
  function makeProduct(item, index) {
    return {
      id: uid(), name: item[1], type: item[0], unit: item[2], totalMinimum: sampleMinimum(item),
      locations: realisticLocations(item, index, stamp(), new Date(), true)
    };
  }
  function makeSnapshots(sampleProducts) {
    const now = new Date();
    const firstDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - HISTORY_DAYS + 1);
    const snapshots = [];
    let state = sampleProducts.map((product, pIndex) => ({
      ...JSON.parse(JSON.stringify(product)),
      locations: realisticLocations(catalog[pIndex], pIndex, firstDay.toISOString(), firstDay, true)
    }));
    const weeklyUse = sampleProducts.map((product, pIndex) => {
      let total = 0;
      for (let offset = 1; offset <= 7; offset++) {
        const date = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset);
        total += intervalUsage(catalog[pIndex], date, 'lunch') + intervalUsage(catalog[pIndex], date, 'closing');
      }
      return total;
    });
    for (let dayIndex = 0; dayIndex < HISTORY_DAYS; dayIndex++) {
      const day = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + dayIndex);
      const lunch = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 14, 0, 0, 0);
      const closing = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 23, 50, 0, 0);
      const lunchUsage = {};
      const closeUsage = {};
      const lunchRestocks = {};
      if (day.getDay() === 1 && dayIndex > 0) {
        state = state.map((product, pIndex) => {
          const item = catalog[pIndex];
          const target = restockTarget(product, item, weeklyUse[pIndex]);
          const needed = Math.max(0, target - productTotal(product));
          if (!needed) return product;
          const receipt = addStock(item, product.locations, needed, lunch.toISOString());
          if (receipt.added > 0) lunchRestocks[product.id] = receipt.added;
          return { ...product, locations: receipt.locations };
        });
      }
      const lunchProducts = sampleProducts.map((product, pIndex) => {
        const item = catalog[pIndex], copy = JSON.parse(JSON.stringify(state[pIndex]));
        const used = intervalUsage(item, day, 'lunch');
        const depleted = applyUsage(item, copy.locations, used, lunch.toISOString());
        copy.locations = depleted.locations;
        if (dayIndex > 0 || day.getDay() === 0) lunchUsage[product.id] = depleted.depleted;
        return copy;
      });
      const closeProducts = sampleProducts.map((product, pIndex) => {
        const item = catalog[pIndex], copy = JSON.parse(JSON.stringify(product));
        const used = intervalUsage(item, day, 'closing');
        const depleted = applyUsage(item, lunchProducts[pIndex].locations, used, closing.toISOString());
        closeUsage[product.id] = depleted.depleted;
        copy.locations = depleted.locations;
        return copy;
      });
      state = closeProducts;
      for (const [period, date, list, usageFromPrevious] of [
        ['lunch', lunch, lunchProducts, lunchUsage],
        ['closing', closing, closeProducts, closeUsage]
      ]) {
        const rows = reportRows(list);
        snapshots.push({
          id: uid(), created: date.toISOString(), period, usageFromPrevious,
          ...(period === 'lunch' && Object.keys(lunchRestocks).length ? { restockFromPrevious: lunchRestocks } : {}),
          products: list, rows, stats: stats(rows),
          locationsTaken: LOC.map(place => place.id), locationsMissing: []
        });
      }
    }
    return snapshots;
  }
  function refresh(message = '') {
    renderOverview(); renderReport(); renderHistory();
    window.BarStockSales?.render();
    if (window.renderUsageTrends) window.renderUsageTrends();
    if (window.renderRestockTool) window.renderRestockTool();
    $('test-sample-status').textContent = message || `${products.length} inventory items and ${reports.length} snapshots are currently saved.`;
  }
  function loadSamples(options = {}) {
    const byName = new Map(products.map(product => [`${product.type.toLowerCase()}|${product.name.trim().toLowerCase()}`, product]));
    const existingCatalogProducts = catalog.filter(item => byName.has(`${item[0].toLowerCase()}|${item[1].trim().toLowerCase()}`));
    const addedProducts = [];
    const sampleProducts = catalog.map((item, index) => {
      const key = `${item[0].toLowerCase()}|${item[1].trim().toLowerCase()}`;
      if (byName.has(key)) return byName.get(key);
      const product = makeProduct(item, index);
      addedProducts.push(product); byName.set(key, product);
      return product;
    });
    const catalogIds = new Set(sampleProducts.map(product => product.id));
    const catalogOnlyReports = reports.filter(report => report.products.length === catalogIds.size && report.products.every(item => catalogIds.has(item.id)));
    if (!options.confirmed && (existingCatalogProducts.length || catalogOnlyReports.length) && !window.confirm(`Refresh quantities and sample minimums for ${existingCatalogProducts.length} existing catalog products, and replace ${catalogOnlyReports.length} catalog-only snapshots with 90 days of continuous lunch, closing, and Monday restock history? Other inventory items and snapshots will be kept.`)) return;
    const refreshedAt = stamp();
    sampleProducts.forEach((product, index) => {
      product.locations = realisticLocations(catalog[index], index, refreshedAt);
      product.totalMinimum = sampleMinimum(catalog[index]);
    });
    products.push(...addedProducts);
    if (catalogOnlyReports.length) reports = reports.filter(report => !catalogOnlyReports.includes(report));
    reports.push(...makeSnapshots(sampleProducts));
    reports.sort((a, b) => new Date(b.created) - new Date(a.created));
    const latest = reports[0];
    const latestById = new Map(latest.products.map(product => [product.id, product]));
    sampleProducts.forEach(product => {
      const current = latestById.get(product.id);
      if (current) product.locations = JSON.parse(JSON.stringify(current.locations));
    });
    const sales = window.BarStockSales?.generate({ days: 90, confirmed: true, skipSave: Boolean(options.skipSave) });
    if (options.skipSave) return { products: sampleProducts.length, added: addedProducts.length, snapshots: reports.length, salesNights: sales?.ok ? sales.dates : 0 };
    save();
    refresh(`${sampleProducts.length} bar products are in inventory. ${reports.length} snapshots are saved.${sales?.ok ? ` ${sales.dates} nights of simulated sales usage are saved.` : ''}`);
  }
  function clearEverything(options = {}) {
    if (!options.confirmed && !window.confirm(`Clear all ${products.length} inventory items and ${reports.length} snapshots? This cannot be undone.`)) return;
    products = []; reports = []; locationTakes = {};
    window.BarStockSales?.clear({ confirmed: true, skipSave: Boolean(options.skipSave) });
    window.activeSnapshotId = null;
    $('snapshot-card').classList.add('hidden'); $('history-list-card').classList.remove('hidden');
    if (options.skipSave) return;
    save();
    refresh('All inventory items and snapshots have been cleared.');
  }

  $('load-test-samples').onclick = () => loadSamples();
  $('clear-test-data').onclick = () => clearEverything();
  // Used by the chat agent in Admin mode, after the user approves in the chat.
  window.BarStockTestData = {
    load: () => loadSamples({ confirmed: true, skipSave: true }),
    clear: () => clearEverything({ confirmed: true, skipSave: true }),
    // The demo account starts from an empty sample inventory after each reset; this fills it.
    seedDemo: () => loadSamples({ confirmed: true }),
    refreshStatus: message => refresh(message)
  };
  refresh();
})();
