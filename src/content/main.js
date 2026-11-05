// Content script entry point. Wires the site adapter to page events.
// Runs in Chrome's "isolated world": it shares the page's DOM, but not the page's JS variables.
(() => {
  'use strict';

  // Guard against double injection.
  if (globalThis.__jobFilterLoaded) return;
  globalThis.__jobFilterLoaded = true;

  const LOG = '[JobFilter]';

  const adapter = globalThis.JobFilter?.adapters?.linkedin;
  if (!adapter) {
    console.error(`${LOG} LinkedIn adapter missing. Check the "js" order in manifest.json.`);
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
    if (jobId) console.log(`${LOG} currentJobId = ${jobId}`);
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
      console.warn(`${LOG} No job cards matched. Selectors may be stale; see src/adapters/linkedin.js`);
    }
  }, 500, 2000);

  // LinkedIn is a single-page app: going from the feed to /jobs uses history.pushState, not a
  // page load, so this script does not re-run. Watching DOM mutations and comparing the URL
  // catches those in-app navigations, plus new cards from infinite scroll.
  const observer = new MutationObserver(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      onLocation('spa-navigation');
    }
    runHealthCheck();
  });
  observer.observe(document.body, { childList: true, subtree: true });

  // Back/forward buttons fire popstate.
  window.addEventListener('popstate', () => {
    if (location.href === lastUrl) return;
    lastUrl = location.href;
    onLocation('popstate');
  });

  onLocation('initial-load');
  runHealthCheck();
})();
