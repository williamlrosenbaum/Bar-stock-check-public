// Sign-in page. Posts to /api/login (or /api/login/demo) and opens the app when the server sets the session cookie.
(() => {
  const $ = id => document.getElementById(id);
  const form = $('login-form'), error = $('login-error'), submit = $('login-submit');
  const show = text => { error.textContent = text; error.hidden = !text; };

  async function post(url, body) {
    try {
      const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'same-origin' });
      const data = await response.json().catch(() => ({}));
      return { ok: response.ok && data.ok, data };
    } catch {
      return { ok: false, data: { message: 'Could not reach the server. Check your connection and try again.' } };
    }
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const username = $('username').value.trim(), password = $('password').value;
    if (!username || !password) return show('Enter your username and password.');
    show('');
    submit.disabled = true;
    const result = await post('/api/login', { username, password });
    submit.disabled = false;
    if (result.ok) { location.replace('/'); return; }
    $('password').value = '';
    show(result.data.message || 'Sign-in failed. Try again.');
  });

  fetch('/api/login/options', { credentials: 'same-origin' }).then(r => r.json()).then(data => {
    if (!data.demo) return;
    $('demo-box').hidden = false;
    $('demo-button').addEventListener('click', async () => {
      $('demo-button').disabled = true;
      const result = await post('/api/login/demo');
      if (result.ok) { location.replace('/'); return; }
      $('demo-button').disabled = false;
      show(result.data.message || 'The demo is not available right now.');
    });
  }).catch(() => {});
})();
