// Sponsorship filter engine: PURE functions only. No DOM, no chrome.* APIs.
// Input: job description text. Output: a verdict { status, action, matches, reason }.
// Works both as a content script (attaches to globalThis.JobFilter) and in Node (module.exports),
// so the same file is used by the extension and by the unit tests.
(function (root, factory) {
  const engine = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = engine;
  } else {
    const JF = (root.JobFilter = root.JobFilter || {});
    JF.engine = JF.engine || {};
    JF.engine.sponsorship = engine;
  }
})(globalThis, function () {
  'use strict';

  // Categories in priority order: the first category with any match decides the status.
  // Negatives beat positives, so "we do not sponsor H-1B" is a negative, not a positive.
  const CATEGORIES = [
    { id: 'no-sponsorship', label: 'No sponsorship', action: 'hide' },
    { id: 'restricted', label: 'ITAR / clearance', action: 'hide' },
    { id: 'sponsorship', label: 'Sponsorship mentioned', action: 'highlight' },
  ];

  // Regexes instead of plain substrings, so we can handle variants ("U.S."/"US", "won't"/"will not")
  // and avoid false hits ("OPT" inside "optional", "ITAR" inside "guitar").
  // Phase 2 replaces this hardcoded list with user-editable phrases.
  const RULES = [
    // --- Hard negatives ---
    { id: 'no-sponsorship', category: 'no-sponsorship', label: '"no sponsorship"',
      re: /\bno\s+(?:visa\s+)?sponsorship\b/i },
    { id: 'will-not-sponsor', category: 'no-sponsorship', label: '"will not sponsor"',
      // Allows up to 3 words in between: "will not be able to sponsor", "cannot provide visa sponsorship".
      re: /\b(?:will\s+not|won't|do\s+not|don't|does\s+not|doesn't|cannot|can\s+not|can't|are\s+not|is\s+not|unable\s+to|not\s+able\s+to)\s+(?:\w+\s+){0,3}sponsor/i },
    { id: 'sponsorship-unavailable', category: 'no-sponsorship', label: '"sponsorship not available"',
      re: /\bsponsorship\s+(?:is\s+)?(?:not\s+(?:available|offered|provided)|unavailable)\b/i },
    { id: 'without-sponsorship', category: 'no-sponsorship', label: '"without current or future sponsorship"',
      re: /\bwithout\s+(?:the\s+need\s+for\s+)?(?:current\s+or\s+future\s+|future\s+)?(?:visa\s+|employment\s+)?sponsorship/i },
    { id: 'must-not-require', category: 'no-sponsorship', label: '"must not require sponsorship"',
      re: /\b(?:not|never)\s+(?:now\s+or\s+in\s+the\s+future\s+)?require\s+(?:visa\s+|employment\s+)?sponsorship/i },
    { id: 'us-citizen', category: 'no-sponsorship', label: '"must be a U.S. citizen"',
      re: /\bmust\s+be\s+(?:a\s+)?U\.?S\.?\s+citizen|\bU\.?S\.?\s+citizenship\s+(?:is\s+)?required/i },
    { id: 'green-card-only', category: 'no-sponsorship', label: '"green card holders only"',
      re: /\bgreen\s+card\s+holders?\s+only\b/i },

    // --- ITAR / export control / clearance ---
    { id: 'itar', category: 'restricted', label: '"ITAR"', re: /\bITAR\b/i },
    { id: 'us-person', category: 'restricted', label: '"U.S. person"', re: /\bU\.?S\.?\s+persons?\b/i },
    { id: 'security-clearance', category: 'restricted', label: '"security clearance"', re: /\bsecurity\s+clearance\b/i },
    { id: 'export-controlled', category: 'restricted', label: '"export controlled"', re: /\bexport[\s-]+control(?:led|s)?\b/i },

    // --- Positives ---
    { id: 'visa-sponsorship', category: 'sponsorship', label: '"visa sponsorship"', re: /\bvisa\s+sponsorship\b/i },
    { id: 'sponsorship-available', category: 'sponsorship', label: '"sponsorship available"', re: /\bsponsorship\s+(?:is\s+)?available\b/i },
    { id: 'will-sponsor', category: 'sponsorship', label: '"will sponsor"', re: /\bwill\s+sponsor\b/i },
    { id: 'h1b', category: 'sponsorship', label: '"H-1B"', re: /\bH-?1B\b/i },
    // Case-SENSITIVE on purpose: "OPT"/"CPT" are acronyms; "opt in" or "optimize" must not match.
    { id: 'opt', category: 'sponsorship', label: '"OPT"', re: /\bOPT\b/ },
    { id: 'cpt', category: 'sponsorship', label: '"CPT"', re: /\bCPT\b/ },
  ];

  // Collapse whitespace and normalize curly apostrophes so "can’t" matches "can't".
  function normalize(text) {
    return String(text || '')
      .replace(/[‘’ʼ]/g, "'")
      .replace(/ /g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // ~40 chars of context around the hit, shown in the "why" tooltip.
  function snippetAround(text, index, length, pad = 40) {
    const start = Math.max(0, index - pad);
    const end = Math.min(text.length, index + length + pad);
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  // Returns every rule that matched (first hit per rule).
  function findMatches(text, rules = RULES) {
    const clean = normalize(text);
    const matches = [];
    for (const rule of rules) {
      const m = rule.re.exec(clean);
      if (m) {
        matches.push({
          ruleId: rule.id,
          category: rule.category,
          label: rule.label,
          matchedText: m[0],
          snippet: snippetAround(clean, m.index, m[0].length),
        });
      }
    }
    return matches;
  }

  function classify(text, rules = RULES) {
    const matches = findMatches(text, rules);
    for (const cat of CATEGORIES) {
      const decisive = matches.filter((m) => m.category === cat.id);
      if (decisive.length > 0) {
        return {
          status: cat.id,
          action: cat.action,
          matches,
          reason: `${cat.label}: matched ${decisive.map((m) => m.label).join(', ')}`,
        };
      }
    }
    // No signal never hides anything by default.
    return { status: 'unknown', action: 'none', matches, reason: 'Unknown: no sponsorship language found' };
  }

  return { CATEGORIES, RULES, normalize, findMatches, classify };
});
