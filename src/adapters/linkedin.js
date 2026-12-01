// LinkedIn site adapter: DOM knowledge ONLY (selectors + extraction).
// No filtering decisions live here. When LinkedIn changes its markup, this is the only file to fix.
//
// LinkedIn currently serves two layouts:
//   - Classic (/jobs/search/, /jobs/collections/): readable classes like .jobs-description__content.
//   - SDUI (/jobs/search-results/): machine-generated classes ("igtayy") that change every deploy.
//     NEVER select on those. Anchor on data-testid, hrefs, and visible text instead.
(() => {
  'use strict';

  // Content scripts listed in the same manifest entry share one global scope (the "isolated world"),
  // so a single namespace object is how files talk to each other without a bundler.
  const JF = (globalThis.JobFilter = globalThis.JobFilter || {});
  JF.adapters = JF.adapters || {};

  // Each key maps to candidate selectors, tried in order; the first one that matches wins.
  // Put stable hooks (data-* attributes, ids) first and styling classes last, since class names churn.
  const SELECTORS = {
    // Classic layout only. SDUI cards are handled in Phase 1 Step 3.
    jobCard: [
      'li[data-occludable-job-id]',
      'div.job-card-container[data-job-id]',
      '[data-job-id]',
    ],
    cardTitle: [
      'a.job-card-list__title--link',
      'a.job-card-container__link',
      'a[href*="/jobs/view/"]',
    ],
    cardCompany: [
      '.artdeco-entity-lockup__subtitle',
      '.job-card-container__primary-description',
    ],
    // Classic layout description containers.
    detailDescription: [
      '#job-details',
      '.jobs-description__content',
      '.jobs-box__html-content',
    ],
    // SDUI layout: the collapsible text block that holds the description body.
    expandableText: [
      '[data-testid="expandable-text-box"]',
    ],
    headings: ['h1, h2, h3'],
  };

  // Visible-text anchors. English-only: if your LinkedIn UI is in another language, add its wording here.
  const TEXT_ANCHORS = {
    descriptionHeading: /^\s*about the job\s*$/i,
  };

  // How far above the heading to search for the description box. Kept small on purpose: the probe showed
  // the box 2 levels up, and going much higher reaches the "About the company" box instead.
  const MAX_HEADING_CLIMB = 4;

  // Returns { selector, nodes } for the first candidate that matches anything, else { selector: null, nodes: [] }.
  function findAll(key, root = document) {
    const candidates = SELECTORS[key];
    if (!candidates) throw new Error(`Unknown selector key: ${key}`);
    for (const selector of candidates) {
      const nodes = root.querySelectorAll(selector);
      if (nodes.length > 0) return { selector, nodes: Array.from(nodes) };
    }
    return { selector: null, nodes: [] };
  }

  function findOne(key, root = document) {
    return findAll(key, root).nodes[0] || null;
  }

  // Finds the job description element in either layout. Returns { el, method } so the
  // health check can report WHICH strategy worked; that's the first thing to look at when it breaks.
  function findDescription() {
    // 1. Classic layout.
    const classic = findAll('detailDescription');
    if (classic.nodes[0]) return { el: classic.nodes[0], method: `classic: ${classic.selector}` };

    // 2. SDUI layout: find the "About the job" heading, then the nearest expandable text box above it.
    const heading = findAll('headings').nodes.find((h) => TEXT_ANCHORS.descriptionHeading.test(h.textContent));
    if (!heading) return { el: null, method: null };

    const boxSelector = SELECTORS.expandableText.join(', ');
    let el = heading.parentElement;
    for (let i = 0; el && i < MAX_HEADING_CLIMB; i++, el = el.parentElement) {
      const box = el.querySelector(boxSelector);
      if (box) return { el: box, method: `sdui: heading + ${boxSelector} (${i + 1} up)` };
    }

    // 3. Fallback: the heading's grandparent. Includes the heading and "… more" text, harmless for matching.
    const fallback = heading.parentElement?.parentElement || null;
    return { el: fallback, method: fallback ? 'sdui: heading grandparent (fallback)' : null };
  }

  // Reports which selector matched for each key. Used to detect stale selectors early.
  // Title/company are checked inside the first job card, the way Phase 1 will use them.
  function healthCheck() {
    const cards = findAll('jobCard');
    const firstCard = cards.nodes[0] || null;
    const inCard = (key) => (firstCard ? findAll(key, firstCard) : { selector: null, nodes: [] });
    const title = inCard('cardTitle');
    const company = inCard('cardCompany');
    const desc = findDescription();

    return {
      jobCard: { selector: cards.selector, count: cards.nodes.length },
      cardTitle: { selector: title.selector, count: title.nodes.length },
      cardCompany: { selector: company.selector, count: company.nodes.length },
      detailDescription: { selector: desc.method, count: desc.el ? desc.el.innerText.trim().length : 0 },
    };
  }

  JF.adapters.linkedin = {
    name: 'linkedin',
    selectors: SELECTORS,
    textAnchors: TEXT_ANCHORS,
    isActive: () => location.hostname === 'www.linkedin.com' && location.pathname.startsWith('/jobs'),
    // Search pages use ?currentJobId=123 (both layouts); a direct job page uses /jobs/view/123/.
    getCurrentJobId: () => {
      const fromParam = new URLSearchParams(location.search).get('currentJobId');
      if (fromParam) return fromParam;
      const m = location.pathname.match(/\/jobs\/view\/(\d+)/);
      return m ? m[1] : null;
    },
    // innerText (not textContent) respects line breaks and skips hidden nodes, closer to what you see.
    getDescriptionText: () => {
      const { el } = findDescription();
      return el ? el.innerText.trim() : '';
    },
    findAll,
    findOne,
    findDescription,
    healthCheck,
  };
})();
