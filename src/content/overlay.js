// In-page verdict panel for the job that's currently open. UI ONLY: it renders verdicts it's given
// and never reads LinkedIn's DOM, so layout changes on LinkedIn can't break it.
//
// Rendered inside a Shadow DOM so LinkedIn's CSS can't restyle it and ours can't leak into the page.
(() => {
  'use strict';

  const JF = (globalThis.JobFilter = globalThis.JobFilter || {});
  JF.ui = JF.ui || {};

  // Distance from the top of the viewport. LinkedIn's nav bar is ~52px tall; nudge this if the panel
  // covers something you need.
  const TOP_OFFSET = '64px';

  // Display wording per verdict status. Engine statuses are stable ids; all user-facing text is here.
  const STATUS_UI = {
    citizenship: { tone: 'bad', title: 'Requires U.S. citizenship', tag: 'Citizenship' },
    'no-sponsorship': { tone: 'bad', title: 'No visa sponsorship', tag: 'No sponsorship' },
    restricted: { tone: 'warn', title: 'ITAR / export control: U.S. persons only', tag: 'ITAR' },
    sponsorship: { tone: 'good', title: 'Sponsorship mentioned', tag: 'Sponsorship' },
    unknown: {
      tone: 'neutral',
      title: 'No citizenship requirement found',
      sub: 'No citizenship or sponsorship language in the description.',
    },
  };

  const CSS = `
    :host {
      all: initial;
      position: fixed;
      top: ${TOP_OFFSET};
      left: 50%;
      transform: translateX(-50%);
      z-index: 2147483647;
    }
    .card {
      --tone: #667085;
      --tint: #f9fafb;
      width: min(460px, calc(100vw - 24px));
      box-sizing: border-box;
      border: 1px solid #d0d5dd;
      border-left: 5px solid var(--tone);
      border-radius: 10px;
      background: var(--tint);
      color: #1d2226;
      box-shadow: 0 6px 20px rgba(16, 24, 40, 0.18);
      font: 13px/1.4 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      overflow: hidden;
    }
    .card[hidden] { display: none; }
    .card[data-tone="bad"]     { --tone: #d92d20; --tint: #fef3f2; }
    .card[data-tone="warn"]    { --tone: #dc6803; --tint: #fffaeb; }
    .card[data-tone="good"]    { --tone: #079455; --tint: #ecfdf3; }
    .card[data-tone="neutral"] { --tone: #667085; --tint: #f9fafb; }
    .card[data-tone="pending"] { --tone: #2e90fa; --tint: #f5faff; }

    .head { display: flex; align-items: stretch; }
    button { font: inherit; color: inherit; background: none; border: 0; cursor: pointer; }
    button:focus-visible { outline: 2px solid var(--tone); outline-offset: -2px; }

    .toggle {
      flex: 1;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 9px 4px 9px 12px;
      text-align: left;
    }
    .toggle:disabled { cursor: default; }
    .dot {
      flex: none;
      width: 10px;
      height: 10px;
      border-radius: 50%;
      background: var(--tone);
    }
    .card[data-tone="pending"] .dot { animation: pulse 1s ease-in-out infinite alternate; }
    @keyframes pulse { from { opacity: 0.3; } to { opacity: 1; } }
    .text { min-width: 0; display: flex; flex-direction: column; }
    .title { font-weight: 700; font-size: 14px; }
    .sub {
      color: #475467;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sub[hidden] { display: none; }
    .chev { margin-left: auto; color: #475467; transition: transform 120ms; }
    .toggle[aria-expanded="true"] .chev { transform: rotate(180deg); }
    .toggle:disabled .chev { visibility: hidden; }

    .close {
      flex: none;
      width: 36px;
      font-size: 18px;
      line-height: 1;
      color: #475467;
    }
    .close:hover { color: #1d2226; }

    .details { padding: 0 12px 10px 27px; }
    .details[hidden] { display: none; }
    ul { margin: 0; padding: 0; list-style: none; }
    li { padding: 6px 0; border-top: 1px solid rgba(16, 24, 40, 0.08); }
    .tag {
      display: inline-block;
      margin-right: 6px;
      padding: 0 6px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 600;
      color: #fff;
      background: #667085;
    }
    .tag[data-tone="bad"]  { background: #d92d20; }
    .tag[data-tone="warn"] { background: #dc6803; }
    .tag[data-tone="good"] { background: #079455; }
    .label { font-weight: 600; }
    .snippet { display: block; margin-top: 2px; color: #475467; }
    mark { background: #fde68a; color: inherit; border-radius: 2px; padding: 0 1px; }
    .foot { margin: 6px 0 0; font-size: 11px; color: #667085; }
  `;

  // Static markup only. Text that comes from the job page is always set with textContent, never as HTML.
  const TEMPLATE = `
    <div class="card" data-tone="neutral" role="status" aria-live="polite" hidden>
      <div class="head">
        <button class="toggle" type="button" aria-expanded="false">
          <span class="dot" aria-hidden="true"></span>
          <span class="text">
            <span class="title"></span>
            <span class="sub"></span>
          </span>
          <span class="chev" aria-hidden="true">▾</span>
        </button>
        <button class="close" type="button" aria-label="Dismiss for this job" title="Dismiss for this job">×</button>
      </div>
      <div class="details" hidden>
        <ul class="list"></ul>
        <p class="foot">Matched in the job description text. Always read the full posting.</p>
      </div>
    </div>
  `;

  function createOverlay() {
    let els = null;
    let jobId = null;          // job currently shown
    let dismissedJobId = null; // job the user closed the panel for
    let expanded = false;

    function mount() {
      if (els && els.host.isConnected) return;
      const host = document.createElement('div');
      host.id = 'job-filter-overlay';
      // Attach to <html>, not <body>: LinkedIn re-renders body content, and main.js's body
      // MutationObserver then never sees our own updates (no feedback loop).
      document.documentElement.appendChild(host);
      // "open" so you can inspect it in DevTools (Elements panel shows #shadow-root).
      const shadow = host.attachShadow({ mode: 'open' });
      shadow.innerHTML = `<style>${CSS}</style>${TEMPLATE}`;
      const q = (sel) => shadow.querySelector(sel);
      els = {
        host,
        card: q('.card'),
        toggle: q('.toggle'),
        title: q('.title'),
        sub: q('.sub'),
        details: q('.details'),
        list: q('.list'),
        close: q('.close'),
      };
      els.toggle.addEventListener('click', () => setExpanded(!expanded));
      els.close.addEventListener('click', () => {
        dismissedJobId = jobId;
        els.card.hidden = true;
      });
    }

    function setExpanded(value) {
      expanded = value && els.list.childElementCount > 0;
      els.toggle.setAttribute('aria-expanded', String(expanded));
      els.details.hidden = !expanded;
    }

    // Snippet with the matched phrase wrapped in <mark>, built from text nodes (safe with page text).
    function snippetNode(snippet, matchedText) {
      const span = document.createElement('span');
      span.className = 'snippet';
      const i = matchedText ? snippet.indexOf(matchedText) : -1;
      if (i < 0) {
        span.textContent = snippet;
        return span;
      }
      const mark = document.createElement('mark');
      mark.textContent = matchedText;
      span.append(snippet.slice(0, i), mark, snippet.slice(i + matchedText.length));
      return span;
    }

    function renderMatches(matches) {
      els.list.replaceChildren(
        ...matches.map((m) => {
          const ui = STATUS_UI[m.category] || STATUS_UI.unknown;
          const li = document.createElement('li');
          const tag = document.createElement('span');
          tag.className = 'tag';
          tag.dataset.tone = ui.tone;
          tag.textContent = ui.tag || m.category;
          const label = document.createElement('span');
          label.className = 'label';
          label.textContent = m.label;
          li.append(tag, label, snippetNode(m.snippet, m.matchedText));
          return li;
        }),
      );
    }

    function render(forJobId, { tone, title, sub = '', tooltip = sub, matches = [] }) {
      if (forJobId !== jobId) {
        jobId = forJobId;
        dismissedJobId = null;
        expanded = false;
      }
      if (forJobId === dismissedJobId) return;
      mount();
      els.card.dataset.tone = tone;
      els.title.textContent = title;
      els.sub.textContent = sub;
      els.sub.hidden = !sub;
      els.toggle.title = tooltip; // the "why" on hover, without expanding
      renderMatches(matches);
      els.toggle.disabled = matches.length === 0;
      setExpanded(expanded);
      els.card.hidden = false;
    }

    return {
      showPending(forJobId) {
        render(forJobId, { tone: 'pending', title: 'Checking job description…' });
      },

      showVerdict(forJobId, verdict) {
        const ui = STATUS_UI[verdict.status] || STATUS_UI.unknown;
        // Lead with the exact phrase that decided the status (short, so it never gets cut off);
        // full context for every match is in the expandable list.
        const decisive = verdict.matches.find((m) => m.category === verdict.status);
        const others = verdict.matches.length - 1;
        const sub = decisive
          ? `Found “${decisive.matchedText}”${others > 0 ? ` · ${others} more signal${others > 1 ? 's' : ''}` : ''}`
          : ui.sub;
        render(forJobId, {
          tone: ui.tone,
          title: ui.title,
          sub,
          tooltip: decisive ? `${decisive.label}: ${decisive.snippet}` : ui.sub,
          matches: verdict.matches,
        });
      },

      showError(forJobId) {
        render(forJobId, {
          tone: 'warn',
          title: "Couldn't read the job description",
          sub: 'LinkedIn may have changed its layout. See [JobFilter] logs in DevTools.',
        });
      },

      hide() {
        jobId = null;
        if (els) els.card.hidden = true;
      },
    };
  }

  JF.ui.overlay = createOverlay();
})();
