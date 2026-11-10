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
    'Applicant must be a U.S. citizen.',
    'Must be a US citizen.',
    'U.S. citizens and green card holders only.',
    'Visa sponsorship is not available for this position.',
    'We can’t sponsor at this time.', // curly apostrophe, as LinkedIn often renders it
  ];
  for (const text of cases) {
    const r = classify(text);
    assert.equal(r.status, 'no-sponsorship', text);
    assert.equal(r.action, 'hide', text);
  }
});

test('ITAR / export control / clearance -> restricted (hide)', () => {
  for (const text of [
    'This position requires access to ITAR controlled data.',
    'Applicants must be a U.S. Person as defined by 22 CFR 120.15.',
    'Active security clearance preferred.',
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

test('reason and snippet name the matched rule', () => {
  const r = classify('Great team. Unfortunately we will not sponsor visas for this role. Apply now!');
  assert.match(r.reason, /No sponsorship/);
  assert.match(r.reason, /will not sponsor/);
  const hit = r.matches.find((m) => m.ruleId === 'will-not-sponsor');
  assert.ok(hit.snippet.includes('will not sponsor'));
});
