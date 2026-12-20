(() => {
  const oneDay = 24 * 60 * 60 * 1000;
  function round(value) { return Math.round(value * 100) / 100; }
  function dateLabel(value, options = { weekday: 'short', month: 'short', day: 'numeric' }) {
    return new Date(value).toLocaleDateString(undefined, options);
  }
  function isNonnegativeNumber(value) {
    return value !== null && value !== undefined && String(value).trim() !== '' && Number.isFinite(Number(value)) && Number(value) >= 0;
  }
  function productSnapshotTotal(snapshot, productId) {
    if (!Array.isArray(snapshot?.products)) return null;
    const product = snapshot.products.find(item => item?.id === productId);
    if (!product || !Array.isArray(product.locations) || !product.locations.length) return null;
    if (product.locations.some(place => !place || !isNonnegativeNumber(place.current))) return null;
    const total = product.locations.reduce((sum, place) => sum + Number(place.current), 0);
    return Number.isFinite(total) ? total : null;
  }

  window.renderUsageTrends = function () {
    const savedReports = Array.isArray(reports) ? reports.filter(report => report && Array.isArray(report.products)) : [];
    const knownProducts = (Array.isArray(products) ? products : []).filter(product => product && savedReports.some(report => report.products.some(item => item?.id === product.id)));
    const select = $('trend-product');
    const previous = select.value;
    const sorted = [...knownProducts].sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name));
    select.innerHTML = sorted.map(product => `<option value="${esc(product.id)}">${esc(product.type)} · ${esc(product.name)}</option>`).join('');
    if (!sorted.length) {
      $('trend-empty').classList.remove('hidden');
      $('trend-results').classList.add('hidden');
      $('trend-empty').innerHTML = '<strong>Not enough snapshot history yet.</strong>Save snapshots over time to see estimated depletion.';
      return;
    }
    const selectedId = sorted.some(product => product.id === previous) ? previous : sorted[0].id;
    select.value = selectedId;
    const product = sorted.find(item => item.id === selectedId);
    const snapshots = reports
      .filter(report => report.products.some(item => item?.id === product.id) && Number.isFinite(new Date(report.created).getTime()))
      .sort((a, b) => new Date(a.created) - new Date(b.created));
    const intervals = [];
    let invalidCountIntervals = 0;
    for (let index = 1; index < snapshots.length; index++) {
      const previousSnapshot = snapshots[index - 1], currentSnapshot = snapshots[index];
      const elapsedDays = Math.max(0.01, (new Date(currentSnapshot.created) - new Date(previousSnapshot.created)) / oneDay);
      const days = currentSnapshot.usageFromPrevious && currentSnapshot.period ? elapsedDays : Math.max(1, Math.round(elapsedDays));
      const before = productSnapshotTotal(previousSnapshot, product.id), after = productSnapshotTotal(currentSnapshot, product.id);
      if (before === null || after === null) {
        invalidCountIntervals++;
        continue;
      }
      const hasRecordedUsage = currentSnapshot.usageFromPrevious && Object.prototype.hasOwnProperty.call(currentSnapshot.usageFromPrevious, product.id);
      const recordedUsage = hasRecordedUsage ? currentSnapshot.usageFromPrevious[product.id] : null;
      const recorded = hasRecordedUsage && isNonnegativeNumber(recordedUsage);
      const depletion = recorded ? Number(recordedUsage) : Math.max(0, round(before - after));
      if (!Number.isFinite(depletion)) {
        invalidCountIntervals++;
        continue;
      }
      intervals.push({ date: currentSnapshot.created, period: currentSnapshot.period, days, before, after, depletion: round(depletion), increased: !recorded && after > before });
    }
    if (!intervals.length) {
      $('trend-empty').classList.remove('hidden');
      $('trend-results').classList.add('hidden');
      $('trend-empty').innerHTML = `<strong>Not enough usable snapshot history yet.</strong>Save at least two snapshots with valid counts for this product to estimate depletion.${invalidCountIntervals ? ` ${invalidCountIntervals} interval${invalidCountIntervals === 1 ? ' was' : 's were'} skipped because counts were missing or invalid.` : ''}`;
      return;
    }
    $('trend-empty').classList.add('hidden');
    $('trend-results').classList.remove('hidden');
    const totalDays = intervals.reduce((sum, interval) => sum + interval.days, 0);
    const totalDepletion = intervals.reduce((sum, interval) => sum + interval.depletion, 0);
    $('trend-average').textContent = `${round(totalDepletion / totalDays)} ${product.unit} / day`;
    $('trend-range').textContent = `${dateLabel(snapshots[0].created, { month: 'short', day: 'numeric' })} – ${dateLabel(snapshots.at(-1).created, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    $('trend-intervals').textContent = `${intervals.length} intervals`;
    $('trend-chart-title').textContent = `Estimated daily depletion · ${product.name}`;
    const latest = intervals.slice(-14);
    const maxRate = Math.max(0.01, ...latest.map(interval => interval.depletion / interval.days));
    $('trend-chart').innerHTML = latest.map(interval => {
      const rate = interval.depletion / interval.days, width = rate ? Math.max(2, rate / maxRate * 100) : 0;
      return `<div class="trend-bar-row"><span>${dateLabel(interval.date)}${interval.period?` · ${esc(interval.period)}`:''}</span><div class="trend-bar-track" aria-label="Estimated depletion"><div class="trend-bar" style="width:${width}%"></div></div><strong>${interval.increased ? 'Stock rose' : `${round(rate)} ${esc(product.unit)}`}</strong></div>`;
    }).join('');
    $('trend-rows').innerHTML = intervals.slice().reverse().map(interval => `<tr><td>${dateLabel(interval.date, { year: 'numeric', month: 'short', day: 'numeric' })}${interval.period?` · ${esc(interval.period)}`:''}</td><td class="count ${interval.increased ? 'trend-up' : ''}">${interval.increased ? `Stock increased by ${round(interval.after - interval.before)} ${esc(product.unit)}` : `${interval.depletion} ${esc(product.unit)}`}</td><td>${round(interval.days)}</td><td class="count">${interval.increased ? 'Unavailable' : `${round(interval.depletion / interval.days)} ${esc(product.unit)}`}</td></tr>`).join('');
    const increases = intervals.filter(interval => interval.increased).length;
    $('trend-interval-note').textContent = `Estimated depletion is the net decrease between snapshots. ${increases ? `${increases} interval${increases === 1 ? '' : 's'} showed a stock increase, so those periods cannot be interpreted as usage.` : 'Snapshot changes may still include inventory events other than usage.'}${invalidCountIntervals ? ` ${invalidCountIntervals} interval${invalidCountIntervals === 1 ? ' was' : 's were'} skipped because counts were missing or invalid.` : ''}`;
  };

  function openTrendsPage() {
    $('current-view').classList.add('hidden');
    $('history-view').classList.add('hidden');
    $('trends-view').classList.remove('hidden');
    $('current-tab').classList.remove('active');
    $('history-tab').classList.remove('active');
    $('trends-tab').classList.add('active');
    $('snapshot-card').classList.add('hidden');
    window.renderUsageTrends();
  }
  $('trends-tab').onclick = () => window.switchPage('trends');
  $('current-tab').onclick = () => window.switchPage('current');
  $('history-tab').onclick = () => window.switchPage('history');
  $('trend-product').onchange = window.renderUsageTrends;
  renderOverview();
  renderHistory();
})();
