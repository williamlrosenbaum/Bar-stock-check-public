// Signed-in account: header controls, sign out, the owner's Users page, and the demo visit's sample data.
// Loaded last, after app-shell.js. The server enforces every rule here; this file only adjusts the page.
(() => {
  const $ = id => document.getElementById(id);
  const escape = value => { const el = document.createElement('div'); el.textContent = String(value ?? ''); return el.innerHTML; };
  const ROLE_LABEL = { owner: 'Owner', staff: 'Staff', demo: 'Demo' };

  async function api(method, url, body) {
    const response = await fetch(url, { method, credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    if (response.status === 401) { location.replace('/login'); return { ok: false }; }
    return response.json().catch(() => ({ ok: false, message: 'The server sent an unexpected reply.' }));
  }

  function addHeader(user) {
    const actions = document.querySelector('.topbar-actions');
    if (!actions || $('session-controls')) return;
    const box = document.createElement('div');
    box.id = 'session-controls';
    box.className = 'session-controls';
    box.innerHTML = `<a class="portfolio-link" href="https://williamlrosenbaum.com" title="Back to William Rosenbaum's portfolio">William Rosenbaum</a>`
      + `<span class="whoami" title="Signed in as ${escape(user.username)}"><span class="whoami-name">${escape(user.username)}</span><span class="role-pill role-${escape(user.role)}">${ROLE_LABEL[user.role] || escape(user.role)}</span></span>`
      + `<button class="secondary compact" type="button" id="sign-out">Sign out</button>`;
    actions.prepend(box);
    $('sign-out').onclick = async () => {
      $('sign-out').disabled = true;
      await api('POST', '/api/logout');
      location.replace('/login');
    };
  }

  function demoBanner(chat) {
    const page = $('page');
    if (!page || $('demo-banner')) return;
    const banner = document.createElement('div');
    banner.id = 'demo-banner';
    banner.className = 'demo-banner';
    banner.innerHTML = `<strong>Demo mode.</strong> Everything here is simulated sample data in a separate demo copy, so feel free to try things. `
      + `Your visit has its own fresh copy, and the next visit starts over. The AI assistant answers up to ${escape(chat?.limit ?? 30)} questions a day per visitor.`;
    page.prepend(banner);
  }

  async function seedDemo() {
    // Each demo visit starts with an empty database of its own; fill it with the sample bar.
    const empty = typeof products === 'undefined' || !Array.isArray(products) || products.length === 0;
    if (!empty || window.BarStockStorage?.loadFailed?.()) return;
    try { window.BarStockTestData?.seedDemo(); } catch { /* the Data page shows a storage warning if saving failed */ }
  }

  // ----- Owner: Users page
  async function renderUsers(me) {
    const rows = $('users-rows');
    const data = await api('GET', '/api/users');
    if (!data.ok) { rows.innerHTML = `<tr><td colspan="4" class="empty">${escape(data.message || 'Accounts could not be loaded.')}</td></tr>`; return; }
    rows.innerHTML = data.users.map(user => {
      const when = user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : 'Never';
      const canReset = user.role === 'staff' || user.username === me.username;
      const buttons = [
        canReset ? `<button class="secondary compact" type="button" data-reset="${user.id}" data-name="${escape(user.username)}">Reset password</button>` : '',
        user.role === 'staff' ? `<button class="secondary compact danger" type="button" data-remove="${user.id}" data-name="${escape(user.username)}">Remove</button>` : ''
      ].join(' ');
      return `<tr><td>${escape(user.username)}${user.username === me.username ? ' <span class="hint">(you)</span>' : ''}</td><td><span class="role-pill role-${escape(user.role)}">${ROLE_LABEL[user.role] || escape(user.role)}</span></td><td>${escape(when)}</td><td class="users-actions">${buttons}</td></tr>`;
    }).join('');
    rows.querySelectorAll('[data-reset]').forEach(button => {
      button.onclick = async () => {
        const password = window.prompt(`New password for ${button.dataset.name} (at least 10 characters):`);
        if (password === null) return;
        const result = await api('POST', `/api/users/${button.dataset.reset}/password`, { password });
        setStatus(result.ok ? `Password changed for ${button.dataset.name}. Their other sessions were signed out.` : '', result.ok ? '' : result.message);
      };
    });
    rows.querySelectorAll('[data-remove]').forEach(button => {
      button.onclick = async () => {
        if (!window.confirm(`Remove ${button.dataset.name}? They will be signed out and can no longer sign in.`)) return;
        const result = await api('DELETE', `/api/users/${button.dataset.remove}`);
        setStatus(result.ok ? `${button.dataset.name} was removed.` : '', result.ok ? '' : result.message);
        renderUsers(me);
      };
    });
  }
  function setStatus(message, error) {
    $('users-status').textContent = message || '';
    const box = $('users-error');
    box.textContent = error || '';
    box.classList.toggle('show', Boolean(error));
  }
  function setupUsersPage(me) {
    $('users-tab').classList.remove('hidden');
    const original = window.switchPage;
    window.switchPage = page => { original(page); if (page === 'users') renderUsers(me); };
    $('users-tab').onclick = () => window.switchPage('users');
    $('add-user-form').addEventListener('submit', async event => {
      event.preventDefault();
      const username = $('new-username').value.trim(), password = $('new-password').value;
      const result = await api('POST', '/api/users', { username, password });
      if (!result.ok) { setStatus('', result.message || 'The account could not be added.'); return; }
      $('new-username').value = ''; $('new-password').value = '';
      setStatus(`Added ${result.user.username}. They can sign in now.`);
      renderUsers(me);
    });
  }

  api('GET', '/api/session').then(data => {
    if (!data?.ok) return;
    const { user, chat } = data;
    window.BarStockSession = user;
    document.body.dataset.role = user.role;
    addHeader(user);
    const blocked = new Set(user.role === 'owner' ? [] : ['users', 'data']);
    window.BarStockBlockedPages = blocked;
    if (user.role === 'owner') setupUsersPage(user);
    else $('data-tab')?.classList.add('hidden');
    const active = document.querySelector('.nav-item.tab.active')?.dataset.view;
    if (active && blocked.has(active)) window.switchPage('dashboard');
    if (user.role === 'demo') { demoBanner(chat); seedDemo(); }
  });
})();
