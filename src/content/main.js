// Content script entry point. Wires the site adapter to page events.
// Runs in Chrome's "isolated world": it shares the page's DOM, but not the page's JS variables.
(() => {
  'use strict';

  // Guard against double injection.
  if (globalThis.__jobFilterLoaded) return;
  globalThis.__jobFilterLoaded = true;

  const LOG = '[JobFilter]';

  // Unconditional: proves the script was injected at all, even on non-/jobs pages like the feed.
  console.log(`${LOG} content script injected on ${location.pathname}`);

  const adapter = globalThis.JobFilter?.adapters?.linkedin;
  const engine = globalThis.JobFilter?.engine?.sponsorship;
  const timeFilter = globalThis.JobFilter?.engine?.timeFilter;
  const overlay = globalThis.JobFilter?.ui?.overlay;
  const timeBar = globalThis.JobFilter?.ui?.timeBar;
  if (!adapter || !engine || !timeFilter || !overlay || !timeBar) {
    console.error(`${LOG} A content script is missing. Check the "js" order in manifest.json.`);
    return;
  }

  // Trailing debounce with a max wait. A plain debounce can starve forever on LinkedIn,
  // which mutates the DOM almost continuously; maxWait guarantees a run at least every maxWait ms.
  function debounce(fn, wait, maxWait) {
    let timer = null;
    let firstCallAt = 0;
    return () => {
      const now = Date.now();
      if (!firstCallAt) firstCallAt = now;
      clearTimeout(timer);
      const delay = Math.max(0, Math.min(wait, firstCallAt + maxWait - now));
      timer = setTimeout(() => {
        firstCallAt = 0;
        fn();
      }, delay);
    };
  }

  // ---------------------------------------------------------------------------
  // Job detail detection + classification
  // ---------------------------------------------------------------------------

  const MIN_DESC_LENGTH = 100;   // shorter = skeleton/placeholder still loading
  const STALE_TIMEOUT_MS = 3000; // after this, accept text even if it equals the previous job's
  const RECHECK_MS = 400;
  const GIVE_UP_MS = 8000;       // no usable description by then = likely stale selectors; tell the user
  const REGROW_CHARS = 50;       // description grew this much after classifying (e.g. "… more" clicked) = re-check

  const verdicts = new Map();    // jobId -> verdict (in-memory for now; chrome.storage in Step 3)
  const textLengths = new Map(); // jobId -> description length the verdict was based on

  let currentJobId = null;
  let classifiedJobId = null;    // job whose verdict is already logged for the current view
  let jobChangedAt = Date.now();
  let staleText = '';            // description on screen when the job changed (belongs to the OLD job)
  let lastCandidate = '';        // text seen on the previous check, for the "stopped changing" test
  let giveUpTimer = null;

  // Called when currentJobId changes. When you click a new card, LinkedIn swaps the URL first and the
  // description a moment later, so for a few hundred ms the OLD text sits under the NEW job ID.
  // Snapshotting it here lets tryClassify ignore it until it actually changes.
  function onJobChange(jobId) {
    // No job was open before (first load, or coming from the feed): whatever description is on screen
    // already belongs to this job, so there's nothing stale to wait out.
    staleText = currentJobId ? adapter.getDescriptionText() : '';
    currentJobId = jobId;
    jobChangedAt = Date.now();
    lastCandidate = '';
    classifiedJobId = null;
    clearTimeout(giveUpTimer);

    if (verdicts.has(jobId)) {
      classifiedJobId = jobId;
      overlay.showVerdict(jobId, verdicts.get(jobId));
      logVerdict(jobId, verdicts.get(jobId), true);
      return;
    }

    overlay.showPending(jobId);
    // If the description never shows up, say so instead of "Checking…" forever. A late description
    // still gets classified afterwards and replaces this message.
    giveUpTimer = setTimeout(() => {
      if (currentJobId !== jobId || classifiedJobId === jobId) return;
      overlay.showError(jobId);
      console.warn(`${LOG} job ${jobId}: no usable description after ${GIVE_UP_MS / 1000}s. Check the selector health check table above; selectors live in src/adapters/linkedin.js.`);
    }, GIVE_UP_MS);
    tryClassify();
  }

  // Leaving a job (closed it, or navigated off /jobs): hide the panel and forget the current view.
  function leaveJob() {
    if (currentJobId === null) return;
    currentJobId = null;
    classifiedJobId = null;
    clearTimeout(giveUpTimer);
    overlay.hide();
  }

  const tryClassify = debounce(() => {
    if (!adapter.isActive()) return;
    const jobId = adapter.getCurrentJobId();
    if (!jobId) return;
    if (jobId !== currentJobId) return onJobChange(jobId);

    const text = adapter.getDescriptionText();

    // Already classified: only re-check if more text appeared. Citizenship lines often sit at the very
    // bottom, and the SDUI layout may only render them after you click "… more".
    if (jobId === classifiedJobId) {
      if (text.length < (textLengths.get(jobId) || 0) + REGROW_CHARS) return;
      classifiedJobId = null;
      lastCandidate = '';
    }

    // 1. Not rendered yet (or selector is stale; the health check will show which).
    if (text.length < MIN_DESC_LENGTH) return; // the MutationObserver will call us again when it renders

    // 2. Still showing the previous job's description.
    if (text === staleText && Date.now() - jobChangedAt < STALE_TIMEOUT_MS) {
      setTimeout(tryClassify, RECHECK_MS);
      return;
    }

    // 3. Still streaming in: require the same text on two consecutive checks.
    if (text !== lastCandidate) {
      lastCandidate = text;
      setTimeout(tryClassify, RECHECK_MS);
      return;
    }

    // Stable, fresh, long enough: classify.
    classifiedJobId = jobId;
    clearTimeout(giveUpTimer);
    const verdict = engine.classify(text);
    verdicts.set(jobId, verdict);
    textLengths.set(jobId, text.length);
    overlay.showVerdict(jobId, verdict);
    logVerdict(jobId, verdict, false, text.length);
  }, 300, 1500);

  function logVerdict(jobId, verdict, cached, length) {
    const tag = cached ? ' (cached)' : ` (${length} chars)`;
    console.groupCollapsed(
      `${LOG} job ${jobId} -> ${verdict.status.toUpperCase()} [${verdict.action}]${tag} | ${verdict.reason}`
    );
    if (verdict.matches.length) {
      console.table(verdict.matches.map(({ label, category, snippet }) => ({ label, category, snippet })));
    } else {
      console.log('No rules matched.');
    }
    console.groupEnd();
  }

  // ---------------------------------------------------------------------------
  // "Posted within" filter
  // ---------------------------------------------------------------------------
  // Signed in, LinkedIn treats any f_TPR under 24 hours as 24 hours, so the URL alone can't show
  // "last 30 minutes". The popup still sets f_TPR (that narrows results to a day); here we hide cards
  // whose "X minutes ago" text is older than the chosen window. Read-only: we only toggle visibility.

  const WINDOW_KEY = 'timeWindowSeconds'; // chrome.storage.local; shared with the popup
  const AGE_ATTR = 'data-jf-age';         // "fresh" | "old" | "unknown" on each card
  let timeWindow = null;                  // seconds, or null = off

  // Hiding is a page-level style keyed on our attribute, so un-hiding is just removing the attribute.
  function ensurePageStyles() {
    if (document.getElementById('job-filter-page-styles')) return;
    const style = document.createElement('style');
    style.id = 'job-filter-page-styles';
    style.textContent = `
      [${AGE_ATTR}="old"] { display: none !important; }
      [${AGE_ATTR}="unknown"] { opacity: 0.45; }
      [${AGE_ATTR}="fresh"] { box-shadow: inset 4px 0 0 #079455; }
    `;
    document.documentElement.appendChild(style);
  }

  function clearMarks() {
    for (const el of document.querySelectorAll(`[${AGE_ATTR}]`)) el.removeAttribute(AGE_ATTR);
  }

  function applyTimeFilterNow() {
    if (!adapter.isSearchPage()) {
      clearMarks();
      timeBar.hide();
      return;
    }
    if (!timeWindow) {
      clearMarks();
      timeBar.update({ seconds: null, shown: 0, hidden: 0, unknown: 0 });
      return;
    }

    ensurePageStyles();
    const stale = new Set(document.querySelectorAll(`[${AGE_ATTR}]`));
    const stats = { seconds: timeWindow, shown: 0, hidden: 0, unknown: 0 };
    for (const { card, age } of adapter.findPostedCards(timeFilter.parsePostedAge)) {
      let state;
      if (age == null) {
        state = 'unknown';
        stats.unknown++;
      } else if (timeFilter.isWithinWindow(age, timeWindow)) {
        state = 'fresh';
        stats.shown++;
      } else {
        state = 'old';
        stats.hidden++;
      }
      if (card.getAttribute(AGE_ATTR) !== state) card.setAttribute(AGE_ATTR, state);
      stale.delete(card);
    }
    // LinkedIn re-renders and recycles elements; anything marked earlier that isn't a card now gets cleared.
    for (const el of stale) el.removeAttribute(AGE_ATTR);
    timeBar.update(stats);
  }

  const applyTimeFilter = debounce(applyTimeFilterNow, 300, 1500);

  function setTimeWindow(seconds, { save }) {
    timeWindow = seconds && timeFilter.isValidSeconds(seconds) ? seconds : null;
    applyTimeFilterNow();
    if (save) chrome.storage.local.set({ [WINDOW_KEY]: timeWindow });
  }

  timeBar.onChange = (seconds) => setTimeWindow(seconds, { save: true });

  // The popup writes the same key, so a search started there applies here without a reload.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && WINDOW_KEY in changes) setTimeWindow(changes[WINDOW_KEY].newValue, { save: false });
  });
  chrome.storage.local.get(WINDOW_KEY).then((stored) => setTimeWindow(stored[WINDOW_KEY], { save: false }));

  // ---------------------------------------------------------------------------
  // Navigation + selector health
  // ---------------------------------------------------------------------------

  let announced = false;
  let lastUrl = location.href;
  let lastHealthKey = '';

  function onLocation(reason) {
    if (!adapter.isActive()) return leaveJob();

    if (!announced) {
      console.log(`${LOG} Job Filter loaded (${reason})`, location.href);
      announced = true;
    }

    const jobId = adapter.getCurrentJobId();
    if (!jobId) return leaveJob();
    if (jobId !== currentJobId) onJobChange(jobId);
  }

  // Logs only when the result changes, so the console stays readable while you scroll.
  const runHealthCheck = debounce(() => {
    if (!adapter.isActive()) return;

    const report = adapter.healthCheck();
    const key = JSON.stringify(report);
    if (key === lastHealthKey) return;
    lastHealthKey = key;

    console.log(`${LOG} selector health check:`);
    console.table(report);
    if (!report.jobCard.selector) {
      // Expected on the SDUI layout (/jobs/search-results/) until card support lands in Step 3.
      console.info(`${LOG} No job cards matched (card selectors are classic-layout only for now).`);
    }
    // No "description missing" warning here: right after you open a job, LinkedIn updates the URL before
    // the description renders, so this check often lands in that gap and cried wolf. The 8-second
    // give-up timer in onJobChange reports a description that really never shows up.
  }, 500, 2000);

  // LinkedIn is a single-page app: going from the feed to /jobs uses history.pushState, not a
  // page load, so this script does not re-run. Watching DOM mutations and comparing the URL
  // catches those in-app navigations, new cards from infinite scroll, and the description rendering.
  const observer = new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      onLocation('spa-navigation');
    }
    runHealthCheck();
    tryClassify();
    applyTimeFilter();
  });
  // characterData: LinkedIn reuses card elements and swaps only their text when you page or scroll;
  // without it, a recycled card could keep the previous job's hidden/shown state.
  observer.observe(document.body, { childList: true, subtree: true, characterData: true });

  // Back/forward buttons fire popstate.
  window.addEventListener('popstate', () => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    onLocation('popstate');
  });

  // Exposed for debugging. Content scripts live in an isolated world, so in DevTools you must pick
  // the extension's context in the console's context dropdown (top-left, "top" by default) to see it.
  // JobFilter.debug.postedCards() lists every card the time filter found, with its parsed age;
  // run it on a search page when the filter hides the wrong things (or nothing).
  globalThis.JobFilter.debug = {
    verdicts,
    classifyNow: () => engine.classify(adapter.getDescriptionText()),
    postedCards: () => {
      const rows = adapter.findPostedCards(timeFilter.parsePostedAge).map(({ card, age }) => ({
        age: age == null ? '(none)' : timeFilter.describe(Math.max(60, age)),
        state: card.getAttribute(AGE_ATTR) || '',
        text: card.innerText.replace(/\s+/g, ' ').slice(0, 90),
        card,
      }));
      console.table(rows, ['age', 'state', 'text']);
      return rows;
    },
  };

  onLocation('initial-load');
  runHealthCheck();
})();
