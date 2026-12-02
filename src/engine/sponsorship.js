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
  // Citizenship comes first because it is the strictest: it excludes green card holders too.
  const CATEGORIES = [
    { id: 'citizenship', label: 'U.S. citizenship required', action: 'hide' },
    { id: 'no-sponsorship', label: 'No sponsorship', action: 'hide' },
    { id: 'restricted', label: 'ITAR / export control', action: 'hide' },
    { id: 'sponsorship', label: 'Sponsorship mentioned', action: 'highlight' },
  ];

  // Shared regex pieces, composed with new RegExp() so the citizenship rules stay readable.
  // "U.S." / "US" / "U. S." / "USA" / "United States"
  const US = String.raw`(?:U\.?\s?S\.?(?:A\.?)?|United\s+States)`;
  // "U.S. citizen or permanent resident" means citizen OR green card: that's "no sponsorship", not
  // citizens-only. Citizens-only rules use this lookahead to step aside when a green card is mentioned
  // within the same sentence (roughly; "U.S." has periods, so we stop at ! ? ; instead of ".").
  const UNLESS_GREEN_CARD = String.raw`(?![^!?;]{0,60}\b(?:permanent\s+residen|green\s+card|LPR\b))`;
  const rx = (source) => new RegExp(source, 'i');

  // Regexes instead of plain substrings, so we can handle variants ("U.S."/"US", "won't"/"will not")
  // and avoid false hits ("OPT" inside "optional", "ITAR" inside "guitar").
  // Phase 2 replaces this hardcoded list with user-editable phrases.
  const RULES = [
    // --- U.S. citizens only ---
    { id: 'must-be-citizen', category: 'citizenship', label: '"must be a U.S. citizen"',
      // The lookbehind skips "not required to be a U.S. citizen".
      re: rx(String.raw`(?<!\bnot\s)\b(?:(?:must|required\s+to)\s+(?:be|hold|have|possess)\s+(?:an?\s+)?${US}\s+citizen(?:s|ship)?|must\s+be\s+(?:an?\s+)?citizens?\s+of\s+the\s+United\s+States)\b${UNLESS_GREEN_CARD}`) },
    { id: 'citizenship-required', category: 'citizenship', label: '"U.S. citizenship required"',
      re: rx(String.raw`\b(?:${US}\s+citizenship\s+(?:is\s+)?(?:required|mandatory)|requir(?:es?|ing)\s+(?:an?\s+)?${US}\s+citizenship)\b${UNLESS_GREEN_CARD}`) },
    { id: 'citizens-only', category: 'citizenship', label: '"U.S. citizens only"',
      re: rx(String.raw`\b(?:${US}\s+citizens?\s+only|only\s+(?:open\s+to\s+|available\s+to\s+)?${US}\s+citizens)\b${UNLESS_GREEN_CARD}`) },
    // Recruiter shorthand. Case-sensitive so "usc" in ordinary text can't match.
    { id: 'usc-only', category: 'citizenship', label: '"USC only"', re: /\bUSC\s+(?:only|required)\b/ },
    { id: 'security-clearance', category: 'citizenship', label: '"security clearance" (only U.S. citizens can hold one)',
      // Skips "no / not require a / without ... clearance" and "clearance is not required".
      re: rx(String.raw`(?<!\b(?:no|not|without)\b[^.;:]{0,25})\b(?:(?:active|current|security|secret|DoD|government|federal)\s+(?:security\s+)?clearance|TS\s*/\s*SCI)\b(?!\s+(?:is\s+)?not\s+(?:required|needed|necessary))`) },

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
    { id: 'citizen-or-green-card', category: 'no-sponsorship', label: '"U.S. citizen or green card holder"',
      re: rx(String.raw`\b${US}\s+citizen(?:s|ship)?\b(?=[^!?;]{0,60}\b(?:permanent\s+residen|green\s+card|LPR\b))`) },
    { id: 'usc-gc', category: 'no-sponsorship', label: '"USC/GC"', re: /\b(?:USC|GC)\s*(?:\/|,|&|or|and)\s*(?:USC|GC)\b/ },
    { id: 'green-card-only', category: 'no-sponsorship', label: '"green card holders only"',
      re: /\bgreen\s+card\s+holders?\s+only\b/i },
    // Case-sensitive like the OPT/CPT positives, so "no opt-out" can't match.
    { id: 'no-visa-types', category: 'no-sponsorship', label: '"no H-1B / OPT / CPT"',
      re: /\b(?:[Nn]o|NO)\s+(?:[Hh]-?1-?[Bb]|OPT|CPT|F-?1)s?\b/ },

    // --- ITAR / export control (U.S. persons = citizens AND green card holders) ---
    { id: 'itar', category: 'restricted', label: '"ITAR"', re: /\bITAR\b/i },
    { id: 'us-person', category: 'restricted', label: '"U.S. person" (citizen or green card)', re: /\bU\.?S\.?\s+persons?\b/i },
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
    let start = Math.max(0, index - pad);
    let end = Math.min(text.length, index + length + pad);
    // Snap to word boundaries so the snippet doesn't start or end mid-word ("…ue to contract").
    if (start > 0) {
      const space = text.indexOf(' ', start);
      if (space !== -1 && space < index) start = space + 1;
    }
    if (end < text.length) {
      const space = text.lastIndexOf(' ', end);
      if (space > index + length) end = space;
    }
    return (start > 0 ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
  }

  // ---------------------------------------------------------------------------
  // Sentence reading
  // ---------------------------------------------------------------------------
  // Fixed phrases miss negations like "Eaton will not support any CPT, OPT, or STEM OPT plans, F-1 to
  // H-1B…": no "sponsor" in sight, so OPT/CPT/H-1B used to count as POSITIVES. Instead, we read each
  // sentence: a negation tied to visa terms makes it a "no", and a "no" sentence can't count as a
  // positive. Working per sentence also keeps every rule from borrowing words across sentences.

  // A "." after these is not a sentence end: "U.S.", "e.g.", "Inc.". ("etc." is left out on purpose;
  // the split also requires the next sentence to start with a capital, which handles "etc. for this".)
  const ABBREVIATION = /(?:\b(?:[A-Za-z]\.){1,3}|\b(?:inc|ltd|co|corp|jr|sr|dr|mr|mrs|ms|vs|approx|dept)\.)$/i;

  // Lines and bullets first (LinkedIn keeps list items on their own lines), then sentence punctuation.
  function splitSentences(text) {
    const sentences = [];
    const lines = String(text || '').replace(/[‘’ʼ]/g, "'").split(/[\r\n•·]+/);
    for (const line of lines) {
      const clean = line.replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      const enders = /([.!?;])["”')\]]*\s+/g;
      let start = 0;
      for (let m = enders.exec(clean); m; m = enders.exec(clean)) {
        const end = m.index + m[0].length;
        if (m[1] !== ';') {
          if (!/[A-Z0-9"“(]/.test(clean[end] || '')) continue;
          if (m[1] === '.' && ABBREVIATION.test(clean.slice(start, m.index + 1))) continue;
        }
        sentences.push(clean.slice(start, end).trim());
        start = end;
      }
      if (start < clean.length) sentences.push(clean.slice(start).trim());
    }
    return sentences;
  }

  // Words with their positions. "OPT/CPT" -> OPT, CPT; "H-1B", "F-1", "can't" stay whole.
  function tokenize(sentence) {
    const tokens = [];
    const wordRe = /[A-Za-z0-9]+(?:[-'][A-Za-z0-9]+)*/g;
    let prevEnd = 0;
    for (let m = wordRe.exec(sentence); m; m = wordRe.exec(sentence)) {
      tokens.push({
        word: m[0],
        lower: m[0].toLowerCase(),
        start: m.index,
        end: m.index + m[0].length,
        afterComma: /[,:(—–]/.test(sentence.slice(prevEnd, m.index)),
      });
      prevEnd = m.index + m[0].length;
    }
    return tokens;
  }

  // Visa vocabulary. Acronyms are case-sensitive ("OPT" yes, "opt in" no); words are not.
  const VISA_ACRONYM = /^(?:OPT|CPT|EAD|TN|E-?3|O-?1|L-?1|J-?1|H-?4|F-?1)$/;
  const VISA_WORD = /^(?:h-?1-?bs?|visas?|sponsor(?:s|ed|ing|ship|ships)?|immigration|non-?immigrant)$/i;
  const isVisaTerm = (tok) => VISA_ACRONYM.test(tok.word) || VISA_WORD.test(tok.word);

  const NEGATIONS = new Set(['not', 'no', 'never', 'cannot', 'unable', 'ineligible']);
  // "not only", "no matter", "no later than" don't negate what follows.
  const NOT_A_NEGATION_BEFORE = new Set(['only', 'just', 'limited', 'necessarily', 'matter', 'doubt',
    'problem', 'question', 'less', 'later', 'more']);
  // A new clause starts here, so a negation before it doesn't reach past it:
  // "While we do not offer relocation, we do sponsor H-1B" -> the ", we" ends the "not".
  const CONTRAST = new Set(['but', 'however', 'though', 'although', 'yet', 'except', 'instead', 'rather', 'whereas', 'while']);
  const SUBJECTS = new Set(['we', 'you', 'they', 'our', 'it', 'i', 'he', 'she']);
  // "OPT candidates will not be CONSIDERED", "H-1B transfers are not ACCEPTED".
  const OUTCOMES = new Set(['available', 'offered', 'provided', 'supported', 'accepted', 'considered', 'eligible',
    'possible', 'sponsored', 'permitted', 'allowed', 'option', 'entertained', 'granted', 'apply', 'sponsor']);
  // Pulled into the quoted phrase for readability: "will not support", not "not support".
  const AUXILIARIES = new Set(['will', 'would', 'do', 'does', 'did', 'is', 'are', 'was', 'were', 'can', 'could',
    'may', 'might', 'shall', 'should', 'must', 'am', 'be', 'been']);

  const PRE_WINDOW = 8;    // "will not support any CPT": negation, then up to 8 words, then a visa term
  const NO_WINDOW = 3;     // bare "no" is vaguer, so it must be close: "no visa sponsorship"
  const POST_WINDOW = 6;   // visa term, then up to 6 words, then "not" + outcome

  function isNegation(tokens, i) {
    const tok = tokens[i];
    if (!NEGATIONS.has(tok.lower) && !tok.lower.endsWith("n't")) return false;
    const next = tokens[i + 1];
    return !(next && NOT_A_NEGATION_BEFORE.has(next.lower));
  }

  const isClauseBreak = (tok) => CONTRAST.has(tok.lower) || (tok.afterComma && SUBJECTS.has(tok.lower));

  // Equal-opportunity boilerplate ("we do not discriminate based on immigration status") negates
  // discrimination, not sponsorship.
  const EEO = /\b(?:discriminat\w*|equal\s+(?:employment\s+)?opportunity|regardless\s+of|without\s+regard)\b/i;

  // Finds a negation that governs a visa term in this sentence. Returns { start, end } offsets of the
  // phrase (e.g. "will not support any CPT"), or null.
  function findNegatedVisa(sentence) {
    if (EEO.test(sentence)) return null;
    const t = tokenize(sentence);
    for (let i = 0; i < t.length; i++) {
      if (!isNegation(t, i)) continue;
      const from = ['not', 'never'].includes(t[i].lower) && i > 0 && AUXILIARIES.has(t[i - 1].lower) ? i - 1 : i;

      // Negation first: "will not support any CPT", "unable to consider OPT", "not eligible for visa sponsorship".
      const window = t[i].lower === 'no' ? NO_WINDOW : PRE_WINDOW;
      for (let j = i + 1; j < t.length && j - i <= window; j++) {
        if (isClauseBreak(t[j])) break;
        if (isVisaTerm(t[j])) return { start: t[from].start, end: t[j].end };
      }

      // Visa term first: "H-1B transfers are not accepted", "candidates requiring sponsorship will not be considered".
      if (t[i].lower === 'no') continue;
      const outcome = t.slice(i + 1, i + 4).find((tok) => OUTCOMES.has(tok.lower));
      if (!outcome) continue;
      for (let j = i - 1; j >= 0 && i - j <= POST_WINDOW; j--) {
        if (isClauseBreak(t[j + 1])) break;
        if (isVisaTerm(t[j])) return { start: t[j].start, end: outcome.end };
      }
    }
    return null;
  }

  const NEGATIVE_CATEGORIES = new Set(['citizenship', 'no-sponsorship', 'restricted']);

  function makeMatch(ruleId, category, label, sentence, index, matchedText) {
    // Wide padding: the snippet is (nearly) the whole sentence, so you can read it in context.
    return { ruleId, category, label, matchedText, snippet: snippetAround(sentence, index, matchedText.length, 120) };
  }

  // Returns every rule that matched (first hit per rule), in document order.
  function findMatches(text, rules = RULES) {
    const matches = [];
    const seen = new Set();
    for (const sentence of splitSentences(text)) {
      const found = [];
      for (const rule of rules) {
        const m = rule.re.exec(sentence);
        if (m) found.push(makeMatch(rule.id, rule.category, rule.label, sentence, m.index, m[0]));
      }
      if (!found.some((f) => NEGATIVE_CATEGORIES.has(f.category))) {
        const neg = findNegatedVisa(sentence);
        if (neg) {
          const phrase = sentence.slice(neg.start, neg.end);
          found.push(makeMatch('negated-visa', 'no-sponsorship', `"${phrase}"`, sentence, neg.start, phrase));
        }
      }
      // A sentence that says "no" can't also be a "yes": in "will not support any CPT, OPT…",
      // the OPT/CPT mentions are the things they won't support.
      const saysNo = found.some((f) => NEGATIVE_CATEGORIES.has(f.category));
      for (const f of found) {
        if (saysNo && f.category === 'sponsorship') continue;
        if (seen.has(f.ruleId)) continue;
        seen.add(f.ruleId);
        matches.push(f);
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

  return { CATEGORIES, RULES, normalize, splitSentences, findNegatedVisa, findMatches, classify };
});
