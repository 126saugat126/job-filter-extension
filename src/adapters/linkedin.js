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

  // Posting-time card detection (see findPostedCards).
  const AGE_HINT = /\bago\b|\bjust\s+now\b/i; // cheap pre-check before the real parser runs
  const MAX_AGE_TEXT = 80;      // a posting-time text node is short; skip paragraphs
  const MERGE_TEXT = 150;       // two time texts inside a container this short are the same card's
  const MERGE_CLIMB = 4;
  const MAX_CARD_TEXT = 1500;   // a job card is ~100-400 chars; anything bigger is a pane, not a card

  // Text length with whitespace collapsed. LinkedIn's markup is full of indentation, so a "2 hours ago"
  // node is really "\n            2 hours ago\n          " and raw textContent runs several times long.
  // Only collapses when the raw length is over the limit, since collapsing can only make it shorter.
  function textLength(el, limit) {
    const raw = el.textContent;
    return raw.length <= limit ? raw.length : raw.replace(/\s+/g, ' ').trim().length;
  }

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

  // The "About the job" label. Real heading tags first (cheap); if LinkedIn renders it as a styled
  // <p>/<span>/<div> instead, fall back to any element whose OWN text is exactly that (leaf elements
  // only, so we never read the textContent of a whole page container).
  function findDescriptionHeading() {
    const isLabel = (el) => TEXT_ANCHORS.descriptionHeading.test(el.textContent);
    const heading = findAll('headings').nodes.find(isLabel);
    if (heading) return heading;
    for (const el of document.querySelectorAll('[role="heading"], h4, p, span, div, strong')) {
      if (el.childElementCount === 0 && isLabel(el)) return el;
    }
    return null;
  }

  // Finds the job description element in either layout. Returns { el, method } so the
  // health check can report WHICH strategy worked; that's the first thing to look at when it breaks.
  function findDescription() {
    // 1. Classic layout.
    const classic = findAll('detailDescription');
    if (classic.nodes[0]) return { el: classic.nodes[0], method: `classic: ${classic.selector}` };

    // 2. SDUI layout: find the "About the job" heading, then the nearest expandable text box above it.
    const heading = findDescriptionHeading();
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

  // Job cards on a search results page, with their posting age. Layout-agnostic on purpose: SDUI class
  // names are random, but every card shows a posting time ("15 minutes ago"), so we start from that text
  // and climb to the largest ancestor that holds no OTHER posting time. Its parent is the list itself.
  //
  // parseAge(text) -> seconds | null (from the engine) decides which text is a posting time.
  // Returns [{ card, age }]; age is null for cards that show no time (classic "Promoted" cards).
  function findPostedCards(parseAge) {
    const root = document.querySelector('main') || document.body;
    const desc = findDescription().el;
    const descRect = desc ? desc.getBoundingClientRect() : null;

    // The open job's detail pane also shows "2 hours ago", and descriptions can say "10 years ago".
    // Reject anything inside or next to the description, or holding the job title <h1>.
    const isDetailPart = (el) => {
      if (el.querySelector('h1') || el.closest('h1')) return true;
      if (!desc) return false;
      if (el.contains(desc) || desc.contains(el)) return true;
      const r = el.getBoundingClientRect();
      return r.width > 0 && descRect.width > 0 && r.left < descRect.right && r.right > descRect.left; // same column
    };

    // 1. Elements whose own text is a posting time. textContent-based (TreeWalker), so it still sees
    //    cards we've hidden with display:none.
    const ageEls = new Map();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!AGE_HINT.test(n.nodeValue) || !n.parentElement) continue;
      const t = n.nodeValue.trim();
      if (t.length > MAX_AGE_TEXT) continue;
      const age = parseAge(t);
      if (age != null) ageEls.set(n.parentElement, age);
    }

    // 2. One card may repeat its time (visible "2h" + screen-reader "2 hours ago"). Merge time texts that
    //    share a short container, so each card is counted once.
    const els = Array.from(ageEls.keys());
    const anchors = new Map();
    for (const el of els) {
      let anchor = el;
      let node = el;
      for (let i = 0; i < MERGE_CLIMB && node.parentElement; i++) {
        node = node.parentElement;
        if (textLength(node, MERGE_TEXT) > MERGE_TEXT) break;
        if (els.some((o) => o !== el && node.contains(o))) anchor = node;
      }
      const age = Math.min(ageEls.get(el), anchors.get(anchor) ?? Infinity);
      anchors.set(anchor, age);
    }
    for (const a of anchors.keys()) {
      for (const b of anchors.keys()) if (a !== b && b.contains(a)) anchors.delete(a);
    }

    // 3. Count anchors under every ancestor, then climb from each anchor while the parent holds only it.
    const counts = new Map();
    for (const a of anchors.keys()) {
      for (let el = a.parentElement; el && el !== root; el = el.parentElement) counts.set(el, (counts.get(el) || 0) + 1);
    }
    const results = new Map();
    for (const [anchor, age] of anchors) {
      let card = anchor;
      while (
        card.parentElement && card.parentElement !== root &&
        counts.get(card.parentElement) === 1 &&
        textLength(card.parentElement, MAX_CARD_TEXT) <= MAX_CARD_TEXT
      ) card = card.parentElement;
      if (textLength(card, MAX_CARD_TEXT) > MAX_CARD_TEXT || isDetailPart(card)) continue;
      results.set(card, age);
    }

    // 4. Classic layout: cards with no time at all ("Promoted") are still job cards; report them as unknown.
    const found = Array.from(results.keys());
    for (const el of findAll('jobCard').nodes) {
      if (el.textContent.trim().length < 20) continue; // occluded placeholder, not rendered yet
      if (found.some((c) => c.contains(el) || el.contains(c)) || isDetailPart(el)) continue;
      results.set(el, null);
    }

    return Array.from(results, ([card, age]) => ({ card, age }));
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
    // Both layouts: /jobs/search/ (classic) and /jobs/search-results/ (SDUI).
    isSearchPage: () => location.hostname === 'www.linkedin.com' && location.pathname.startsWith('/jobs/search'),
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
    findPostedCards,
    healthCheck,
  };
})();
