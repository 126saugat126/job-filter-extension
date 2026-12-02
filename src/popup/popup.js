// Toolbar popup: builds a LinkedIn job search URL with a custom "posted within" window.
// All URL logic lives in engine/timefilter.js (tested in Node); this file only wires the form.
(() => {
  'use strict';

  const tf = globalThis.JobFilter.engine.timeFilter;
  const STORAGE_KEY = 'searchPrefs';
  const WINDOW_KEY = 'timeWindowSeconds'; // read by the content script, which hides older cards on the page
  const DEFAULTS = { keywords: '', location: '', amount: 30, unit: 'minutes', mostRecent: true };

  const $ = (id) => document.getElementById(id);
  const form = $('search-form');
  const fields = {
    keywords: $('keywords'),
    location: $('location'),
    amount: $('amount'),
    unit: $('unit'),
    mostRecent: $('most-recent'),
  };
  const presets = Array.from(document.querySelectorAll('.presets button'));
  const summary = $('summary');
  const submit = $('submit');
  const target = $('target');

  let activeTab = null;

  const isLinkedInTab = (tab) => !!tab?.url && tab.url.startsWith('https://www.linkedin.com/');

  // Reads the form into a query for buildSearchUrl. Empty amount = any time.
  function readForm() {
    const query = {
      keywords: fields.keywords.value,
      location: fields.location.value,
      seconds: null,
      mostRecent: fields.mostRecent.checked,
    };
    const raw = fields.amount.value.trim();
    if (raw === '') return { query };
    if (!/^\d+$/.test(raw)) return { query, error: 'Enter a whole number.' };
    const seconds = tf.toSeconds(raw, fields.unit.value);
    if (!tf.isValidSeconds(seconds)) return { query, error: 'Pick a window from 1 minute to 30 days.' };
    query.seconds = seconds;
    return { query };
  }

  // Keeps the preset highlight, summary line, and button state in sync with the inputs.
  function refresh() {
    const { query, error } = readForm();
    for (const btn of presets) {
      btn.setAttribute('aria-pressed', String(Number(btn.dataset.seconds) === (query.seconds || 0) && !error));
    }
    summary.classList.toggle('error', !!error);
    summary.textContent = error
      || (query.seconds ? `Jobs posted in the last ${tf.describe(query.seconds)}` : 'Jobs posted any time');
    // Signed in, LinkedIn rounds short windows up to 24 h, so say where the precision comes from.
    if (!error && query.seconds && query.seconds < 86400) summary.textContent += ' (older cards are hidden on the page)';
    submit.disabled = !!error;
  }

  function fill(prefs) {
    fields.keywords.value = prefs.keywords;
    fields.location.value = prefs.location;
    fields.amount.value = prefs.amount === '' || prefs.amount == null ? '' : String(prefs.amount);
    fields.unit.value = tf.UNIT_SECONDS[prefs.unit] ? prefs.unit : 'minutes';
    fields.mostRecent.checked = !!prefs.mostRecent;
  }

  for (const btn of presets) {
    btn.addEventListener('click', () => {
      const seconds = Number(btn.dataset.seconds);
      if (seconds) {
        const { amount, unit } = tf.splitSeconds(seconds);
        fields.amount.value = String(amount);
        fields.unit.value = unit;
      } else {
        fields.amount.value = '';
      }
      refresh();
    });
  }
  for (const el of [fields.amount, fields.unit]) el.addEventListener('input', refresh);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { query, error } = readForm();
    if (error) return;

    const onLinkedIn = isLinkedInTab(activeTab);
    const url = tf.buildSearchUrl(query, onLinkedIn ? activeTab.url : null);

    await chrome.storage.local.set({ [WINDOW_KEY]: query.seconds }); // null = "Any time" = filter off
    await chrome.storage.sync.set({
      [STORAGE_KEY]: {
        keywords: query.keywords.trim(),
        location: query.location.trim(),
        amount: fields.amount.value.trim(),
        unit: fields.unit.value,
        mostRecent: query.mostRecent,
      },
    });

    // Reuse the LinkedIn tab you're on; otherwise open a new one. The popup closes itself either way.
    if (onLinkedIn) await chrome.tabs.update(activeTab.id, { url });
    else await chrome.tabs.create({ url });
    window.close();
  });

  async function init() {
    // "activeTab" permission lets us read the current tab's URL while the popup is open.
    const [tabs, stored, local] = await Promise.all([
      chrome.tabs.query({ active: true, currentWindow: true }),
      chrome.storage.sync.get(STORAGE_KEY),
      chrome.storage.local.get(WINDOW_KEY),
    ]);
    activeTab = tabs[0] || null;

    const prefs = { ...DEFAULTS, ...(stored[STORAGE_KEY] || {}) };
    // On a LinkedIn search page, start from what's on screen.
    const current = activeTab?.url ? tf.parseSearchUrl(activeTab.url) : null;
    if (current) {
      prefs.keywords = current.keywords;
      prefs.location = current.location;
      prefs.mostRecent = current.mostRecent || prefs.mostRecent;
    }
    // Time window: the active on-page filter wins (LinkedIn may have rewritten f_TPR to 24 h),
    // then the URL, then your last choice.
    const active = local[WINDOW_KEY];
    const windowSeconds = tf.isValidSeconds(active) ? active : current?.seconds;
    if (tf.isValidSeconds(windowSeconds)) Object.assign(prefs, tf.splitSeconds(windowSeconds));

    fill(prefs);
    refresh();
    target.textContent = current
      ? 'Updates this search and keeps your other filters.'
      : isLinkedInTab(activeTab) ? 'Opens the search in this tab.' : 'Opens LinkedIn in a new tab.';
    fields.keywords.focus();
  }

  init().catch((err) => {
    console.error('[JobFilter popup]', err);
    summary.classList.add('error');
    summary.textContent = `Popup failed to load: ${err.message}`;
  });
})();
