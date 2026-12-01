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
  if (!adapter || !engine) {
    console.error(`${LOG} Adapter or engine missing. Check the "js" order in manifest.json.`);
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

  const verdicts = new Map();    // jobId -> verdict (in-memory for now; chrome.storage in Step 3)

  let currentJobId = null;
  let classifiedJobId = null;    // job whose verdict is already logged for the current view
  let jobChangedAt = Date.now();
  let staleText = '';            // description on screen when the job changed (belongs to the OLD job)
  let lastCandidate = '';        // text seen on the previous check, for the "stopped changing" test

  // Called when currentJobId changes. When you click a new card, LinkedIn swaps the URL first and the
  // description a moment later, so for a few hundred ms the OLD text sits under the NEW job ID.
  // Snapshotting it here lets tryClassify ignore it until it actually changes.
  function onJobChange(jobId) {
    currentJobId = jobId;
    jobChangedAt = Date.now();
    staleText = adapter.getDescriptionText();
    lastCandidate = '';
    classifiedJobId = null;

    if (verdicts.has(jobId)) {
      classifiedJobId = jobId;
      logVerdict(jobId, verdicts.get(jobId), true);
      return;
    }
    tryClassify();
  }

  const tryClassify = debounce(() => {
    if (!adapter.isActive()) return;
    const jobId = adapter.getCurrentJobId();
    if (!jobId || jobId === classifiedJobId) return;
    if (jobId !== currentJobId) return onJobChange(jobId);

    const text = adapter.getDescriptionText();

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
    const verdict = engine.classify(text);
    verdicts.set(jobId, verdict);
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
  // Navigation + selector health
  // ---------------------------------------------------------------------------

  let announced = false;
  let lastUrl = location.href;
  let lastHealthKey = '';

  function onLocation(reason) {
    if (!adapter.isActive()) return;

    if (!announced) {
      console.log(`${LOG} Job Filter loaded (${reason})`, location.href);
      announced = true;
    }

    const jobId = adapter.getCurrentJobId();
    if (jobId && jobId !== currentJobId) onJobChange(jobId);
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
    if (!report.detailDescription.selector && adapter.getCurrentJobId()) {
      console.warn(`${LOG} Job is open but no description found. Selectors may be stale; see src/adapters/linkedin.js`);
    }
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
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Back/forward buttons fire popstate.
  window.addEventListener('popstate', () => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    onLocation('popstate');
  });

  // Exposed for debugging. Content scripts live in an isolated world, so in DevTools you must pick
  // the extension's context in the console's context dropdown (top-left, "top" by default) to see it.
  globalThis.JobFilter.debug = { verdicts, classifyNow: () => engine.classify(adapter.getDescriptionText()) };

  onLocation('initial-load');
  runHealthCheck();
})();
