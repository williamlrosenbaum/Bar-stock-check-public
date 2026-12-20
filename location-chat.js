/*
 * Local location-stock and take-inventory chat provider.
 * Mirrors the procedures in skills/ without sending data off-device.
 * A future provider can be loaded before this file as window.BarStockChatProvider
 * and implement create({ getCatalog, lookupCurrentStock }) -> { respond(message) }.
 */
(() => {
  const tools = window.BarStockChatTools;
  const form = document.getElementById('location-chat-form');
  const input = document.getElementById('location-chat-input');
  const sendButton = document.getElementById('location-chat-send');
  const log = document.getElementById('location-chat-log');
  if (!tools || !form || !input || !sendButton || !log) return;

  const normalize = value => String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  const ignoredAliasWords = new Set([
    'a', 'an', 'and', 'are', 'at', 'bar', 'bars', 'bottle', 'bottles', 'box', 'boxes',
    'case', 'cases', 'count', 'current', 'do', 'does', 'for', 'get', 'have', 'how',
    'in', 'inventory', 'is', 'many', 'me', 'much', 'my', 'of', 'on', 'our', 'please',
    'quantity', 'show', 'some', 'stock', 'tell', 'the', 'there', 'we', 'what', 'whats',
    'which', 'with', 'you'
  ]);

  function matchesPhrase(text, phrase) {
    return (` ${text} `).includes(` ${phrase} `);
  }

  function bestMatches(message, entries, aliasesFor) {
    const text = normalize(message);
    const hits = [];
    for (const entry of entries) {
      const aliases = [...new Set(aliasesFor(entry).map(normalize).filter(Boolean))];
      for (const alias of aliases) {
        if (matchesPhrase(text, alias)) hits.push({ entry, words: alias.split(' ').length });
      }
    }
    if (!hits.length) return [];
    const longest = Math.max(...hits.map(hit => hit.words));
    return [...new Map(hits.filter(hit => hit.words === longest).map(hit => [hit.entry.id, hit.entry])).values()];
  }

  function productAliases(product) {
    const words = normalize(product.name).split(' ').filter(Boolean);
    const aliases = [product.name];
    for (let size = 1; size <= words.length; size++) {
      for (let start = 0; start + size <= words.length; start++) {
        const phrase = words.slice(start, start + size);
        if (phrase.every(word => ignoredAliasWords.has(word) || /^\d+$/.test(word))) continue;
        aliases.push(phrase.join(' '));
      }
    }
    return aliases;
  }

  function locationAliases(location) {
    const aliases = {
      first: ['first floor bar', 'first floor', 'first bar', '1st floor bar', '1st floor'],
      second: ['second floor bar', 'second floor', 'second bar', '2nd floor bar', '2nd floor'],
      third: ['third floor bar', 'third floor', 'third bar', '3rd floor bar', '3rd floor'],
      fridge: ['walk-in fridge', 'walk in fridge', 'walk-in', 'walk in', 'fridge'],
      basement: ['basement dry storage', 'basement storage', 'dry storage', 'basement']
    };
    return [location.name, ...(aliases[location.id] || [])];
  }

  function createLocalProvider({ getCatalog, lookupCurrentStock }) {
    let pending = null;
    const locationList = locations => locations.map(item => item.name).join(', ');

    return {
      async respond(message) {
        const catalog = getCatalog();
        if (!catalog.storageReadable) {
          pending = null;
          return 'I can’t access the saved inventory because the browser storage could not be read. Ask a manager to restore access; I won’t treat this as empty inventory.';
        }
        if (!catalog.products.length) {
          pending = null;
          return 'There are no saved products available to look up in the current inventory.';
        }

        const productMatches = bestMatches(message, catalog.products, productAliases);
        const locationMatches = bestMatches(message, catalog.locations, locationAliases);
        const newQuestion = /\b(how|what|show|tell|stock|count|inventory)\b/.test(normalize(message));
        if (newQuestion) pending = null;

        if (productMatches.length > 1) {
          pending = { waitingFor: 'product', location: locationMatches.length === 1 ? locationMatches[0] : null };
          return `I found more than one matching product: ${productMatches.map(item => item.name).join(', ')}. Which product do you mean?`;
        }
        if (locationMatches.length > 1) {
          pending = { waitingFor: 'location', product: productMatches.length === 1 ? productMatches[0] : null };
          return `I found more than one matching location. Which location do you mean: ${locationList(locationMatches)}?`;
        }

        let product = productMatches.length === 1 ? productMatches[0] : null;
        let location = locationMatches.length === 1 ? locationMatches[0] : null;
        if (pending?.waitingFor === 'product' && product) location ||= pending.location;
        if (pending?.waitingFor === 'location' && location) product ||= pending.product;

        if (!product) {
          if (location) {
            pending = { waitingFor: 'product', location };
            return `Which product should I check at ${location.name}?`;
          }
          pending = null;
          return 'I can look up a saved current count for one product at one location. Ask, for example, “How many Buffalo Trace bottles are at the First Floor Bar?”';
        }
        if (!location) {
          pending = { waitingFor: 'location', product };
          return `Which location should I check for ${product.name}: ${locationList(catalog.locations)}?`;
        }

        pending = null;
        const result = lookupCurrentStock(product.id, location.id);
        if (!result.ok) {
          if (result.code === 'storage_unavailable') return 'I can’t access the saved inventory because the browser storage could not be read. Ask a manager to restore access; I won’t treat this as empty inventory.';
          if (result.code === 'product_unavailable') return `I can’t verify a current inventory record for ${product.name}.`;
          if (result.code === 'location_unavailable') return `I can’t verify a saved count for ${product.name} at ${location.name}.`;
          return `The saved count for ${product.name} at ${location.name} is missing or invalid, so I can’t verify it.`;
        }
        return `${result.product} — ${result.location}: ${result.count} ${result.unit} recorded.`;
      }
    };
  }

  function isTakeRequest(message) {
    const text = normalize(message);
    return /\b(take|taking|start|starting|begin|beginning|conduct|conducting|do)\b.{0,30}\b(inventory|stock|count|counts)\b/.test(text)
      || /\bcounting inventory\b/.test(text);
  }

  function parseCount(message) {
    const raw = String(message || '').trim();
    if (/^[−-]\s*\d/.test(raw)) return { invalid: true };
    if (/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(raw)) return { value: Number(raw) };
    const text = normalize(raw);
    const words = { zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
    if (Object.hasOwn(words, text)) return { value: words[text] };
    return { invalid: true };
  }

  function createTakeInventoryHandler() {
    let session = null;
    const listLocations = locations => locations.map(item => item.name).join(', ');

    function startAt(location) {
      const started = tools.beginInventoryTake(location.id);
      if (!started.ok) {
        if (started.code === 'storage_unavailable') return 'I can’t read the saved inventory. Ask a manager to restore access; I won’t treat it as empty.';
        if (started.code === 'no_inventory') return 'There are no saved products to count. Add or load inventory in the app before starting a count.';
        return 'I couldn’t start the count for that location. Please choose one of the configured locations.';
      }
      session = { stage: 'counting', location: started.location, entries: started.entries.map(entry => ({ ...entry, count: null })), index: 0 };
      return `Starting a draft physical count for ${session.location.name}. Nothing is saved yet. I’ll ask for each product one at a time. There are ${session.entries.length} products. Previously recorded for ${session.entries[0].name}: ${session.entries[0].previous} ${session.entries[0].unit}. Enter its physical count as a nonnegative number; zero is allowed. Type CANCEL at any time to discard the draft.`;
    }

    function askNextCount() {
      const entry = session.entries[session.index];
      return `Product ${session.index + 1} of ${session.entries.length}: ${entry.name}. Previously recorded: ${entry.previous} ${entry.unit}. What is the physical count? Enter a number, including zero if none is present.`;
    }

    function reviewDraft() {
      session.stage = 'review';
      const rows = session.entries.map(entry => `• ${entry.name}: ${entry.count} ${entry.unit} (previously ${entry.previous})`);
      return `Review draft for ${session.location.name} (${session.entries.length} products):\n${rows.join('\n')}\n\nNothing has been saved yet. Type SAVE to record these counts, or CANCEL to discard the draft.`;
    }

    function handleSession(message) {
      const text = normalize(message);
      if (text === 'cancel' || text === 'discard' || text === 'stop') {
        session = null;
        return 'Draft discarded. No inventory counts were changed.';
      }
      if (session.stage === 'choose_location') {
        const catalog = tools.getCatalog();
        const matches = bestMatches(message, catalog.locations, locationAliases);
        if (matches.length === 1) return startAt(matches[0]);
        if (matches.length > 1) return `Which location do you mean: ${listLocations(matches)}?`;
        return `Choose one configured location: ${listLocations(catalog.locations)}.`;
      }
      if (session.stage === 'review') {
        if (text !== 'save') return 'The draft is still unchanged. Type SAVE to record these counts, or CANCEL to discard them.';
        const result = tools.commitInventoryTake(session.location.id, session.entries.map(entry => ({ productId: entry.productId, count: entry.count })));
        if (!result.ok) {
          if (result.code === 'storage_unavailable' || result.code === 'storage_write_failed') return 'The app could not confirm that the counts were saved. The draft remains unsaved. Check the storage warning or ask a manager to restore access before trying again.';
          return 'The app rejected the draft because a count is missing or invalid. Nothing was saved; cancel and start again after checking the product list.';
        }
        session = null;
        return `The app saved the physical count for ${result.location}: ${result.productCount} products counted; ${result.changedCount} recorded quantities changed.`;
      }

      const parsed = parseCount(message);
      if (parsed.invalid) return 'Please enter a nonnegative number for this physical count. Zero is allowed. Type CANCEL to discard the draft.';
      session.entries[session.index].count = parsed.value;
      session.index++;
      return session.index < session.entries.length ? askNextCount() : reviewDraft();
    }

    return {
      async respond(message) {
        if (session) return handleSession(message);
        if (!isTakeRequest(message)) return null;
        const catalog = tools.getCatalog();
        if (!catalog.storageReadable) return 'I can’t read the saved inventory. Ask a manager to restore access; I won’t treat it as empty.';
        if (!catalog.products.length) return 'There are no saved products to count. Add or load inventory in the app before starting a count.';
        const locations = bestMatches(message, catalog.locations, locationAliases);
        if (locations.length === 1) return startAt(locations[0]);
        if (locations.length > 1) return `Which location do you mean: ${listLocations(locations)}?`;
        session = { stage: 'choose_location' };
        return `Which location should I count: ${listLocations(catalog.locations)}?`;
      }
    };
  }

  const providerTools = { getCatalog: tools.getCatalog, lookupCurrentStock: tools.lookupCurrentStock, beginInventoryTake: tools.beginInventoryTake, commitInventoryTake: tools.commitInventoryTake };
  const stockProvider = createLocalProvider(providerTools);
  const takeInventoryHandler = createTakeInventoryHandler();
  const localProvider = {
    async respond(message) {
      const takeReply = await takeInventoryHandler.respond(message);
      return takeReply === null ? stockProvider.respond(message) : takeReply;
    }
  };
  const provider = window.BarStockChatProvider?.create ? window.BarStockChatProvider.create(providerTools, localProvider) : localProvider;

  function addMessage(role, text) {
    const message = document.createElement('div');
    message.className = `chat-message ${role}`;
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    message.appendChild(paragraph);
    log.appendChild(message);
    log.scrollTop = log.scrollHeight;
  }

  // Loading indicator: shown while the agent works, kept at the bottom of the log
  // (approval cards may be added meanwhile), with elapsed time and the current step.
  function showWorking() {
    const box = document.createElement('div');
    box.className = 'chat-message assistant chat-working';
    box.setAttribute('role', 'status');
    box.setAttribute('aria-live', 'polite');
    box.innerHTML = '<span class="chat-working-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="chat-working-text"></span>';
    const text = box.querySelector('.chat-working-text');
    const started = Date.now();
    let step = 'Working on it';
    const render = () => {
      const secs = Math.floor((Date.now() - started) / 1000);
      text.textContent = secs >= 3 ? `${step}… ${secs}s` : `${step}…`;
    };
    const onStep = event => { step = event.detail?.label || 'Working on it'; render(); };
    const keepLast = new MutationObserver(() => {
      if (log.lastElementChild !== box) { log.appendChild(box); log.scrollTop = log.scrollHeight; }
    });
    log.appendChild(box);
    log.scrollTop = log.scrollHeight;
    render();
    const timer = setInterval(render, 1000);
    window.addEventListener('barstock-agent-step', onStep);
    keepLast.observe(log, { childList: true });
    return () => {
      clearInterval(timer);
      keepLast.disconnect();
      window.removeEventListener('barstock-agent-step', onStep);
      box.remove();
    };
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const message = input.value.trim();
    if (!message || sendButton.disabled) return;
    addMessage('user', message);
    input.value = '';
    sendButton.disabled = true;
    const stopWorking = showWorking();
    try {
      const reply = await provider.respond(message);
      addMessage('assistant', String(reply || 'I could not prepare a reply. Please try again.'));
    } catch {
      addMessage('assistant', 'I could not access the current inventory right now. Please try again or check the Current inventory page.');
    } finally {
      stopWorking();
      sendButton.disabled = false;
      input.focus();
    }
  });
})();
