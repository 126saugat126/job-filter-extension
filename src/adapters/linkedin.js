// LinkedIn site adapter: DOM knowledge ONLY (selectors + extraction).
// No filtering decisions live here. When LinkedIn changes its markup, this is the only file to fix.
(() => {
  'use strict';

  // Content scripts listed in the same manifest entry share one global scope (the "isolated world"),
  // so a single namespace object is how files talk to each other without a bundler.
  const JF = (globalThis.JobFilter = globalThis.JobFilter || {});
  JF.adapters = JF.adapters || {};

  // Each key maps to candidate selectors, tried in order; the first one that matches wins.
  // Put stable hooks (data-* attributes, ids) first and styling classes last, since class names churn.
  const SELECTORS = {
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
    detailDescription: [
      '#job-details',
      '.jobs-description__content',
      '.jobs-box__html-content',
    ],
  };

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

  // Reports which selector matched for each key. Used to detect stale selectors early.
  // Title/company are checked inside the first job card, the way Phase 1 will use them.
  function healthCheck() {
    const cards = findAll('jobCard');
    const firstCard = cards.nodes[0] || null;
    const inCard = (key) => (firstCard ? findAll(key, firstCard) : { selector: null, nodes: [] });
    const title = inCard('cardTitle');
    const company = inCard('cardCompany');
    const desc = findAll('detailDescription');

    return {
      jobCard: { selector: cards.selector, count: cards.nodes.length },
      cardTitle: { selector: title.selector, count: title.nodes.length },
      cardCompany: { selector: company.selector, count: company.nodes.length },
      detailDescription: { selector: desc.selector, count: desc.nodes.length },
    };
  }

  JF.adapters.linkedin = {
    name: 'linkedin',
    selectors: SELECTORS,
    isActive: () => location.hostname === 'www.linkedin.com' && location.pathname.startsWith('/jobs'),
    getCurrentJobId: () => new URLSearchParams(location.search).get('currentJobId'),
    findAll,
    findOne,
    healthCheck,
  };
})();
