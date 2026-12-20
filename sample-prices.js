(() => {
  function round(value) { return Math.round(value * 100) / 100; }
  function priceFor([type, name, unit], index) {
    const lower = name.toLowerCase();
    if (type === 'Beer') return round(20 + (index % 9) * 1.85);
    if (type === 'Spirits') {
      if (lower.includes('well ')) return round(8.5 + (index % 3) * 1.25);
      if (lower.includes('macallan')) return 78;
      if (lower.includes('whistlepig')) return 54;
      if (lower.includes('redbreast')) return 49;
      if (lower.includes('glenlivet')) return 43;
      if (lower.includes('patrón') || lower.includes('don julio') || lower.includes('casamigos')) return 37;
      if (lower.includes('hennessy')) return 41;
      return round(17 + (index % 11) * 1.9);
    }
    if (type === 'Wine') return round(10 + (index % 7) * 1.7);
    if (type === 'Mixers') return unit === 'cases' ? round(13 + (index % 7) * 1.8) : round(4.25 + (index % 6) * 1.1);
    if (type === 'Supplies') return round(24 + (index % 7) * 3.25);
    return round(12 + (index % 8) * 1.5);
  }
  function buildRows(catalog) {
    return catalog.map((item, index) => ({
      sku: `SAMP-${String(index + 1).padStart(4, '0')}`,
      category: item[0],
      product: item[1],
      unit: item[2],
      unitPrice: priceFor(item, index),
      orderMultiple: 1,
      priceBasis: `per ${item[2].replace(/s$/, '')}`,
      source: 'Illustrative sample estimate; not a supplier quote'
    }));
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = buildRows;
  if (typeof window !== 'undefined' && Array.isArray(window.barInventorySampleCatalog)) {
    window.samplePriceRows = buildRows(window.barInventorySampleCatalog);
    window.samplePriceLookup = new Map(window.samplePriceRows.map(row => [`${row.category.toLowerCase()}|${row.product.trim().toLowerCase()}|${row.unit.toLowerCase()}`, row]));
  }
})();
