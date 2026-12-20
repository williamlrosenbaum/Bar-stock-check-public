// App shell: sidebar page navigation, the dashboard, and the hideable agent panel.
// Loaded last. It reads the app's own globals (products, reports, LOC and helpers from index.html)
// and never writes data.
(() => {
  const $ = id => document.getElementById(id);
  const shell = $('app-shell');
  const appProducts = () => (typeof products !== 'undefined' && Array.isArray(products) ? products : []);
  const appReports = () => (typeof reports !== 'undefined' && Array.isArray(reports) ? reports : []);
  const escape = value => { const el = document.createElement('div'); el.textContent = String(value ?? ''); return el.innerHTML; };
  const num = value => Number(Number(value).toFixed(2)).toLocaleString();

  // ---------- Pages ----------
  const PAGES = {
    dashboard: { view: 'dashboard-view', tab: 'dashboard-tab', title: 'Dashboard', sub: 'Stock health across all five locations at a glance.' },
    current: { view: 'current-view', tab: 'current-tab', title: 'Inventory', sub: 'Every product with its counts by location. Add products, take a count or save a snapshot.' },
    low: { view: 'low-view', tab: 'low-tab', title: 'Low stock', sub: 'Bar locations below their minimum, checked against back stock.' },
    sheets: { view: 'sheets-view', tab: 'sheets-tab', title: 'Count sheets', sub: 'Print one worksheet per location, count on paper, then upload the workbook.' },
    history: { view: 'history-view', tab: 'history-tab', title: 'Snapshots', sub: 'Saved point-in-time records of every product at every location.' },
    sales: { view: 'sales-view', tab: 'sales-tab', title: 'Sales import', sub: 'Nightly sales usage from receipts, in one standard format.' },
    trends: { view: 'trends-view', tab: 'trends-tab', title: 'Usage & leakage', sub: 'Usage from physical counts compared with usage from sales, to find unaccounted use.' },
    restock: { view: 'restock-view', tab: 'restock-tab', title: 'Restock', sub: 'Suggested order quantities and a cost estimate. Nothing is ordered.' },
    data: { view: 'data-view', tab: 'data-tab', title: 'Data & testing', sub: 'Sample data, clearing data, and where everything is stored.' },
    users: { view: 'users-view', tab: 'users-tab', title: 'Users', sub: 'Accounts that can sign in. Only the owner sees this page.' }
  };
  const ALIASES = { low_stock: 'low', inventory: 'current', snapshots: 'history', count_sheets: 'sheets', leakage: 'trends', sales_import: 'sales' };
  const PAGE_KEY = 'barstock-active-page';
  let activePage = 'dashboard', restockOpened = false;

  window.switchPage = function (requested) {
    let page = PAGES[requested] ? requested : (ALIASES[requested] || 'dashboard');
    // Pages the signed-in account may not use (set by session.js) fall back to the dashboard.
    if (window.BarStockBlockedPages?.has(page)) page = 'dashboard';
    activePage = page;
    Object.entries(PAGES).forEach(([key, meta]) => {
      $(meta.view)?.classList.toggle('hidden', key !== page);
      const tab = $(meta.tab);
      if (tab) { tab.classList.toggle('active', key === page); tab.setAttribute('aria-current', key === page ? 'page' : 'false'); }
    });
    $('page-title').textContent = PAGES[page].title;
    $('page-subtitle').textContent = PAGES[page].sub;
    document.title = `${PAGES[page].title} · Bar Stock Check`;
    $('snapshot-card')?.classList.add('hidden');
    $('history-list-card')?.classList.remove('hidden');
    if (page === 'dashboard') { renderDashboard(); renderEscalations(); }
    if (page === 'low' && typeof renderReport === 'function') renderReport();
    if (page === 'trends' && window.renderUsageTrends) window.renderUsageTrends();
    if (page === 'sales') window.BarStockSales?.renderSalesPage();
    if (page === 'restock') {
      if (!restockOpened && appProducts().length) { restockOpened = true; $('generate-restock')?.click(); }
      else if (window.renderRestockTool) window.renderRestockTool();
    }
    $('page')?.closest('.app-main')?.scrollTo?.({ top: 0 });
    try { localStorage.setItem(PAGE_KEY, page); } catch {}
    closeNav();
  };

  Object.entries(PAGES).forEach(([key, meta]) => { const tab = $(meta.tab); if (tab) tab.onclick = () => window.switchPage(key); });
  document.addEventListener('click', event => {
    const go = event.target.closest('[data-go]');
    if (go) window.switchPage(go.dataset.go);
  });
  $('quick-take-inventory').onclick = () => $('take-inventory')?.click();
  const reportButton = $('generate-report');
  if (reportButton) reportButton.textContent = 'Refresh report';

  // ---------- Mobile navigation drawer ----------
  const scrim = $('scrim');
  const narrow = () => window.matchMedia('(max-width: 1180px)').matches;
  const phone = () => window.matchMedia('(max-width: 820px)').matches;
  function syncScrim() { scrim.hidden = !(shell.classList.contains('nav-open') || (narrow() && !shell.classList.contains('agent-hidden'))); }
  function closeNav() { shell.classList.remove('nav-open'); $('sidebar-toggle')?.setAttribute('aria-expanded', 'false'); syncScrim(); }
  $('sidebar-toggle').onclick = () => { const open = !shell.classList.contains('nav-open'); shell.classList.toggle('nav-open', open); $('sidebar-toggle').setAttribute('aria-expanded', String(open)); syncScrim(); };
  scrim.onclick = () => { if (shell.classList.contains('nav-open')) closeNav(); else setAgentVisible(false); };

  // ---------- Agent panel ----------
  const PANEL_KEY = 'barstock-agent-panel';
  let panelPrefs = {};
  try { panelPrefs = JSON.parse(localStorage.getItem(PANEL_KEY) || '{}') || {}; } catch {}
  const savePrefs = () => { try { localStorage.setItem(PANEL_KEY, JSON.stringify(panelPrefs)); } catch {} };
  function setAgentVisible(visible, { remember = true, focus = false } = {}) {
    shell.classList.toggle('agent-hidden', !visible);
    $('agent-toggle').setAttribute('aria-expanded', String(visible));
    if (remember && !narrow()) { panelPrefs.hidden = !visible; savePrefs(); }
    syncScrim();
    if (visible && focus) $('location-chat-input')?.focus();
  }
  const isVisible = () => !shell.classList.contains('agent-hidden');
  $('agent-toggle').onclick = () => setAgentVisible(!isVisible(), { focus: true });
  $('agent-close').onclick = () => setAgentVisible(false);
  document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === '.') { event.preventDefault(); setAgentVisible(!isVisible(), { focus: true }); }
    if (event.key === 'Escape' && !document.querySelector('dialog[open]')) {
      if (shell.classList.contains('nav-open')) closeNav();
      else if (narrow() && isVisible()) setAgentVisible(false);
    }
  });
  if (panelPrefs.width) shell.style.setProperty('--agent-w', `${panelPrefs.width}px`);
  setAgentVisible(narrow() ? false : !panelPrefs.hidden, { remember: false });
  window.addEventListener('resize', syncScrim);

  // Drag the left edge of the panel to resize it.
  const handle = $('agent-resize');
  const setWidth = width => {
    const clamped = Math.round(Math.min(Math.max(width, 320), Math.min(680, window.innerWidth - 560)));
    shell.style.setProperty('--agent-w', `${clamped}px`);
    panelPrefs.width = clamped;
  };
  handle.addEventListener('pointerdown', event => {
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('dragging');
    const move = e => setWidth(window.innerWidth - e.clientX);
    const up = () => { handle.classList.remove('dragging'); handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', up); savePrefs(); };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
  });
  handle.addEventListener('keydown', event => {
    const current = parseInt(getComputedStyle(shell).getPropertyValue('--agent-w'), 10) || 400;
    if (event.key === 'ArrowLeft') { setWidth(current + 24); savePrefs(); }
    if (event.key === 'ArrowRight') { setWidth(current - 24); savePrefs(); }
  });

  // ---------- Dashboard ----------
  const serviceLocations = () => (typeof LOC !== 'undefined' ? LOC.filter(place => place.kind === 'service') : []);
  function lowRows() {
    try { return typeof reportRows === 'function' ? reportRows(appProducts()) : []; } catch { return []; }
  }
  function kpi({ value, unit, label, tone, go }) {
    return `<button type="button" class="kpi is-${tone}" data-go="${go}"><span class="kpi-value">${value}</span><span class="kpi-unit">${unit}</span><span class="kpi-label"><span class="dot ${tone}"></span>${label}</span></button>`;
  }
  function renderDashboard() {
    if (!$('dashboard-view')) return;
    const list = appProducts(), snaps = appReports(), rows = lowRows();
    const urgent = rows.filter(row => row.urgent).length;
    const restock = rows.filter(row => row.action === 'Bar needs restock').length;
    const totalLow = list.filter(product => { try { return sum(product) < Number(product.totalMinimum); } catch { return false; } }).length;
    const noBack = list.filter(product => { try { return back(product) <= 0; } catch { return false; } }).length;

    // Sidebar badge on Low stock
    const badge = $('low-count');
    if (badge) { badge.textContent = rows.length; badge.classList.toggle('hidden', !rows.length); }

    $('dash-kpis').innerHTML = [
      kpi({ value: urgent, unit: urgent === 1 ? 'location' : 'locations', label: 'Urgent', tone: urgent ? 'urgent' : 'good', go: 'low' }),
      kpi({ value: restock, unit: 'bar refills from back stock', label: 'Needs restock', tone: restock ? 'low' : 'good', go: 'low' }),
      kpi({ value: totalLow, unit: totalLow === 1 ? 'product' : 'products', label: 'Total below minimum', tone: totalLow ? 'urgent' : 'good', go: 'current' }),
      kpi({ value: noBack, unit: noBack === 1 ? 'product' : 'products', label: 'No back stock', tone: noBack ? 'low' : 'good', go: 'current' })
    ].join('');

    const latest = snaps[0]?.created;
    const categories = new Set(list.map(product => product.type)).size;
    $('dash-summary').innerHTML = [
      ['Products tracked', list.length],
      ['Categories', categories],
      ['Snapshots saved', snaps.length],
      ['Last snapshot', latest ? new Date(latest).toLocaleDateString([], { month: 'short', day: 'numeric' }) : 'None yet']
    ].map(([label, value]) => `<div class="summary-item"><span>${label}</span><strong>${escape(value)}</strong></div>`).join('');

    // Service level by bar
    const bars = serviceLocations().map(place => {
      let ok = 0, low = 0, urgentCount = 0;
      list.forEach(product => {
        const spot = product.locations?.find(item => item.id === place.id);
        if (!spot) return;
        if (spot.current <= spot.urgent) urgentCount++;
        else if (spot.current < spot.minimum) low++;
        else ok++;
      });
      const total = ok + low + urgentCount;
      return { name: place.name, ok, low, urgent: urgentCount, total, pct: total ? ok / total : 1 };
    });
    const slots = bars.reduce((a, bar) => a + bar.total, 0), okSlots = bars.reduce((a, bar) => a + bar.ok, 0);
    if (!list.length) $('dash-service').innerHTML = '<div class="dash-empty"><strong>No products yet.</strong>Add products or load sample data from Data &amp; testing.</div>';
    else {
      const pct = slots ? Math.round(okSlots / slots * 100) : 100, r = 40, c = 2 * Math.PI * r;
      const tone = pct >= 85 ? 'var(--good)' : pct >= 65 ? 'var(--low)' : 'var(--urgent)';
      $('dash-service').innerHTML = `<div class="donut-wrap"><div class="donut" role="img" aria-label="${pct}% of bar product slots at or above minimum"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="${r}" fill="none" stroke="#edf1f3" stroke-width="12"/><circle cx="50" cy="50" r="${r}" fill="none" stroke="${tone}" stroke-width="12" stroke-linecap="round" stroke-dasharray="${(c * pct / 100).toFixed(1)} ${c.toFixed(1)}"/></svg><b>${pct}%</b></div><p><strong>${okSlots} of ${slots} bar slots stocked</strong>A slot is one product at one bar. ${slots - okSlots} are below minimum.</p></div><div class="meter-list">${bars.map(bar => {
        const p = Math.round(bar.pct * 100), cls = p >= 85 ? 'good' : p >= 65 ? 'low' : 'urgent';
        return `<div class="meter-row" title="${escape(bar.name)}: ${bar.ok} adequate, ${bar.low} low, ${bar.urgent} urgent"><strong>${escape(bar.name)}</strong><div class="meter-track"><div class="meter-fill ${cls}" style="width:${p}%"></div></div><span class="meter-value">${p}% · ${bar.low + bar.urgent} short</span></div>`;
      }).join('')}</div>`;
    }

    // Needs attention
    const sorted = [...rows].sort((a, b) => Number(b.urgent) - Number(a.urgent) || (a.current / (a.minimum || 1)) - (b.current / (b.minimum || 1)));
    $('dash-attention-sub').textContent = rows.length ? `${rows.length} bar location${rows.length === 1 ? '' : 's'} below minimum, most urgent first.` : 'Bar locations below minimum, most urgent first.';
    $('dash-attention').innerHTML = !list.length
      ? '<div class="dash-empty"><strong>Nothing to check yet.</strong>Add or load products first.</div>'
      : !rows.length
        ? '<div class="dash-empty"><strong>All bars are stocked.</strong>Every service location meets its minimum.</div>'
        : `<div class="table-wrap"><table class="attention-table"><thead><tr><th>Product</th><th>Bar</th><th>On hand / min</th><th>Status</th></tr></thead><tbody>${sorted.slice(0, 6).map(row => {
          return `<tr title="${escape(row.action)}"><td>${escape(row.product)}</td><td>${escape(row.location)}</td><td class="count"><span class="${row.urgent ? 'urgent-number' : 'low-number'}">${num(row.current)}</span> / ${num(row.minimum)} ${escape(row.unit)}</td><td><span class="status ${row.urgent ? 'urgent' : 'low'}">${row.urgent ? 'Urgent' : 'Low'}</span></td></tr>`;
        }).join('')}</tbody></table></div>`;

    // Fastest moving
    let movers = [];
    if (window.RestockEngine && snaps.length > 1) {
      movers = list.map(product => {
        try { const h = window.RestockEngine.usageHistory(product, snaps); return { product, avg: h.count ? h.average : 0 }; } catch { return { product, avg: 0 }; }
      }).filter(item => item.avg > 0).sort((a, b) => b.avg - a.avg).slice(0, 6);
    }
    if (!movers.length) $('dash-movers').innerHTML = '<div class="dash-empty"><strong>Not enough history yet.</strong>Save at least two snapshots to estimate usage.</div>';
    else {
      const max = movers[0].avg;
      $('dash-movers').innerHTML = `<div class="meter-list">${movers.map(item => `<div class="meter-row" title="${escape(item.product.name)}: about ${num(item.avg)} ${escape(item.product.unit)} per day"><strong>${escape(item.product.name)}</strong><div class="meter-track"><div class="meter-fill" style="width:${Math.max(4, item.avg / max * 100).toFixed(1)}%"></div></div><span class="meter-value">${num(item.avg)} ${escape(item.product.unit)}/day</span></div>`).join('')}</div>`;
    }

    // 7-day restock estimate
    let restockHtml = '<div class="dash-empty"><strong>No estimate yet.</strong>Needs products and at least two snapshots.</div>';
    if (window.RestockEngine && list.length) {
      try {
        const result = window.RestockEngine.buildReport({ products: list, reports: snaps, priceRows: window.samplePriceRows || [], planningDays: 7 });
        if (result.ok) {
          const cost = result.estimatedTotal ?? result.pricedSubtotal;
          restockHtml = `<div class="big-number">$${Number(cost || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</div><p class="big-caption">${result.suggestedItemCount} item${result.suggestedItemCount === 1 ? '' : 's'} to order${result.estimatedTotal === null ? ' · total incomplete, some items unpriced' : ''}</p><button class="primary compact" type="button" data-go="restock">Open restock</button>`;
        } else restockHtml = `<div class="dash-empty">${escape(result.message || 'No estimate available.')}</div>`;
      } catch {}
    }
    $('dash-restock').innerHTML = restockHtml;

    // Unaccounted use (sales vs counts)
    const leakBox = $('dash-leak');
    if (leakBox) {
      const leak = window.BarStockSales?.leakage({ days: 30 });
      if (!leak || !leak.ok) leakBox.innerHTML = `<div class="dash-empty"><strong>${leak?.code === 'no_sales_data' ? 'No sales data yet.' : 'Nothing to compare yet.'}</strong>Import or simulate nightly sales usage to estimate unaccounted use.<br><button class="secondary compact" type="button" data-go="sales" style="margin-top:10px">Sales import</button></div>`;
      else {
        const t = leak.totals, money = v => `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
        const top = leak.rows.filter(row => row.status.key === 'investigate' || row.status.key === 'watch').slice(0, 5);
        const share = Math.round(t.unaccountedShare * 1000) / 10;
        leakBox.innerHTML = `<div class="leak-dash"><div><div class="big-number" style="color:${share >= 8 ? 'var(--urgent)' : share >= 3 ? 'var(--low)' : 'var(--good)'}">${money(t.netUnaccountedValue)}</div><p class="big-caption">${share}% of ${money(t.countedValue)} counted use was not matched by sales over ${leak.businessDates} nights.</p><p class="big-caption"><span class="status leak-investigate">${leak.counts.investigate} investigate</span> <span class="status leak-watch">${leak.counts.watch} watch</span> <span class="status leak-over">${leak.counts.over} sales &gt; counts</span></p></div><div>${top.length ? `<table class="attention-table"><thead><tr><th>Product</th><th>Unaccounted</th><th>Value</th></tr></thead><tbody>${top.map(row => `<tr><td>${escape(row.product)}</td><td class="count">${row.unaccounted} ${escape(row.unit)} <span class="hint">(${Math.round(row.share * 1000) / 10}%)</span></td><td class="count">${row.unaccountedCost === null ? '—' : money(row.unaccountedCost)}</td></tr>`).join('')}</tbody></table>` : '<div class="dash-empty"><strong>No products to check.</strong>Every product is within normal variance.</div>'}</div></div>`;
      }
    }

    // Counts since last snapshot
    const places = typeof LOC !== 'undefined' ? LOC : [];
    const done = places.map(place => { try { return typeof locationTakeComplete === 'function' && list.length ? locationTakeComplete(place.id) : false; } catch { return false; } });
    $('dash-counts').innerHTML = `<div class="big-number" style="color:var(--ink)">${done.filter(Boolean).length}<span style="font-size:1rem;color:var(--muted)"> / ${places.length}</span></div><p class="big-caption">locations counted</p><ul class="count-list">${places.map((place, i) => `<li><span class="dot ${done[i] ? 'good' : 'low'}"></span><span>${escape(place.name)}</span><span>${done[i] ? 'Counted' : 'Pending'}</span></li>`).join('')}</ul>`;
  }
  window.renderDashboard = renderDashboard;

  // Open escalations raised by the agent (Iteration 5 human oversight). Hidden when there are none.
  const CONTACTS = { inventory_manager: 'Inventory manager', general_manager: 'General Manager', manager_on_duty: 'Manager on duty' };
  async function renderEscalations() {
    const card = $('dash-escalations-card'), box = $('dash-escalations');
    if (!card || !box) return;
    let data;
    try { data = await (await fetch('/api/escalations')).json(); } catch { data = null; }
    const list = data?.ok ? data.escalations : [];
    card.classList.toggle('hidden', !list.length);
    if (!list.length) { box.innerHTML = ''; return; }
    box.innerHTML = `<table class="attention-table"><thead><tr><th>#</th><th>When</th><th>For</th><th>Reason</th><th>Summary</th><th></th></tr></thead><tbody>${list.map(item => `<tr><td>${item.id}</td><td>${escape(new Date(item.createdAt).toLocaleString())}</td><td>${escape(CONTACTS[item.contact] || item.contact)}</td><td>${escape(item.reason.replace(/_/g, ' '))}</td><td>${escape(item.summary)}</td><td><button type="button" class="secondary compact" data-resolve="${item.id}">Mark resolved</button></td></tr>`).join('')}</tbody></table>`;
    box.querySelectorAll('[data-resolve]').forEach(button => {
      button.onclick = async () => {
        button.disabled = true;
        try { await fetch(`/api/escalations/${button.dataset.resolve}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); } catch {}
        renderEscalations();
      };
    });
  }
  window.renderEscalations = renderEscalations;

  // Re-render the dashboard and sidebar badges whenever the app re-renders its data.
  let queued = false;
  const refresh = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; renderDashboard(); }); };
  if (typeof renderOverview === 'function') { const original = renderOverview; renderOverview = function () { const out = original.apply(this, arguments); refresh(); return out; }; }
  if (typeof renderHistory === 'function') {
    const original = renderHistory;
    renderHistory = function () { const out = original.apply(this, arguments); const el = $('history-count'); if (el) el.textContent = appReports().length; refresh(); return out; };
  }
  const historyCount = $('history-count');
  if (historyCount) historyCount.textContent = appReports().length;

  // Start on the last page used (dashboard by default).
  let start = 'dashboard';
  try { const saved = localStorage.getItem(PAGE_KEY); if (saved && PAGES[saved]) start = saved; } catch {}
  window.switchPage(start);
  // Data may arrive from the database after first paint; render again once it settles.
  setTimeout(refresh, 300);
  window.addEventListener('load', refresh);
})();
