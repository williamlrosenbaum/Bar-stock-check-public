(function (root, factory) {
  const engine = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = engine;
  if (root) root.RestockEngine = engine;
})(typeof window !== 'undefined' ? window : null, function () {
  const round = value => {
    const number = Number(value), scaled = (number + Number.EPSILON) * 100;
    return Number.isFinite(scaled) ? Math.round(scaled) / 100 : number;
  };
  const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const isNonnegativeNumber = value => value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;

  function productTotal(report, productId) {
    if (!Array.isArray(report.products)) return null;
    const product = report.products?.find(item => item.id === productId);
    if (!product || !Array.isArray(product.locations) || product.locations.length === 0) return null;
    if (product.locations.some(place => !place || !isNonnegativeNumber(place.current))) return null;
    const total = product.locations.reduce((sum, place) => sum + Number(place.current), 0);
    return Number.isFinite(total) ? total : null;
  }

  function currentTotal(product) {
    if (!Array.isArray(product?.locations) || product.locations.length === 0) return null;
    if (product.locations.some(place => !place || !isNonnegativeNumber(place.current))) return null;
    const total = product.locations.reduce((sum, place) => sum + Number(place.current), 0);
    return Number.isFinite(total) ? total : null;
  }

  function usageHistory(product, reports) {
    const ordered = reports
      .filter(report => report && Number.isFinite(new Date(report.created).getTime()) && Array.isArray(report.products))
      .sort((a, b) => new Date(a.created) - new Date(b.created));
    const daily = new Map();
    const add = (date, amount) => {
      const key = dayKey(date), record = daily.get(key) || { date, amount: 0 };
      record.amount += amount;
      daily.set(key, record);
    };

    for (let index = 1; index < ordered.length; index++) {
      const beforeReport = ordered[index - 1], report = ordered[index];
      const date = new Date(report.created);
      if (report.usageFromPrevious && Object.prototype.hasOwnProperty.call(report.usageFromPrevious, product.id)) {
        const recordedUsage = report.usageFromPrevious[product.id];
        if (isNonnegativeNumber(recordedUsage)) {
          add(date, Number(recordedUsage));
          continue;
        }
      }
      const before = productTotal(beforeReport, product.id), after = productTotal(report, product.id);
      if (before === null || after === null || after >= before) continue;
      const elapsed = Math.max(1, Math.round((date - new Date(beforeReport.created)) / 86400000));
      const perDay = (before - after) / elapsed;
      for (let day = 0; day < elapsed; day++) {
        const sampleDate = new Date(new Date(beforeReport.created).getFullYear(), new Date(beforeReport.created).getMonth(), new Date(beforeReport.created).getDate() + day + 1);
        add(sampleDate, perDay);
      }
    }

    const days = [...daily.values()].filter(item => item.amount >= 0).sort((a, b) => a.date - b.date);
    const total = days.reduce((sum, item) => sum + item.amount, 0);
    const weekdays = Array.from({ length: 7 }, () => ({ amount: 0, days: 0 }));
    days.forEach(item => {
      const bucket = weekdays[item.date.getDay()];
      bucket.amount += item.amount;
      bucket.days++;
    });
    const average = days.length ? total / days.length : 0;
    return {
      days,
      average,
      weekdayAverages: weekdays.map(item => item.days ? item.amount / item.days : average),
      count: days.length
    };
  }

  function forecastUsage(history, planningDays, asOfDate) {
    let total = 0;
    for (let offset = 1; offset <= planningDays; offset++) {
      const date = new Date(asOfDate.getFullYear(), asOfDate.getMonth(), asOfDate.getDate() + offset);
      total += history.weekdayAverages[date.getDay()] ?? history.average;
    }
    return total;
  }

  function findPrice(product, priceRows) {
    const key = `${String(product.type).toLowerCase()}|${String(product.name).trim().toLowerCase()}|${String(product.unit).toLowerCase()}`;
    return priceRows.find(row => `${String(row.category).toLowerCase()}|${String(row.product).trim().toLowerCase()}|${String(row.unit).toLowerCase()}` === key) || null;
  }

  function buildReport({ products = [], reports = [], priceRows = [], planningDays, asOfDate = new Date() }) {
    if (![3, 7, 14].includes(Number(planningDays))) {
      return { ok: false, errorCode: 'invalid_planning_period', message: 'Choose a planning period of 3, 7, or 14 days.' };
    }
    if (!Array.isArray(products)) {
      return { ok: false, errorCode: 'invalid_inventory_data', message: 'Current inventory data is not in a usable format. Review the saved product records before generating a restock estimate.' };
    }
    if (products.length === 0) {
      return { ok: false, errorCode: 'no_inventory', message: 'No inventory is available. Add products or load inventory before generating a restock recommendation.' };
    }
    if (!Array.isArray(reports) || !Array.isArray(priceRows)) {
      return { ok: false, errorCode: 'invalid_saved_data', message: 'Saved snapshots or sample prices are not in a usable format. Review the saved data before generating a restock estimate.' };
    }

    const days = Number(planningDays);
    const date = asOfDate instanceof Date ? asOfDate : new Date(asOfDate);
    const rows = [];
    let pricedTotal = 0, pricedItems = 0, unpricedItems = 0, unestimatedItems = 0, invalidInventoryItems = 0, validInventoryItems = 0, productsWithUsageHistory = 0;
    for (const product of products) {
      const identityValid = product && ['id', 'name', 'type', 'unit'].every(key => typeof product[key] === 'string' && product[key].trim() !== '');
      const current = currentTotal(product);
      if (!identityValid || current === null || !isNonnegativeNumber(product.totalMinimum)) {
        invalidInventoryItems++;
        continue;
      }
      validInventoryItems++;
      const history = usageHistory(product, reports);
      if (!history.count) {
        unestimatedItems++;
        continue;
      }
      productsWithUsageHistory++;
      const projectedUsage = forecastUsage(history, days, date);
      const minimum = Number(product.totalMinimum);
      const target = Math.max(minimum, projectedUsage);
      const price = findPrice(product, priceRows);
      const multiple = Math.max(0.01, Number(price?.orderMultiple) || 1);
      const rawOrder = Math.max(0, target - current);
      const order = rawOrder ? Math.ceil((rawOrder - 1e-9) / multiple) * multiple : 0;
      const daysOnHand = history.average ? current / history.average : null;
      if (![projectedUsage, target, order, current, history.average].every(Number.isFinite) || (daysOnHand !== null && !Number.isFinite(daysOnHand))) {
        invalidInventoryItems++;
        validInventoryItems--;
        productsWithUsageHistory--;
        continue;
      }
      if (!order) continue;
      const rawUnitPrice = price ? Number(price.unitPrice) : null;
      const unitPrice = rawUnitPrice !== null && Number.isFinite(rawUnitPrice) && rawUnitPrice >= 0 ? rawUnitPrice : null;
      const rawLineCost = unitPrice === null ? null : order * unitPrice;
      const lineCost = rawLineCost !== null && Number.isFinite(rawLineCost) ? round(rawLineCost) : null;
      if (lineCost === null) unpricedItems++;
      else { pricedTotal += lineCost; pricedItems++; }
      rows.push({
        productId: product.id,
        product: product.name,
        type: product.type,
        unit: product.unit,
        current: round(current),
        projectedUsage: round(projectedUsage),
        averageUsePerDay: history.count ? round(history.average) : null,
        daysOnHand: daysOnHand === null ? null : round(daysOnHand),
        target: round(target),
        orderQuantity: round(order),
        unitPrice: unitPrice === null || !Number.isFinite(unitPrice) ? null : round(unitPrice),
        lineCost,
        usageDays: history.count
      });
    }

    if (!validInventoryItems) {
      return {
        ok: false,
        errorCode: 'invalid_inventory_data',
        message: 'No product has complete, valid current counts and minimums. Correct the saved inventory before generating a restock estimate.'
      };
    }

    if (!productsWithUsageHistory) {
      return {
        ok: false,
        errorCode: 'no_usage_history',
        message: 'No saved snapshots provide usable usage history. Save at least two snapshots that include the products before generating a restock estimate.'
      };
    }

    rows.sort((a, b) => a.type.localeCompare(b.type) || a.product.localeCompare(b.product));
    const warnings = [];
    if (invalidInventoryItems) warnings.push(`${invalidInventoryItems} product${invalidInventoryItems === 1 ? ' has' : 's have'} missing or invalid current counts or minimums and were omitted from the restock suggestions.`);
    if (unestimatedItems) warnings.push(`${unestimatedItems} product${unestimatedItems === 1 ? ' has' : 's have'} no usable usage history and were omitted from the restock suggestions.`);
    if (unpricedItems) warnings.push(`${unpricedItems} suggested item${unpricedItems === 1 ? ' has' : 's have'} no matching sample price; the overall total is incomplete.`);
    const total = round(pricedTotal);
    return {
      ok: true,
      planningDays: days,
      currency: 'USD',
      suggestedItemCount: rows.length,
      pricedItemCount: pricedItems,
      unpricedItemCount: unpricedItems,
      unestimatedItemCount: unestimatedItems,
      invalidInventoryItemCount: invalidInventoryItems,
      estimatedTotal: unpricedItems || unestimatedItems || invalidInventoryItems ? null : total,
      pricedSubtotal: total,
      items: rows,
      warnings
    };
  }

  return { buildReport, usageHistory };
});
