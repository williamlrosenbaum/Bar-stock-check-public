/*
 * Claude chat provider for Bar Stock Check.
 * Plugs into location-chat.js through window.BarStockChatProvider.
 * The server (POST /api/chat) adds the system prompt and tool list and calls Claude.
 * When Claude asks for a tool, it runs here, in the page, against the same functions the website uses,
 * and the result goes back to Claude. Saving a physical count is gated in this file, not by the model:
 * the full review must have been shown and the user's own latest message must be SAVE.
 * If the agent is off (no API key, no internet), the offline rules-based chat answers instead.
 */
(() => {
  const MAX_STEPS = 40;
  const $ = id => document.getElementById(id);
  const round = value => Math.round(Number(value) * 100) / 100;
  const dayKey = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const validDate = text => /^\d{4}-\d{2}-\d{2}$/.test(text) && dayKey(new Date(`${text}T12:00:00`)) === text;
  const isCount = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const appProducts = () => (typeof products !== 'undefined' && Array.isArray(products) ? products : []);
  const appReports = () => (typeof reports !== 'undefined' && Array.isArray(reports) ? reports : []);
  const appLocations = () => (typeof LOC !== 'undefined' ? LOC : []);

  async function api(method, url, body) {
    const response = await fetch(url, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    if (response.status === 401) { location.replace('/login'); return { ok: false, code: 'login_required', message: 'Your session ended. Sign in again' }; }
    let data;
    try { data = await response.json(); } catch { data = { ok: false, code: 'bad_response' }; }
    return data;
  }

  function create(tools, fallback) {
    const history = [];
    let statusPromise = null;
    let userTurn = 0, lastUserText = '';
    let draft = null; // { location, entries: [{ productId, name, unit, previous, count }], reviewTurn, reviewSignature }

    function status() {
      statusPromise ||= api('GET', '/api/status').then(data => data?.agent || { enabled: false }).catch(() => ({ enabled: false }));
      return statusPromise;
    }
    // Standard = the original constrained agent. Admin = full data access plus approved changes.
    // No login: this is a local demo. The choice is remembered in this browser only.
    const MODE_KEY = 'barstock-agent-mode';
    let mode = 'standard';
    const isAdmin = () => mode === 'admin';

    function renderMode(agent) {
      const card = document.getElementById('location-chat-card');
      const badge = card?.querySelector('.chat-local-badge');
      const note = card?.querySelector('.chat-footnote');
      let group = document.getElementById('agent-mode-toggle');
      if (badge && !group) {
        group = document.createElement('div');
        group.id = 'agent-mode-toggle';
        group.className = 'mode-switch';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', 'Agent mode');
        group.innerHTML = '<button type="button" data-mode="standard">Standard</button><button type="button" data-mode="admin">Admin</button>';
        group.querySelectorAll('button').forEach(item => { item.onclick = () => { if (item.dataset.mode !== mode) switchMode(item.dataset.mode); }; });
        badge.insertAdjacentElement('afterend', group);
      }
      if (group) {
        const why = !agent.enabled
          ? `Admin mode needs the AI agent, which is off${agent.reason ? ` (${agent.reason})` : ''}. Add ANTHROPIC_API_KEY to .env and restart the server.`
          : agent.adminAvailable === undefined
            ? 'This server is running an older version. Stop it and run npm.cmd start again to turn on Admin mode.'
            : !agent.adminAvailable ? (agent.adminReason || 'Admin mode is turned off on this server (BAR_AGENT_ADMIN=off in .env).') : '';
        group.querySelectorAll('button').forEach(item => {
          const active = item.dataset.mode === mode;
          item.classList.toggle('active', active);
          item.setAttribute('aria-pressed', String(active));
          item.disabled = item.dataset.mode === 'admin' ? Boolean(why) : !agent.enabled;
          item.title = item.dataset.mode === 'admin'
            ? (why || 'Admin mode: the agent can also make changes, each after you click Approve.')
            : 'Standard mode: the agent reads and analyzes data and changes nothing except a reviewed count.';
        });
      }
      card?.classList.toggle('agent-admin', agent.enabled && isAdmin());
      if (badge) badge.textContent = agent.enabled ? (isAdmin() ? 'AI agent · Admin mode' : 'AI agent · Standard mode') : 'Offline assistant';
      if (note) note.textContent = !agent.enabled
        ? `AI agent is off${agent.reason ? ` (${agent.reason})` : ''}. The offline assistant answers instead. A physical count is saved only after you review the draft and type SAVE.`
        : isAdmin()
          ? 'Admin mode: the agent can read all data and also change it (edit counts and products, load test data, wipe data). Every change waits for you to Approve, Reject or Request changes. Questions and tool results are sent to the Claude API.'
          : 'Standard mode: the agent reads and analyzes all data, and can make up to 3 small corrections per conversation (one count or one sales figure at a time, using the number you typed) after you click Approve. Guided counts are saved only after the review and SAVE. Unclear or out-of-scope requests are escalated to a manager. Questions and tool results are sent to the Claude API.';
    }

    function addNotice(text) {
      const log = $('location-chat-log');
      const box = document.createElement('div');
      box.className = 'chat-message assistant chat-mode-notice';
      const paragraph = document.createElement('p');
      paragraph.textContent = text;
      box.appendChild(paragraph);
      log.appendChild(box);
      log.scrollTop = log.scrollHeight;
    }

    async function switchMode(next) {
      const agent = await status();
      if (next === 'admin' && !agent.adminAvailable) return;
      if (busy) { addNotice('Wait for the current reply to finish before switching modes.'); return; }
      if (draft) { addNotice(`A draft count for ${draft.location.name} is open. Finish it with SAVE or CANCEL before switching modes.`); return; }
      mode = next;
      try { localStorage.setItem(MODE_KEY, mode); } catch { /* remembered for this page only */ }
      history.length = 0; // a new mode starts a new conversation with its own instructions and tools
      correctionsThisConversation = 0;
      setStatus('ready');
      renderMode(agent);
      addNotice(isAdmin()
        ? 'Switched to Admin mode. New conversation started. I can read all data and also make changes, such as editing counts, loading test data or wiping data. Each change needs your Approve click.'
        : 'Switched to Standard mode. New conversation started. I can read and analyze all data, guide physical counts, and make small corrections (one count or one sales figure at a time) after you click Approve.');
    }

    let busy = false;
    status().then(agent => {
      let saved = null;
      try { saved = localStorage.getItem(MODE_KEY); } catch { /* ignore */ }
      mode = agent.adminAvailable && (saved || agent.defaultMode) === 'admin' ? 'admin' : 'standard';
      renderMode(agent);
      setStatus('ready');
    });

    const signature = () => JSON.stringify(draft.entries.map(entry => [entry.productId, entry.count]));
    const remaining = () => draft.entries.filter(entry => entry.count === null);

    function showReview() {
      const log = $('location-chat-log');
      const box = document.createElement('div');
      box.className = 'chat-message assistant chat-review';
      const lines = [`Review: physical count for ${draft.location.name}. Not saved yet.`,
        ...draft.entries.map((entry, index) => `${index + 1}. ${entry.name}: ${entry.count} ${entry.unit} (previously recorded ${entry.previous ?? 'unknown'})`),
        'Type SAVE to record these counts, or CANCEL to discard them.'];
      for (const line of lines) {
        const paragraph = document.createElement('p');
        paragraph.textContent = line;
        box.appendChild(paragraph);
      }
      log.appendChild(box);
      log.scrollTop = log.scrollHeight;
    }

    const handlers = {
      get_catalog() {
        const catalog = tools.getCatalog();
        const byId = new Map(appProducts().map(product => [product.id, product]));
        return {
          ok: true,
          storageReadable: catalog.storageReadable,
          products: catalog.products.map(product => ({ ...product, type: byId.get(product.id)?.type ?? null })),
          locations: appLocations().map(({ id, name, kind }) => ({ id, name, kind }))
        };
      },
      get_stock({ product_id, location_id }) {
        if (!tools.getCatalog().storageReadable) return { ok: false, code: 'storage_unavailable' };
        const product = appProducts().find(item => item.id === product_id);
        if (!product) return { ok: false, code: 'product_unavailable' };
        const places = location_id === null ? appLocations() : appLocations().filter(place => place.id === location_id);
        if (!places.length) return { ok: false, code: 'location_unavailable' };
        const rows = places.map(place => {
          const lookup = tools.lookupCurrentStock(product.id, place.id);
          if (!lookup.ok) return { location: place.name, ok: false, code: lookup.code };
          const record = product.locations.find(item => item.id === place.id) || {};
          const service = place.kind === 'service';
          return {
            location: place.name, kind: place.kind, recorded: lookup.count, unit: lookup.unit, updated: lookup.updated,
            minimum: service ? record.minimum ?? null : null,
            urgentAt: service ? record.urgent ?? null : null,
            status: service && typeof state === 'function' ? state(record) : (service ? null : 'Back stock')
          };
        });
        const result = { ok: true, product: product.name, type: product.type, unit: product.unit, locations: rows };
        if (location_id === null) {
          const complete = rows.every(row => row.ok !== false);
          result.totalRecorded = complete ? round(rows.reduce((sum, row) => sum + row.recorded, 0)) : null;
          result.totalMinimum = product.totalMinimum ?? null;
          if (!complete) result.note = 'Total unavailable because at least one location count is missing or invalid.';
        }
        return result;
      },
      list_snapshots() {
        if (!tools.getCatalog().storageReadable) return { ok: false, code: 'storage_unavailable' };
        const list = [...appReports()].filter(report => report && report.created)
          .sort((a, b) => new Date(b.created) - new Date(a.created))
          .slice(0, 60)
          .map(report => ({ id: report.id, created: report.created, date: dayKey(new Date(report.created)), period: report.period || null }));
        return { ok: true, count: appReports().length, snapshots: list };
      },
      get_snapshot({ snapshot_id, product_id }) {
        const report = appReports().find(item => item.id === snapshot_id);
        if (!report) return { ok: false, code: 'snapshot_not_found' };
        const items = (report.products || []).filter(product => product_id === null || product.id === product_id).map(product => ({
          product: product.name, unit: product.unit,
          locations: (product.locations || []).map(place => ({ location: place.name, recorded: place.current })),
          total: (product.locations || []).every(place => isCount(Number(place.current))) ? round(product.locations.reduce((sum, place) => sum + Number(place.current), 0)) : null
        }));
        if (product_id !== null && !items.length) return { ok: false, code: 'product_not_in_snapshot' };
        return { ok: true, created: report.created, period: report.period || null, products: items };
      },
      get_usage({ product_id, start_date, end_date }) {
        if (!validDate(start_date) || !validDate(end_date)) return { ok: false, code: 'invalid_date', message: 'Dates must be real calendar dates in YYYY-MM-DD form.' };
        if (start_date > end_date) return { ok: false, code: 'invalid_range', message: 'The start date is after the end date.' };
        const product = appProducts().find(item => item.id === product_id);
        if (!product) return { ok: false, code: 'product_unavailable' };
        const history = window.RestockEngine.usageHistory(product, appReports());
        const recorded = history.days.map(item => ({ day: dayKey(item.date), amount: item.amount }));
        const inRange = recorded.filter(item => item.day >= start_date && item.day <= end_date);
        const daysInRange = Math.round((new Date(`${end_date}T12:00:00`) - new Date(`${start_date}T12:00:00`)) / 86400000) + 1;
        if (!inRange.length) {
          return { ok: false, code: 'no_usage_records_for_period', message: 'Saved snapshots do not cover any day in this period.', firstDayWithData: recorded[0]?.day ?? null, lastDayWithData: recorded.at(-1)?.day ?? null };
        }
        return {
          ok: true, product: product.name, unit: product.unit, start_date, end_date,
          estimatedUsage: round(inRange.reduce((sum, item) => sum + item.amount, 0)),
          daysWithData: inRange.length, daysInRange,
          coverage: inRange.length === daysInRange ? 'complete' : 'partial',
          caveat: 'Estimated from changes between saved snapshots; may include deliveries, transfers, waste or count corrections.'
        };
      },
      build_restock_report({ planning_days }) {
        if (!tools.getCatalog().storageReadable) return { ok: false, code: 'storage_unavailable' };
        return window.RestockEngine.buildReport({ products: appProducts(), reports: appReports(), priceRows: window.samplePriceRows || [], planningDays: planning_days });
      },
      async get_policy({ topic }) {
        return api('GET', `/api/policy/${encodeURIComponent(topic)}`);
      },
      get_leakage({ days, product_id }) {
        if (!window.BarStockSales) return fail('unavailable');
        if (!tools.getCatalog().storageReadable) return fail('storage_unavailable');
        const result = window.BarStockSales.leakage({ days, productId: product_id });
        if (!result.ok) return result;
        const out = { ...result, rows: result.rows.slice(0, 40).map(row => ({ ...row, share: Math.round(row.share * 1000) / 10 + '%', status: row.status.label })) };
        if (result.rows.length > 40) out.note = `Showing the 40 largest of ${result.rows.length} products by unaccounted value.`;
        if (product_id) out.daily = window.BarStockSales.dailyComparison(product_id, days);
        return out;
      },
      show_in_app({ view, product_id, planning_days }) {
        if (typeof window.switchPage !== 'function') return { ok: false, code: 'view_unavailable' };
        if (planning_days !== null && ![3, 7, 14].includes(planning_days)) return { ok: false, code: 'invalid_planning_period', message: 'Use 3, 7 or 14 days.' };
        window.switchPage(view);
        if (view === 'trends' && product_id) {
          const select = $('trend-product');
          if (select && [...select.options].some(option => option.value === product_id)) {
            select.value = product_id;
            window.renderUsageTrends?.();
          } else return { ok: true, shown: view, note: 'That product has no usage chart yet (needs saved snapshots).' };
        }
        if (view === 'restock') {
          if (planning_days) $('restock-window').value = String(planning_days);
          $('generate-restock')?.click();
        }
        return { ok: true, shown: view };
      },
      start_count({ location_id }) {
        if (draft) return { ok: false, code: 'draft_already_open', message: `A draft for ${draft.location.name} is open. Finish it or cancel it first.` };
        const result = tools.beginInventoryTake(location_id);
        if (!result.ok) return result;
        draft = { location: result.location, entries: result.entries.map(entry => ({ ...entry, count: null })), reviewTurn: null, reviewSignature: null };
        return { ok: true, location: result.location.name, saved: false, products: draft.entries.map((entry, index) => ({ position: index + 1, product_id: entry.productId, name: entry.name, unit: entry.unit, previouslyRecorded: entry.previous })) };
      },
      record_counts({ counts }) {
        if (!draft) return { ok: false, code: 'no_draft' };
        const rejected = [];
        for (const item of counts) {
          const entry = draft.entries.find(candidate => candidate.productId === item.product_id);
          if (!entry) { rejected.push({ product_id: item.product_id, reason: 'not in this count' }); continue; }
          if (!isCount(item.count)) { rejected.push({ product: entry.name, reason: 'count must be a nonnegative number' }); continue; }
          entry.count = item.count;
        }
        draft.reviewTurn = null;
        draft.reviewSignature = null;
        const left = remaining();
        return { ok: rejected.length === 0, rejected, counted: draft.entries.length - left.length, of: draft.entries.length, stillNeeded: left.map(entry => ({ product_id: entry.productId, name: entry.name, unit: entry.unit, previouslyRecorded: entry.previous })) };
      },
      show_count_review() {
        if (!draft) return { ok: false, code: 'no_draft' };
        if (remaining().length) return { ok: false, code: 'incomplete_counts', stillNeeded: remaining().map(entry => entry.name) };
        showReview();
        draft.reviewTurn = userTurn;
        draft.reviewSignature = signature();
        return { ok: true, shown: true, saved: false, location: draft.location.name, products: draft.entries.length, changedFromPrevious: draft.entries.filter(entry => Number(entry.previous) !== entry.count).length, next: 'Ask the user to type SAVE or CANCEL.' };
      },
      commit_count() {
        if (!draft) return { ok: false, code: 'no_draft' };
        if (draft.reviewTurn === null || draft.reviewSignature !== signature()) return { ok: false, code: 'review_required', message: 'Show the full review before saving.' };
        if (userTurn <= draft.reviewTurn || lastUserText.trim().toUpperCase() !== 'SAVE') return { ok: false, code: 'save_not_confirmed', message: 'The user must reply with exactly SAVE after seeing the review. Nothing was saved.' };
        const result = tools.commitInventoryTake(draft.location.id, draft.entries.map(entry => ({ productId: entry.productId, count: entry.count })));
        if (result.ok) draft = null;
        return result;
      },
      cancel_count() {
        if (!draft) return { ok: true, note: 'No draft was open.' };
        const name = draft.location.name;
        draft = null;
        return { ok: true, discarded: name, inventoryChanged: false };
      },
      async list_notes() { return api('GET', '/api/notes'); },
      async save_note({ text }) { return api('POST', '/api/notes', { text }); },
      async delete_note({ note_id }) { return api('DELETE', `/api/notes/${encodeURIComponent(note_id)}`); }
    };

    // ---- Data changes: every change waits for the user's decision on an approval card. ----
    // The card text is built here from the app's real data, not from the model's words.
    let changedThisTurn = false;
    const TYPES = ['Beer', 'Spirits', 'Wine', 'Mixers', 'Supplies', 'Other'];
    const UNITS = ['cases', 'bottles', 'cans', 'boxes', 'units'];
    const findProduct = id => appProducts().find(item => item.id === id);
    const findPlace = id => appLocations().find(item => item.id === id);
    const num = value => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null);
    const fail = (code, message) => ({ ok: false, code, message, applied: false });

    // ---- Human oversight (Iteration 5) ----
    // Every change waits for the user's decision on a card: Approve, Reject or Request changes.
    // The card text is built here from the app's real data, not from the model's words.
    const logOversight = (event, detail) => { api('POST', '/api/oversight', { event, detail }).catch(() => {}); };
    const pendingNotes = []; // things the user did outside the chat (e.g. Undo), told to the agent with the next message
    const STANDARD_CORRECTION_LIMIT = 3;
    let correctionsThisConversation = 0;
    let escalatedThisTurn = false;
    let changeNotesThisTurn = [];

    // Numbers the user typed this turn (their message plus any "Request changes" notes).
    const WORD_NUMBERS = { zero: 0, none: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, fifteen: 15, twenty: 20 };
    function userNumbers() {
      const text = [lastUserText, ...changeNotesThisTurn].join(' ').toLowerCase();
      const found = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number);
      for (const [word, value] of Object.entries(WORD_NUMBERS)) if (new RegExp(`\\b${word}\\b`).test(text)) found.push(value);
      if (/\bhalf\b/.test(text)) found.push(0.5);
      return found;
    }
    const userTyped = value => userNumbers().some(item => Math.abs(item - value) < 1e-9);

    // Shared checks for the small Standard-mode corrections. Returns a failure, or null when allowed.
    function standardCorrectionCheck(value) {
      if (isAdmin()) return null;
      if (escalatedThisTurn) return blockedResult('stopped_after_escalation', 'This request was escalated to a manager, so no changes are made until they respond.');
      if (correctionsThisConversation >= STANDARD_CORRECTION_LIMIT) return blockedResult('correction_limit_reached', `Standard mode allows ${STANDARD_CORRECTION_LIMIT} corrections per conversation. Use a full physical count, Admin mode, or escalate to the inventory manager.`);
      if (!userTyped(value)) return blockedResult('value_not_from_user', `The new value ${value} is not in the user's message. Ask the user to type the exact number they want.`);
      return null;
    }

    // Status line above the chat input, so the user always sees where the agent is.
    const STATUS_TEXT = {
      ready: 'Ready', working: 'Working…', waiting: 'Waiting for your approval', approved: 'Approved and saved',
      rejected: 'Rejected: nothing was changed', changes: 'Changes requested', escalated: 'Escalated to a manager',
      blocked: 'Blocked: outside what the agent may do', undone: 'Change undone'
    };
    let turnOutcome = null;
    function setStatus(state, detail) {
      let bar = $('agent-status');
      const form = $('location-chat-form');
      if (!bar && form) {
        bar = document.createElement('div');
        bar.id = 'agent-status';
        bar.setAttribute('role', 'status');
        bar.setAttribute('aria-live', 'polite');
        form.insertAdjacentElement('beforebegin', bar);
      }
      if (!bar) return;
      bar.className = `agent-status agent-status-${state}`;
      bar.textContent = `Agent status: ${STATUS_TEXT[state] || state}${detail ? ` · ${detail}` : ''}`;
      if (['approved', 'rejected', 'changes', 'escalated', 'blocked', 'undone'].includes(state)) turnOutcome = { state, detail };
    }
    function blockedResult(code, message) {
      // Keep "Escalated" visible if this request was already handed to a manager.
      if (turnOutcome?.state !== 'escalated') setStatus('blocked', message.split('.')[0]);
      logOversight('blocked', { code, message, mode });
      return { ok: false, code, message, applied: false, blocked: true };
    }

    function line(parent, text, className) {
      const paragraph = document.createElement('p');
      if (className) paragraph.className = className;
      paragraph.textContent = text;
      parent.appendChild(paragraph);
      return paragraph;
    }

    // Shows the card and resolves with { decision: 'approved' | 'rejected' | 'changes_requested', note, reason }.
    function requestApproval(title, lines, { flag = null, confirmWord = null } = {}) {
      return new Promise(resolve => {
        const log = $('location-chat-log');
        const box = document.createElement('div');
        box.className = 'chat-message assistant chat-approval';
        const heading = document.createElement('p');
        heading.innerHTML = '<strong></strong>';
        heading.firstChild.textContent = `Approval needed: ${title}`;
        box.appendChild(heading);
        for (const text of lines) line(box, text);
        if (lastUserText) line(box, `You asked: "${lastUserText.trim().replace(/^["“”']+|["“”']+$/g, '').slice(0, 200)}"`, 'chat-example');
        let gate = null;
        if (flag) {
          line(box, `Check this: ${flag}`, 'approval-flag');
          gate = document.createElement('input');
          gate.type = 'text'; gate.placeholder = 'Reason for this change (required to approve)'; gate.className = 'approval-input';
          box.appendChild(gate);
        } else if (confirmWord) {
          line(box, `Type ${confirmWord} to enable Approve.`, 'approval-flag');
          gate = document.createElement('input');
          gate.type = 'text'; gate.placeholder = confirmWord; gate.className = 'approval-input';
          box.appendChild(gate);
        }
        const actions = document.createElement('div');
        actions.className = 'approval-actions';
        const button = (text, cls) => { const b = document.createElement('button'); b.type = 'button'; b.className = `${cls} compact`; b.textContent = text; actions.appendChild(b); return b; };
        const approve = button('Approve', 'primary');
        const reject = button('Reject', 'secondary');
        const revise = button('Request changes', 'secondary');
        box.appendChild(actions);
        const gateOk = () => !gate || (confirmWord ? gate.value.trim() === confirmWord : gate.value.trim().length >= 3);
        const refresh = () => { approve.disabled = !gateOk(); };
        gate?.addEventListener('input', refresh);
        refresh();
        log.appendChild(box);
        log.scrollTop = log.scrollHeight;
        setStatus('waiting', title);
        const finish = (decision, note = '') => {
          const outcome = document.createElement('div');
          outcome.className = 'approval-outcome';
          line(outcome, decision === 'approved' ? 'Approved.' : decision === 'rejected' ? 'Rejected. Nothing was changed.' : `Changes requested: "${note}". Nothing was changed.`, 'chat-example');
          actions.replaceWith(outcome);
          gate?.setAttribute('disabled', 'true');
          resolve({ decision, note, reason: flag && gate ? gate.value.trim() : null, outcome });
        };
        approve.onclick = () => { if (gateOk()) finish('approved'); };
        reject.onclick = () => finish('rejected');
        revise.onclick = () => {
          // Swap the buttons for a short note box; the note goes back to the agent.
          const row = document.createElement('div');
          row.className = 'approval-actions';
          const note = document.createElement('input');
          note.type = 'text'; note.placeholder = 'What should change? e.g. "make it 4"'; note.className = 'approval-input';
          const send = document.createElement('button'); send.type = 'button'; send.className = 'primary compact'; send.textContent = 'Send';
          const back = document.createElement('button'); back.type = 'button'; back.className = 'secondary compact'; back.textContent = 'Back';
          row.append(note, send, back);
          actions.replaceWith(row);
          note.focus();
          const submit = () => { if (note.value.trim()) { row.replaceWith(actions); finish('changes_requested', note.value.trim().slice(0, 300)); } };
          send.onclick = submit;
          note.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); submit(); } };
          back.onclick = () => row.replaceWith(actions);
        };
        (gate || approve).focus();
      });
    }

    function redrawAll() {
      renderOverview(); renderReport(); renderHistory();
      window.renderUsageTrends?.(); window.renderRestockTool?.();
      window.BarStockTestData?.refreshStatus();
    }

    // Runs a change only after approval, then saves through the app's own save() and redraws the pages.
    // Small corrections (one count, one sales figure) are allowed in Standard mode; everything else needs Admin mode.
    // undo(result) reverses an approved change; it adds an Undo button to the card.
    async function approvedChange(title, lines, apply, { standardAllowed = false, flag = null, confirmWord = null, undo = null } = {}) {
      if (!isAdmin() && !standardAllowed) return blockedResult('admin_off', 'This conversation is in Standard mode. Switch to Admin mode to make this change.');
      if (escalatedThisTurn) return blockedResult('stopped_after_escalation', 'This request was escalated to a manager, so no changes are made until they respond.');
      if (typeof storageReadFailed !== 'undefined' && storageReadFailed) return fail('storage_unavailable', 'Saved inventory could not be read, so changes are blocked.');
      const { decision, note, reason, outcome } = await requestApproval(title, lines, { flag, confirmWord });
      logOversight(decision, { title, lines, mode, ...(note ? { note } : {}), ...(reason ? { reason } : {}) });
      if (decision === 'rejected') { setStatus('rejected', title); return { ok: false, code: 'rejected_by_user', applied: false, message: 'The user clicked Reject. Nothing was changed. Do not retry unless they ask.' }; }
      if (decision === 'changes_requested') {
        changeNotesThisTurn.push(note);
        setStatus('changes', note);
        return { ok: false, code: 'changes_requested', applied: false, userNote: note, message: 'Nothing was changed. Revise the change to match the user\'s note and call the tool again, or ask a short question if the note is unclear.' };
      }
      const result = await apply();
      if (!result.ok) return result;
      if (!save()) return fail('storage_write_failed', 'The database did not confirm the save. Nothing was changed.');
      changedThisTurn = true;
      if (standardAllowed && !isAdmin()) correctionsThisConversation++;
      redrawAll();
      setStatus('approved', title);
      if (outcome) outcome.firstChild.textContent = reason ? `Approved and saved. Reason: ${reason}` : 'Approved and saved.';
      if (undo && outcome) {
        const undoButton = document.createElement('button');
        undoButton.type = 'button'; undoButton.className = 'secondary compact'; undoButton.textContent = 'Undo';
        outcome.appendChild(undoButton);
        undoButton.onclick = () => {
          undoButton.disabled = true;
          const reverted = undo(result);
          if (!reverted.ok) { line(outcome, `Undo not possible: ${reverted.message}`, 'chat-example'); return; }
          if (!reverted.alreadySaved && !save()) { line(outcome, 'Undo could not be saved. Check the page.', 'chat-example'); return; }
          redrawAll();
          undoButton.remove();
          line(outcome, `Undone: ${reverted.text}`, 'chat-example');
          setStatus('undone', reverted.text);
          logOversight('undone', { title, text: reverted.text, mode });
          pendingNotes.push(`The user clicked Undo on "${title}": ${reverted.text}. That change is no longer in effect.`);
        };
      }
      return { ...result, applied: true, ...(reason ? { approvalReason: reason } : {}), ...(standardAllowed && !isAdmin() ? { correctionsUsed: correctionsThisConversation, correctionsLeft: STANDARD_CORRECTION_LIMIT - correctionsThisConversation } : {}) };
    }

    Object.assign(handlers, {
      async escalate_to_manager({ contact, reason, summary }) {
        const result = await api('POST', '/api/escalations', { contact, reason, summary });
        if (!result.ok) return { ok: false, code: result.code || 'escalation_failed', message: 'The escalation could not be recorded. Tell the user to contact the manager directly.' };
        escalatedThisTurn = true;
        const who = { inventory_manager: 'the inventory manager', general_manager: 'the General Manager', manager_on_duty: 'the manager on duty' }[contact];
        const log = $('location-chat-log');
        const box = document.createElement('div');
        box.className = 'chat-message assistant chat-escalation';
        const heading = document.createElement('p');
        heading.innerHTML = '<strong></strong>';
        heading.firstChild.textContent = `Escalated to ${who}`;
        box.appendChild(heading);
        line(box, summary);
        line(box, `Recorded as escalation #${result.id} (${reason.replace(/_/g, ' ')}). It is listed on the Dashboard until a manager resolves it. No changes will be made for this request.`, 'chat-example');
        log.appendChild(box);
        log.scrollTop = log.scrollHeight;
        setStatus('escalated', who);
        window.renderEscalations?.();
        return { ok: true, escalated: true, id: result.id, contact: who, next: 'Stop working on this request. Tell the user it was escalated, to whom, and what they can do meanwhile (for example verify the physical count). Make no changes.' };
      },
      block_request({ category, summary }) {
        const result = blockedResult(`prohibited_${category}`, `Refused: ${summary}`);
        return { ...result, ok: true, recorded: true, next: 'Tell the user in one or two sentences that this is not something the inventory assistant may do, and who can help (General Manager, inventory manager or manager on duty). Do not do any part of it.' };
      },
      async load_test_data() {
        if (!window.BarStockTestData) return fail('unavailable', 'The sample data loader is not on this page.');
        return approvedChange('load sample test data', [
          'Add or refresh about 80 sample bar products with realistic counts.',
          'Add 90 days of sample lunch, closing and Monday-restock snapshots (earlier sample-only snapshots are replaced).',
          'Simulate 90 nights of receipt-agent sales usage for those dates (replacing sales data saved for the same dates).',
          `Other products and snapshots are kept. Currently ${appProducts().length} products and ${appReports().length} snapshots.`
        ], () => ({ ok: true, ...window.BarStockTestData.load() }));
      },
      async wipe_data({ scope }) {
        const everything = scope === 'everything';
        const result = await approvedChange(everything ? 'erase the entire database' : 'erase all inventory', [
          `Delete all ${appProducts().length} products, ${appReports().length} snapshots and every count session.`,
          ...(everything ? ['Also delete saved notes, the saved-version history (backups), escalations and the audit log.'] : []),
          'This cannot be undone from the app.'
        ], () => {
          if (window.BarStockTestData) window.BarStockTestData.clear();
          else { products = []; reports = []; locationTakes = {}; }
          return { ok: true, scope };
        }, everything ? { confirmWord: 'WIPE' } : {});
        if (!result.ok || !everything) return result;
        const server = await api('POST', '/api/admin/wipe', { mode });
        return server.ok ? { ...result, alsoCleared: server.cleared } : { ...result, ok: false, code: 'partial_wipe', message: 'Inventory was erased, but notes, history and the audit log could not be cleared.' };
      },
      get_raw_records({ dataset, product_id, snapshot_id, start_date, end_date, limit }) {
        if (!tools.getCatalog().storageReadable) return fail('storage_unavailable');
        for (const date of [start_date, end_date]) if (date !== null && !validDate(date)) return fail('invalid_date', 'Dates must be YYYY-MM-DD.');
        const copy = value => JSON.parse(JSON.stringify(value));
        if (dataset === 'products') {
          const list = appProducts().filter(item => product_id === null || item.id === product_id);
          return product_id !== null && !list.length ? fail('product_unavailable') : { ok: true, count: list.length, products: copy(list) };
        }
        if (dataset === 'snapshots') {
          const max = Math.min(60, Math.max(1, limit ?? 10));
          const matching = [...appReports()]
            .filter(report => report && report.created && (snapshot_id === null || report.id === snapshot_id))
            .filter(report => { const day = dayKey(new Date(report.created)); return (start_date === null || day >= start_date) && (end_date === null || day <= end_date); })
            .sort((a, b) => new Date(b.created) - new Date(a.created));
          const picked = matching.slice(0, max).map(report => {
            const { rows, ...rest } = copy(report); // rows is a derived low-stock table; leave it out to save space
            if (product_id !== null) {
              rest.products = (rest.products || []).filter(item => item.id === product_id);
              if (rest.usageFromPrevious) rest.usageFromPrevious = { [product_id]: rest.usageFromPrevious[product_id] ?? null };
              if (rest.restockFromPrevious) rest.restockFromPrevious = { [product_id]: rest.restockFromPrevious[product_id] ?? null };
            }
            return rest;
          });
          return { ok: true, matching: matching.length, returned: picked.length, ...(matching.length > picked.length ? { note: 'More snapshots match; narrow the dates or raise limit (max 60).' } : {}), snapshots: picked };
        }
        if (dataset === 'count_sessions') return { ok: true, countSessions: copy(typeof locationTakes !== 'undefined' ? locationTakes : {}) };
        if (dataset === 'locations') return { ok: true, locations: copy(appLocations()) };
        if (dataset === 'price_list') return { ok: true, note: 'Illustrative sample prices, not supplier quotes.', prices: copy(window.samplePriceRows || []) };
        if (dataset === 'sales_usage') {
          if (!window.BarStockSales) return fail('unavailable');
          if (window.BarStockSales.unreadable()) return fail('sales_unavailable', 'Saved sales data could not be read.');
          const max = Math.min(60, Math.max(1, limit ?? 10));
          const matching = window.BarStockSales.nights()
            .filter(night => (start_date === null || night.date >= start_date) && (end_date === null || night.date <= end_date))
            .slice().reverse();
          const picked = matching.slice(0, max).map(night => ({ ...copy(night), lines: product_id === null ? copy(night.lines) : night.lines.filter(line => line[0] === product_id) }));
          return { ok: true, format: window.BarStockSales.FORMAT, lineFields: ['product_id', 'location_id', 'items_sold', 'usage_units'], matching: matching.length, returned: picked.length, nights: picked };
        }
        return fail('unknown_dataset');
      },
      async query_database({ sql }) {
        return api('POST', '/api/sql', { sql });
      },
      async set_quantity({ product_id, location_id, quantity }) {
        const product = findProduct(product_id), place = product && loc(product, location_id);
        if (!product) return fail('product_unavailable');
        if (!place) return fail('location_unavailable');
        if (num(quantity) === null) return fail('invalid_quantity', 'Quantity must be zero or greater.');
        const before = Number(place.current);
        // Bounds: an impossible value is blocked; a big jump is allowed only with the user's reason on the card.
        const cap = Math.max(100, 10 * Math.max(before || 0, Number(place.minimum) || 0));
        if (quantity > cap) return blockedResult('out_of_bounds', `${quantity} ${product.unit} is above the safety cap of ${cap} for ${product.name} at ${place.name}. Verify the count or escalate to the inventory manager.`);
        const blocked = standardCorrectionCheck(quantity);
        if (blocked) return blocked;
        // Flag only unusual values (pilot feedback: normal restocks up to the bar's level should not need a reason).
        // Increase: above twice the higher of the recorded count and the bar minimum. Decrease: a drop of more than half.
        const diff = Math.abs(quantity - before);
        const level = Math.max(before || 0, Number(place.minimum) || 0);
        const unusualRise = quantity > before && diff >= 3 && quantity > 2 * level;
        const bigDrop = quantity < before && diff >= 3 && diff / before > 0.5;
        const flag = Number.isFinite(before) && (unusualRise || bigDrop)
          ? (unusualRise
            ? `${quantity} is more than twice the usual level here (recorded ${before}${place.minimum ? `, minimum ${place.minimum}` : ''} ${product.unit}). Confirm the physical count.`
            : `${quantity} is ${Math.round(diff / before * 100)}% below the recorded ${before} ${product.unit}. Confirm the physical count.`) : null;
        return approvedChange(`change a recorded count`, [`${product.name} at ${place.name}: ${before} → ${quantity} ${product.unit}`], () => {
          const target = loc(findProduct(product_id), location_id);
          const previousUpdated = target.updated;
          target.current = quantity; target.updated = stamp();
          return { ok: true, product: product.name, location: place.name, before, after: quantity, unit: product.unit, previousUpdated };
        }, {
          standardAllowed: true, flag,
          undo: result => {
            const target = loc(findProduct(product_id), location_id);
            if (!target) return { ok: false, message: 'the product or location no longer exists.' };
            if (Number(target.current) !== result.after) return { ok: false, message: `the count has changed since (now ${target.current}).` };
            target.current = result.before; target.updated = result.previousUpdated || stamp();
            return { ok: true, text: `${result.product} at ${result.location} is back to ${result.before} ${result.unit}` };
          }
        });
      },
      async set_sales_figure({ business_date, product_id, location_id, items_sold }) {
        const sales = window.BarStockSales;
        if (!sales) return fail('unavailable', 'Sales data is not available on this page.');
        const product = findProduct(product_id);
        if (!product) return fail('product_unavailable');
        const check = sales.previewFigure({ date: business_date, productId: product_id, locationId: location_id, itemsSold: items_sold });
        if (!check.ok) return check;
        if (items_sold > 5000) return blockedResult('out_of_bounds', `${items_sold} items sold in one night is above the safety cap of 5000. Verify the receipts or escalate to the inventory manager.`);
        const blocked = standardCorrectionCheck(items_sold);
        if (blocked) return blocked;
        const where = check.location ? ` at ${check.location}` : '';
        const diff = check.beforeItems === null ? null : Math.abs(items_sold - check.beforeItems);
        const flag = diff !== null && diff >= 10 && (check.beforeItems === 0 || diff / check.beforeItems > 0.5)
          ? `${items_sold} items is far from the imported ${check.beforeItems}. Confirm against the receipts.` : null;
        return approvedChange('correct a sales figure', [
          `${product.name}${where} on ${business_date}: ${check.beforeItems === null ? 'no line' : `${check.beforeItems} items`} → ${items_sold} items sold`,
          `Sales use: ${check.beforeUsage} → ${check.afterUsage} ${product.unit} (${check.servingsPerUnit} per ${product.unit.replace(/s$/, '')})`
        ], () => {
          const result = sales.setFigure({ date: business_date, productId: product_id, locationId: location_id, itemsSold: items_sold });
          if (result.ok) sales.render();
          return result;
        }, {
          standardAllowed: true, flag,
          undo: result => {
            if (result.beforeItems === null) return { ok: false, message: 'this line was new, so ask the agent to set it to the right number instead.' };
            const reverted = sales.setFigure({ date: business_date, productId: product_id, locationId: location_id, itemsSold: result.beforeItems });
            if (!reverted.ok) return { ok: false, message: reverted.message || 'the sales data could not be saved.' };
            sales.render();
            return { ok: true, alreadySaved: true, text: `${product.name}${where} on ${business_date} is back to ${result.beforeItems} items sold` };
          }
        });
      },
      async transfer_stock({ product_id, from_location_id, to_location_id, amount }) {
        const product = findProduct(product_id);
        if (!product) return fail('product_unavailable');
        const source = loc(product, from_location_id), dest = loc(product, to_location_id);
        if (!source || !dest) return fail('location_unavailable');
        if (source.id === dest.id) return fail('same_location', 'Choose two different locations.');
        if (num(amount) === null || amount <= 0) return fail('invalid_amount', 'Transfer amount must be greater than zero.');
        if (amount > source.current) return fail('not_enough_stock', `${source.name} has only ${source.current} ${product.unit}.`);
        return approvedChange('transfer stock', [
          `${amount} ${product.unit} of ${product.name}`,
          `${source.name}: ${source.current} → ${round(source.current - amount)}`,
          `${dest.name}: ${dest.current} → ${round(dest.current + amount)}`
        ], () => {
          const p = findProduct(product_id), from = loc(p, from_location_id), to = loc(p, to_location_id);
          if (amount > from.current) return fail('not_enough_stock');
          from.current = round(from.current - amount); to.current = round(to.current + amount);
          from.updated = to.updated = stamp();
          return { ok: true, product: p.name, from: from.name, fromAfter: from.current, to: to.name, toAfter: to.current, unit: p.unit };
        });
      },
      async update_product_settings({ product_id, name, type, unit, total_minimum, thresholds }) {
        const product = findProduct(product_id);
        if (!product) return fail('product_unavailable');
        const lines = [];
        if (name !== null) { if (!name.trim()) return fail('invalid_name'); lines.push(`Name: ${product.name} → ${name.trim()}`); }
        if (type !== null) { if (!TYPES.includes(type)) return fail('invalid_type', `Use one of: ${TYPES.join(', ')}.`); lines.push(`Category: ${product.type} → ${type}`); }
        if (unit !== null) { if (!UNITS.includes(unit)) return fail('invalid_unit', `Use one of: ${UNITS.join(', ')}.`); lines.push(`Unit: ${product.unit} → ${unit}`); }
        if (total_minimum !== null) { if (num(total_minimum) === null) return fail('invalid_minimum'); lines.push(`Total minimum: ${product.totalMinimum} → ${total_minimum}`); }
        for (const item of thresholds || []) {
          const place = loc(product, item.location_id);
          if (!place || findPlace(item.location_id)?.kind !== 'service') return fail('invalid_threshold_location', 'Thresholds apply only to the three service bars.');
          if (num(item.minimum) === null || num(item.urgent) === null) return fail('invalid_threshold', 'Thresholds must be zero or greater.');
          if (item.urgent > item.minimum) return fail('invalid_threshold', `The urgent threshold cannot be above the minimum at ${place.name}.`);
          lines.push(`${place.name}: minimum ${place.minimum} → ${item.minimum}, urgent at ${place.urgent} → ${item.urgent}`);
        }
        if (!lines.length) return fail('nothing_to_change');
        return approvedChange(`edit ${product.name}`, lines, () => {
          const p = findProduct(product_id);
          if (name !== null) p.name = name.trim();
          if (type !== null) p.type = type;
          if (unit !== null) p.unit = unit;
          if (total_minimum !== null) p.totalMinimum = total_minimum;
          for (const item of thresholds || []) Object.assign(loc(p, item.location_id), { minimum: item.minimum, urgent: item.urgent });
          return { ok: true, product: p.name, changes: lines };
        });
      },
      async add_product({ name, type, unit, total_minimum, quantities }) {
        if (!name.trim()) return fail('invalid_name');
        if (appProducts().some(item => item.name.trim().toLowerCase() === name.trim().toLowerCase())) return fail('duplicate_name', 'A product with that name already exists.');
        if (!TYPES.includes(type)) return fail('invalid_type', `Use one of: ${TYPES.join(', ')}.`);
        if (!UNITS.includes(unit)) return fail('invalid_unit', `Use one of: ${UNITS.join(', ')}.`);
        const defaults = DEFAULT[type];
        const minimum = total_minimum === null ? defaults[2] : total_minimum;
        if (num(minimum) === null) return fail('invalid_minimum');
        const counts = new Map();
        for (const item of quantities) {
          if (!findPlace(item.location_id)) return fail('location_unavailable', item.location_id);
          if (num(item.quantity) === null) return fail('invalid_quantity', 'Quantities must be zero or greater.');
          counts.set(item.location_id, item.quantity);
        }
        const places = appLocations().map(place => ({ ...place, current: counts.get(place.id) ?? 0, minimum: place.kind === 'service' ? defaults[0] : null, urgent: place.kind === 'service' ? defaults[1] : null }));
        return approvedChange(`add product ${name.trim()}`, [
          `${name.trim()} (${type}, ${unit}), total minimum ${minimum}`,
          ...places.map(place => `${place.name}: ${place.current}${place.kind === 'service' ? ` (minimum ${place.minimum}, urgent at ${place.urgent})` : ''}`)
        ], () => {
          const updated = stamp(), id = uid();
          products.push({ id, name: name.trim(), type, unit, totalMinimum: minimum, locations: places.map(place => ({ ...place, updated })) });
          return { ok: true, product_id: id, product: name.trim() };
        });
      },
      async delete_product({ product_id }) {
        const product = findProduct(product_id);
        if (!product) return fail('product_unavailable');
        return approvedChange(`delete ${product.name}`, [`Remove ${product.name} (${round(product.locations.reduce((total, place) => total + Number(place.current), 0))} ${product.unit} recorded) from current inventory.`, 'Saved snapshots keep their copy.'], () => {
          products = products.filter(item => item.id !== product_id);
          return { ok: true, deleted: product.name };
        });
      },
      async save_snapshot() {
        if (!appProducts().length) return fail('no_inventory');
        const missing = appLocations().filter(place => !locationTakeComplete(place.id));
        return approvedChange('save an inventory snapshot', [
          `${appProducts().length} products, saved to report history now.`,
          missing.length ? `Take Inventory not completed since the last snapshot for: ${missing.map(place => place.name).join(', ')}.` : 'Take Inventory is complete for every location.'
        ], () => {
          const copy = JSON.parse(JSON.stringify(products)), rows = reportRows(copy), created = stamp();
          const taken = appLocations().filter(place => locationTakeComplete(place.id));
          reports.unshift({ id: uid(), created, products: copy, rows, stats: stats(rows), locationsTaken: taken.map(place => place.id), locationsMissing: missing.map(place => place.id) });
          return { ok: true, created, products: copy.length };
        });
      },
      async delete_snapshot({ snapshot_id }) {
        const snapshot = appReports().find(item => item.id === snapshot_id);
        if (!snapshot) return fail('snapshot_not_found');
        return approvedChange('delete a saved snapshot', [`Snapshot from ${new Date(snapshot.created).toLocaleString()}${snapshot.period ? ` (${snapshot.period})` : ''}.`, 'This cannot be undone from the app. Current inventory does not change.'], () => {
          reports = reports.filter(item => item.id !== snapshot_id);
          return { ok: true, deleted: snapshot.created };
        });
      }
    });

    const STEP_LABELS = {
      get_catalog: 'Looking up products', get_stock: 'Checking stock', list_snapshots: 'Reading snapshots',
      get_snapshot: 'Reading a snapshot', get_usage: 'Estimating usage', build_restock_report: 'Building the restock estimate',
      get_policy: 'Reading the policy documents', get_raw_records: 'Reading records', query_database: 'Querying the database',
      get_leakage: 'Comparing counts with sales', show_in_app: 'Opening the page', list_notes: 'Checking saved notes'
    };
    function announceStep(label) {
      try { window.dispatchEvent(new CustomEvent('barstock-agent-step', { detail: { label } })); } catch {}
    }

    // Admin-only tools are refused in Standard mode before any other check, whatever the model sends.
    const ADMIN_ONLY = new Set(['load_test_data', 'wipe_data', 'transfer_stock', 'update_product_settings', 'add_product', 'delete_product', 'save_snapshot', 'delete_snapshot']);

    async function runTool(block) {
      announceStep(STEP_LABELS[block.name] || 'Working on it');
      const handler = handlers[block.name];
      let result;
      try {
        result = !isAdmin() && ADMIN_ONLY.has(block.name)
          ? blockedResult('admin_off', 'This conversation is in Standard mode. Switch to Admin mode to make this change.')
          : handler ? await handler(block.input || {}) : { ok: false, code: 'unknown_tool' };
      } catch (error) {
        result = { ok: false, code: 'tool_failed', message: String(error?.message || error).slice(0, 300) };
      }
      return { type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result), ...(result?.ok === false ? { is_error: true } : {}) };
    }

    const textOf = message => message.content.filter(block => block.type === 'text').map(block => block.text).join('\n\n').trim();

    return {
      async respond(message) {
        const agent = await status();
        if (!agent.enabled) return fallback.respond(message);
        busy = true;
        try { return await converse(message); } finally {
          busy = false;
          if (turnOutcome) setStatus(turnOutcome.state, turnOutcome.detail); else setStatus('ready');
        }
      }
    };

    async function converse(message) {
      {  // one conversation turn: call Claude, run requested tools, repeat
        userTurn++;
        changedThisTurn = false;
        escalatedThisTurn = false;
        changeNotesThisTurn = [];
        turnOutcome = null;
        lastUserText = message;
        setStatus('working');
        const start = history.length;
        const notes = pendingNotes.splice(0);
        history.push({ role: 'user', content: notes.length ? `[App note: ${notes.join(' ')}]\n\n${message}` : message });
        for (let step = 0; step < MAX_STEPS; step++) {
          let data;
          announceStep(step === 0 ? 'Thinking' : 'Thinking about the results');
          try { data = await api('POST', '/api/chat', { messages: history, mode }); }
          catch { data = { ok: false, code: 'server_unreachable' }; }
          if (!data.ok) {
            history.length = start;
            if (data.code === 'agent_unavailable') { statusPromise = Promise.resolve({ enabled: false }); return fallback.respond(message); }
            if (data.code === 'chat_limit') return `${String(data.message).replace(/\.$/, '')}. ${draft ? 'Your draft count is still open and unsaved.' : 'Nothing was changed.'}`;
            return `The AI agent could not answer: ${String(data.message || 'the local server did not respond').replace(/\.$/, '')}. ${draft ? 'Your draft count is still open and unsaved.' : changedThisTurn ? 'Changes you approved before this error were saved; check the Current inventory page.' : 'Nothing was changed.'}`;
          }
          history.push(data.message);
          if (data.stopReason === 'refusal') return textOf(data.message) || 'I can’t help with that request.';
          const calls = data.message.content.filter(block => block.type === 'tool_use');
          if (data.stopReason === 'tool_use' && calls.length) {
            const results = [];
            for (const call of calls) results.push(await runTool(call));
            history.push({ role: 'user', content: results });
            continue;
          }
          if (data.stopReason === 'max_tokens' && calls.length) {
            history.length = start;
            return 'The reply was cut off before it finished. Please ask again, more briefly.';
          }
          return textOf(data.message) || 'Done.';
        }
        history.length = start;
        return 'That took more steps than expected, so I stopped. Please try a simpler request.';
      }
    };
  }

  window.BarStockChatProvider = { create };
})();
