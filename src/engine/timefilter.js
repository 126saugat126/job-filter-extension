// Time-filter URL builder: PURE functions only. No DOM, no chrome.* APIs.
//
// LinkedIn's "Date posted" dropdown only offers 24 hours / week / month, but under the hood it is just
// a URL parameter: f_TPR=r<seconds>. LinkedIn accepts any number of seconds there, so f_TPR=r1800
// means "posted in the last 30 minutes". This module builds and reads those URLs.
//
// Same dual export as sponsorship.js: content/popup script (globalThis.JobFilter) or Node (module.exports).
(function (root, factory) {
  const engine = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = engine;
  } else {
    const JF = (root.JobFilter = root.JobFilter || {});
    JF.engine = JF.engine || {};
    JF.engine.timeFilter = engine;
  }
})(globalThis, function () {
  'use strict';

  // The classic search page reliably honors arbitrary f_TPR values, so we always build on it,
  // even when you start from the newer /jobs/search-results/ layout.
  const SEARCH_URL = 'https://www.linkedin.com/jobs/search/';

  const UNIT_SECONDS = { minutes: 60, hours: 3600, days: 86400 };
  const MIN_SECONDS = 60;            // below a minute LinkedIn's index lag makes results meaningless
  const MAX_SECONDS = 30 * 86400;    // LinkedIn's own longest option is "past month"

  // Params that belong to the old result list and must not carry over to a new search.
  const DROP_ON_REFINE = ['currentJobId', 'start'];

  // 30, 'minutes' -> 1800. Returns null for empty/invalid input.
  function toSeconds(amount, unit) {
    const n = Number(amount);
    const mult = UNIT_SECONDS[unit];
    if (!mult || amount === '' || amount == null || !Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * mult);
  }

  // Inverse of toSeconds: the largest unit that divides evenly, so 1800 -> 30 minutes, 7200 -> 2 hours.
  function splitSeconds(seconds) {
    for (const unit of ['days', 'hours', 'minutes']) {
      if (seconds % UNIT_SECONDS[unit] === 0) return { amount: seconds / UNIT_SECONDS[unit], unit };
    }
    return { amount: Math.max(1, Math.round(seconds / 60)), unit: 'minutes' };
  }

  // 1800 -> "30 minutes", 3600 -> "1 hour".
  function describe(seconds) {
    const { amount, unit } = splitSeconds(seconds);
    return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
  }

  function isValidSeconds(seconds) {
    return Number.isInteger(seconds) && seconds >= MIN_SECONDS && seconds <= MAX_SECONDS;
  }

  function parseUrl(url) {
    try {
      return new URL(url);
    } catch {
      return null;
    }
  }

  // Both layouts: /jobs/search/ (classic) and /jobs/search-results/ (SDUI).
  function isJobSearch(u) {
    return !!u && u.hostname === 'www.linkedin.com' && u.pathname.startsWith('/jobs/search');
  }

  // Reads the current search out of a LinkedIn URL, or returns null if it isn't a job search page.
  function parseSearchUrl(url) {
    const u = parseUrl(url);
    if (!isJobSearch(u)) return null;
    const p = u.searchParams;
    const tpr = /^r(\d+)$/.exec(p.get('f_TPR') || '');
    return {
      keywords: p.get('keywords') || '',
      location: p.get('location') || '',
      seconds: tpr ? Number(tpr[1]) : null,
      mostRecent: p.get('sortBy') === 'DD',
    };
  }

  // Builds a LinkedIn job search URL. seconds = null means "any time".
  // If currentUrl is a LinkedIn job search, its other filters (experience level f_E, remote f_WT, ...)
  // are kept, so the popup refines your search instead of wiping it.
  function buildSearchUrl({ keywords = '', location = '', seconds = null, mostRecent = true } = {}, currentUrl = null) {
    if (seconds != null && !isValidSeconds(seconds)) {
      throw new RangeError(`seconds must be an integer from ${MIN_SECONDS} to ${MAX_SECONDS}, got ${seconds}`);
    }
    const kw = String(keywords).trim();
    const loc = String(location).trim();
    const url = new URL(SEARCH_URL);
    const p = url.searchParams;

    const current = parseUrl(currentUrl);
    if (isJobSearch(current)) {
      for (const [k, v] of current.searchParams) p.append(k, v);
      for (const k of DROP_ON_REFINE) p.delete(k);
      // geoId pins the OLD location and LinkedIn prefers it over the text, so drop it when the text changes.
      if ((current.searchParams.get('location') || '') !== loc) p.delete('geoId');
    }

    const setOrDelete = (k, v) => (v ? p.set(k, v) : p.delete(k));
    setOrDelete('keywords', kw);
    setOrDelete('location', loc);
    setOrDelete('f_TPR', seconds ? `r${seconds}` : '');
    setOrDelete('sortBy', mostRecent ? 'DD' : ''); // DD = date descending; no param = LinkedIn's relevance sort

    // URLSearchParams writes spaces as "+"; use %20 like LinkedIn does. A literal "+" (as in "C++")
    // is already escaped as %2B at this point, so only spaces are affected.
    url.search = p.toString().replace(/\+/g, '%20');
    return url.toString();
  }

  // ---------------------------------------------------------------------------
  // On-page filtering. Signed in, LinkedIn treats any f_TPR under 24 hours as 24 hours, so the URL can
  // only narrow results to a day. The content script then reads each card's "15 minutes ago" text and
  // hides cards older than the window. This parses that text.
  // ---------------------------------------------------------------------------

  // "2 hours ago", "Reposted 15 minutes ago", "an hour ago", "3d ago", "1mo ago", "Just now".
  // Only digits may touch the unit ("15m"); "a"/"an" needs a space, so "and ago" can't match.
  const AGE_RE = /\b(?:(?:(\d+)\s*|(an?)\s+)(months?|mos?|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|years?|yrs?|y)\s+ago|just\s+now|moments?\s+ago)\b/i;

  function ageUnitSeconds(unit) {
    const u = unit.toLowerCase();
    if (u.startsWith('mo')) return 30 * 86400; // check "mo" before "m"
    if (u.startsWith('m')) return 60;
    if (u.startsWith('h')) return 3600;
    if (u.startsWith('d')) return 86400;
    if (u.startsWith('w')) return 7 * 86400;
    return 365 * 86400; // y
  }

  // Text -> approximate age in seconds, or null if it isn't a posting time.
  function parsePostedAge(text) {
    const m = AGE_RE.exec(String(text || ''));
    if (!m) return null;
    if (!m[3]) return 0; // "just now" / "moments ago"
    const amount = m[1] ? Number(m[1]) : 1;
    return amount * ageUnitSeconds(m[3]);
  }

  // LinkedIn rounds down ("1 hour ago" can mean 60-119 min), so the comparison is inclusive:
  // a "1 hour ago" card is kept for a 1-hour window.
  function isWithinWindow(ageSeconds, windowSeconds) {
    return ageSeconds != null && ageSeconds <= windowSeconds;
  }

  return {
    SEARCH_URL, UNIT_SECONDS, MIN_SECONDS, MAX_SECONDS,
    toSeconds, splitSeconds, describe, isValidSeconds, parseSearchUrl, buildSearchUrl,
    parsePostedAge, isWithinWindow,
  };
});
