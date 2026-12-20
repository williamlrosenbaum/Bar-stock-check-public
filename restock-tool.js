(() => {
  const $ = id => document.getElementById(id);
  const money = value => new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' }).format(value);
  let hasGenerated = false;

  function generate() {
    const result = window.RestockEngine.buildReport({
      products,
      reports,
      priceRows: window.samplePriceRows || [],
      planningDays: Number($('restock-window').value)
    });
    if (!result.ok) {
      $('restock-table-wrap').classList.add('hidden');
      $('restock-empty').classList.remove('hidden');
      const canOpenInventory = ['no_inventory', 'no_usage_history', 'invalid_inventory_data', 'invalid_saved_data'].includes(result.errorCode);
      $('restock-empty').innerHTML = `<strong>Restock report unavailable.</strong><p>${esc(result.message)}</p>${canOpenInventory ? '<button id="open-inventory-from-restock" class="secondary" type="button">Open current inventory</button>' : ''}`;
      if (canOpenInventory) {
        $('open-inventory-from-restock').onclick = () => window.switchPage('current');
      }
      $('restock-summary').innerHTML = '<span>Unable to generate a recommendation.</span><strong>No estimate</strong>';
      $('restock-note').textContent = result.message;
      hasGenerated = true;
      return;
    }

    $('restock-body').innerHTML = result.items.map(item => `<tr><td>${esc(item.product)}<br><span class="hint">${esc(item.type)}</span></td><td class="count">${item.current} ${esc(item.unit)}</td><td class="count">${item.projectedUsage} ${esc(item.unit)} projected<br><span class="hint">${item.averageUsePerDay === null ? 'Daily rate unavailable' : `${item.averageUsePerDay} ${esc(item.unit)} / day`}</span></td><td class="count">${item.daysOnHand === null ? '—' : `${item.daysOnHand} days`}</td><td class="count">${item.target} ${esc(item.unit)}</td><td class="count"><strong>${item.orderQuantity} ${esc(item.unit)}</strong></td><td class="count">${item.unitPrice === null ? '<span class="restock-unavailable">Price unavailable</span>' : money(item.unitPrice)}</td><td class="count restock-cost">${item.lineCost === null ? '<span class="restock-unavailable">Unavailable</span>' : money(item.lineCost)}</td></tr>`).join('');
    $('restock-table-wrap').classList.toggle('hidden', result.items.length === 0);
    $('restock-empty').classList.toggle('hidden', result.items.length > 0);
    const invalidCount = result.invalidInventoryItemCount || 0;
    const missingHistoryCount = result.unestimatedItemCount || 0;
    const omittedCount = invalidCount + missingHistoryCount;
    $('restock-empty').innerHTML = omittedCount
      ? `<strong>Restock estimate is incomplete.</strong>${invalidCount ? `${invalidCount} product${invalidCount === 1 ? ' has' : 's have'} missing or invalid current counts. ` : ''}${missingHistoryCount ? `${missingHistoryCount} product${missingHistoryCount === 1 ? ' needs' : 's need'} more saved usage history. ` : ''}Correct the counts or save more snapshots before relying on the full recommendation.`
      : products.length
        ? '<strong>No products need a suggested order.</strong>Current inventory meets the selected target for this planning window.'
        : '<strong>No inventory available.</strong>Add products or load the testing inventory before generating a restock report.';
    const totalText = result.estimatedTotal === null
      ? result.suggestedItemCount
        ? `Partial estimate: ${money(result.pricedSubtotal)} · total incomplete`
        : 'No complete estimate'
      : `Estimated total: ${money(result.estimatedTotal)}`;
    $('restock-summary').innerHTML = `<span>${result.suggestedItemCount} product${result.suggestedItemCount === 1 ? '' : 's'} suggested · ${result.pricedItemCount} priced${result.unpricedItemCount ? ` · ${result.unpricedItemCount} missing price` : ''}${missingHistoryCount ? ` · ${missingHistoryCount} missing usage history` : ''}${invalidCount ? ` · ${invalidCount} invalid inventory record${invalidCount === 1 ? '' : 's'}` : ''}</span><strong>${totalText}</strong>`;
    $('restock-note').textContent = `Target quantity is the greater of the configured minimum or estimated use over the next ${result.planningDays} days. The minimum is not added a second time to forecast demand. Order quantities are rounded up to the price list’s order multiple. ${result.warnings.join(' ')} Sample prices are illustrative estimates and are not supplier quotes.`;
    hasGenerated = true;
  }

  window.renderRestockTool = function () {
    if (hasGenerated) generate();
  };
  $('generate-restock').onclick = generate;
  $('restock-window').onchange = () => { if (hasGenerated) generate(); };
  $('restock-tab').onclick = () => window.switchPage('restock');
})();
