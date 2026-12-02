// Run from the project root with: node --test
// Uses Node's built-in test runner (Node 18+), so no npm install is needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { classify } = require('../src/engine/sponsorship.js');

const status = (text) => classify(text).status;

test('hard negatives -> no-sponsorship (hide)', () => {
  const cases = [
    'We offer no sponsorship for this role.',
    'The company will not sponsor visas.',
    'We are unable to sponsor employment visas at this time.',
    'We will not be able to sponsor applicants.',
    'Candidates must be able to work without current or future sponsorship.',
    'U.S. citizens and green card holders only.',
    'Visa sponsorship is not available for this position.',
    'We can’t sponsor at this time.', // curly apostrophe, as LinkedIn often renders it
    'No H1B or OPT candidates.',
  ];
  for (const text of cases) {
    const r = classify(text);
    assert.equal(r.status, 'no-sponsorship', text);
    assert.equal(r.action, 'hide', text);
  }
});

test('U.S. citizens only -> citizenship (hide)', () => {
  for (const text of [
    'Applicant must be a U.S. citizen.',
    'Must be a US citizen.',
    'Applicants must be U.S. citizens due to contract requirements.',
    'Candidates are required to hold U.S. citizenship.',
    'Must be a citizen of the United States.',
    'This position requires U.S. citizenship.',
    'U.S. Citizenship is required.',
    'Open to US citizens only.',
    'Only U.S. citizens will be considered.',
    'USC only, no C2C.',
    'Active Secret clearance required.',
    'TS/SCI with polygraph.',
    'Ability to obtain and maintain a DoD security clearance.',
    'Active security clearance preferred.',
  ]) {
    const r = classify(text);
    assert.equal(r.status, 'citizenship', text);
    assert.equal(r.action, 'hide', text);
  }
});

test('citizen OR green card -> no-sponsorship, not citizenship', () => {
  for (const text of [
    'Must be a U.S. citizen or permanent resident.',
    'This role requires U.S. citizenship or lawful permanent residency.',
    'Must be a U.S. Citizen, U.S. national, or Green Card holder.',
    'USC/GC only.',
  ]) {
    assert.equal(status(text), 'no-sponsorship', text);
  }
});

test('citizenship beats positives', () => {
  assert.equal(status('Must be a U.S. citizen. H-1B holders need not apply.'), 'citizenship');
});

test('negated citizenship / clearance wording stays unknown', () => {
  for (const text of [
    'No security clearance required.',
    'This role does not require a security clearance.',
    'Security clearance is not required.',
    'Candidates are not required to be U.S. citizens.',
    'We hire without regard to race, religion, national origin, or citizenship status.',
  ]) {
    assert.equal(status(text), 'unknown', text);
  }
});

test('ITAR / export control -> restricted (hide)', () => {
  for (const text of [
    'This position requires access to ITAR controlled data.',
    'Applicants must be a U.S. Person as defined by 22 CFR 120.15.',
    'This role involves export controlled technology.',
    'Subject to export-control regulations.',
  ]) {
    assert.equal(status(text), 'restricted', text);
  }
});

test('positives -> sponsorship (highlight)', () => {
  for (const text of [
    'Visa sponsorship available for qualified candidates.',
    'We sponsor H-1B visas.',
    'H1B transfers welcome.',
    'Students on OPT or CPT are encouraged to apply.',
    'STEM OPT eligible.',
  ]) {
    const r = classify(text);
    assert.equal(r.status, 'sponsorship', text);
    assert.equal(r.action, 'highlight', text);
  }
});

test('negatives win over positives', () => {
  assert.equal(status('We do not sponsor H-1B visas.'), 'no-sponsorship');
  assert.equal(status('No visa sponsorship provided.'), 'no-sponsorship');
});

test('no signal -> unknown, never hidden', () => {
  const r = classify('Develop firmware in C for STM32 microcontrollers using FreeRTOS.');
  assert.equal(r.status, 'unknown');
  assert.equal(r.action, 'none');
  assert.equal(status(''), 'unknown');
  assert.equal(status(null), 'unknown');
});

test('false-positive traps stay unknown', () => {
  for (const text of [
    'Optional: experience optimizing power consumption.', // "opt" inside words
    'Users can opt in to telemetry.',                      // lowercase "opt"
    'Hobbies like guitar are a plus.',                     // "itar" inside "guitar"
    'Tell us personally why you want this job.',           // "us person" across a word boundary
    'Will you now or in the future require sponsorship?',  // application question, not a policy
  ]) {
    assert.equal(status(text), 'unknown', text);
  }
});

test('"will not" + 3-word window does not cross sentences', () => {
  assert.equal(status('We do not discriminate. We sponsor H-1B visas.'), 'sponsorship');
});

test('reads the sentence: visa terms under a negation are a "no"', () => {
  for (const text of [
    // Reported: Eaton posting, marked "Sponsorship mentioned" before this fix.
    'Eaton will not support any CPT, OPT, or STEM OPT plans, F-1 to H-1B, H-1B…',
    'Eaton will not support any CPT, OPT, or STEM OPT plans, F-1 to H-1B, H-1B cap exempt, or H-1B transfers, O-1, E-3, TN, or any other non-immigrant visa status for this position.',
    'We cannot consider candidates on OPT or CPT.',
    'This position is not eligible for visa sponsorship.',
    'We are not able to offer H-1B support for this role.',
    'No relocation or visa sponsorship.',
    'OPT/CPT candidates will not be considered.',
    'H-1B transfers are not accepted.',
    'Sponsorship will not be provided for this role.',
    'Candidates requiring sponsorship will not be considered.',
    'H-1B holders need not apply.',
  ]) {
    const r = classify(text);
    assert.equal(r.status, 'no-sponsorship', text);
    assert.equal(r.matches.filter((m) => m.category === 'sponsorship').length, 0,
      `no positive should survive in a "no" sentence: ${text}`);
  }
});

test('the Eaton match quotes the negating phrase', () => {
  const r = classify('Great culture. Eaton will not support any CPT, OPT, or STEM OPT plans, F-1 to H-1B, H-1B…');
  const hit = r.matches.find((m) => m.ruleId === 'negated-visa');
  assert.equal(hit.matchedText, 'will not support any CPT');
  assert.ok(hit.snippet.startsWith('Eaton will not support'), 'snippet is the sentence, not the one before it');
});

test('a "not" elsewhere in the sentence does not flip a real positive', () => {
  for (const text of [
    'While we do not offer relocation, we do sponsor H-1B visas.',
    'We not only sponsor H-1B visas but also help with green cards.',
    'No matter your visa status, we support OPT and CPT students.',
    'This is not a remote role. We sponsor H-1B visas for qualified candidates.',
    'Do you now or will you in the future require visa sponsorship? We sponsor H-1B.',
    'We do not discriminate based on immigration status. We sponsor H-1B visas.',
  ]) {
    assert.equal(status(text), 'sponsorship', text);
  }
  assert.equal(status('Eaton does not discriminate based on immigration status.'), 'unknown');
});

test('sentences split on lines and punctuation, not on "U.S." or "e.g."', () => {
  const { splitSentences } = require('../src/engine/sponsorship.js');
  assert.deepEqual(
    splitSentences('Must be a U.S. citizen. Experience with RTOS, e.g. FreeRTOS, is a plus!\n• No visa sponsorship'),
    ['Must be a U.S. citizen.', 'Experience with RTOS, e.g. FreeRTOS, is a plus!', 'No visa sponsorship'],
  );
  assert.equal(status('Must be a U.S. citizen. Green card holders are not eligible.'), 'citizenship');
});

test('reason and snippet name the matched rule', () => {
  const r = classify('Great team. Unfortunately we will not sponsor visas for this role. Apply now!');
  assert.match(r.reason, /No sponsorship/);
  assert.match(r.reason, /will not sponsor/);
  const hit = r.matches.find((m) => m.ruleId === 'will-not-sponsor');
  assert.ok(hit.snippet.includes('will not sponsor'));
});
