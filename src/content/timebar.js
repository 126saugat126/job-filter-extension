// "Posted within" control shown on LinkedIn search pages. UI ONLY: it shows the counts it's given and
// reports window changes through onChange; main.js does the filtering. Shadow DOM, like overlay.js.
(() => {
  'use strict';

  const JF = (globalThis.JobFilter = globalThis.JobFilter || {});
  JF.ui = JF.ui || {};

  // Choices in the dropdown (seconds; 0 = off). A custom window from the popup gets added on the fly.
  const CHOICES = [0, 600, 1800, 3600, 7200, 21600, 43200, 86400, 3 * 86400, 7 * 86400];

  const CSS = `
    :host {
      all: initial;
      position: fixed;
      left: 16px;
      bottom: 16px;
      z-index: 2147483646;
    }
    .bar {
      display: flex;
      align-items: center;
      gap: 8px;
      max-width: min(560px, calc(100vw - 32px));
      box-sizing: border-box;
      padding: 6px 6px 6px 12px;
      border: 1px solid #d0d5dd;
      border-radius: 999px;
      background: #fff;
      color: #1d2226;
      box-shadow: 0 4px 14px rgba(16, 24, 40, 0.16);
      font: 13px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    }
    .bar[hidden] { display: none; }
    .bar[data-active="true"] { border-color: #0a66c2; }
    label { font-weight: 600; white-space: nowrap; }
    select {
      font: inherit;
      color: inherit;
      padding: 3px 6px;
      border: 1px solid #d0d5dd;
      border-radius: 6px;
      background: #fff;
      cursor: pointer;
    }
    .status { color: #475467; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .status[data-tone="warn"] { color: #b54708; }
    .status:empty { display: none; }
    button {
      flex: none;
      font: inherit;
      color: #475467;
      background: none;
      border: 0;
      border-radius: 999px;
      padding: 3px 8px;
      cursor: pointer;
    }
    button:hover { background: #f2f4f7; color: #1d2226; }
    button[hidden] { display: none; }
    select:focus-visible, button:focus-visible { outline: 2px solid #0a66c2; outline-offset: 1px; }
  `;

  const TEMPLATE = `
    <div class="bar" hidden>
      <label for="jf-window">Posted within</label>
      <select id="jf-window"></select>
      <span class="status" aria-live="polite"></span>
      <button class="off" type="button" title="Show all jobs again" hidden>Turn off</button>
    </div>
  `;

  function createTimeBar() {
    const tf = JF.engine.timeFilter;
    let els = null;
    let onChange = () => {};

    const label = (seconds) => (seconds ? tf.describe(seconds) : 'Any time');

    function mount() {
      if (els && els.host.isConnected) return;
      const host = document.createElement('div');
      host.id = 'job-filter-timebar';
      document.documentElement.appendChild(host); // outside <body>, same reason as overlay.js
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${CSS}</style>${TEMPLATE}`;
      const q = (sel) => shadow.querySelector(sel);
      els = { host, bar: q('.bar'), select: q('select'), status: q('.status'), off: q('.off') };
      renderedFor = undefined;
      els.select.addEventListener('change', () => onChange(Number(els.select.value) || null));
      els.off.addEventListener('click', () => onChange(null));
    }

    let renderedFor; // rebuild options only when the window changes, so an open dropdown isn't reset
    function renderChoices(seconds) {
      if (renderedFor === (seconds || 0)) return;
      renderedFor = seconds || 0;
      const values = CHOICES.includes(seconds || 0) ? CHOICES : [...CHOICES, seconds].sort((a, b) => a - b);
      els.select.replaceChildren(...values.map((v) => new Option(label(v), String(v))));
      els.select.value = String(seconds || 0);
    }

    function statusFor({ seconds, shown, hidden, unknown }) {
      if (!seconds) return { text: '' };
      if (shown + hidden + unknown === 0) {
        return {
          tone: 'warn',
          text: 'No posting times found on this page yet.',
          tip: "If this doesn't change once the list loads, LinkedIn's layout may have changed. See [JobFilter] logs in DevTools.",
        };
      }
      if (shown === 0 && hidden > 0) {
        return {
          tone: 'warn',
          text: `None of the ${hidden} jobs here are that new. Try the next page or a longer window.`,
        };
      }
      const parts = [`${shown} new`, `${hidden} older hidden`];
      if (unknown) parts.push(`${unknown} without a time (dimmed)`);
      return { text: parts.join(' · ') };
    }

    return {
      // Called by main.js with fresh counts on every filter pass.
      update(state) {
        mount();
        renderChoices(state.seconds);
        const { text, tone = '', tip = '' } = statusFor(state);
        els.status.textContent = text;
        els.status.dataset.tone = tone;
        els.status.title = tip || text;
        els.off.hidden = !state.seconds;
        els.bar.dataset.active = String(!!state.seconds);
        els.bar.hidden = false;
      },
      hide() {
        if (els) els.bar.hidden = true;
      },
      set onChange(fn) {
        onChange = fn;
      },
    };
  }

  JF.ui.timeBar = createTimeBar();
})();
