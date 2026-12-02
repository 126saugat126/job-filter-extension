// Run from the project root with: node --test
const test = require('node:test');
const assert = require('node:assert/strict');
const tf = require('../src/engine/timefilter.js');

const params = (url) => new URL(url).searchParams;

test('toSeconds converts amount + unit, rejects junk', () => {
  assert.equal(tf.toSeconds(30, 'minutes'), 1800);
  assert.equal(tf.toSeconds('2', 'hours'), 7200);
  assert.equal(tf.toSeconds(1, 'days'), 86400);
  assert.equal(tf.toSeconds('', 'minutes'), null);
  assert.equal(tf.toSeconds(0, 'minutes'), null);
  assert.equal(tf.toSeconds(-5, 'minutes'), null);
  assert.equal(tf.toSeconds('abc', 'minutes'), null);
  assert.equal(tf.toSeconds(5, 'weeks'), null);
});

test('splitSeconds and describe pick the largest even unit', () => {
  assert.deepEqual(tf.splitSeconds(1800), { amount: 30, unit: 'minutes' });
  assert.deepEqual(tf.splitSeconds(7200), { amount: 2, unit: 'hours' });
  assert.deepEqual(tf.splitSeconds(86400), { amount: 1, unit: 'days' });
  assert.deepEqual(tf.splitSeconds(5400), { amount: 90, unit: 'minutes' });
  assert.equal(tf.describe(60), '1 minute');
  assert.equal(tf.describe(1800), '30 minutes');
  assert.equal(tf.describe(3600), '1 hour');
});

test('buildSearchUrl: fresh search with a minutes window', () => {
  const url = tf.buildSearchUrl({ keywords: 'embedded firmware', location: 'United States', seconds: 1800 });
  const u = new URL(url);
  assert.equal(u.origin + u.pathname, 'https://www.linkedin.com/jobs/search/');
  assert.equal(u.searchParams.get('keywords'), 'embedded firmware');
  assert.equal(u.searchParams.get('location'), 'United States');
  assert.equal(u.searchParams.get('f_TPR'), 'r1800');
  assert.equal(u.searchParams.get('sortBy'), 'DD');
  assert.ok(url.includes('keywords=embedded%20firmware'), 'spaces encoded as %20, not +');
});

test('buildSearchUrl: "C++" survives encoding', () => {
  const url = tf.buildSearchUrl({ keywords: 'C++ firmware', seconds: 600 });
  assert.equal(params(url).get('keywords'), 'C++ firmware');
});

test('buildSearchUrl: any time + relevance sort omits f_TPR and sortBy', () => {
  const p = params(tf.buildSearchUrl({ keywords: 'firmware', seconds: null, mostRecent: false }));
  assert.equal(p.has('f_TPR'), false);
  assert.equal(p.has('sortBy'), false);
});

test('buildSearchUrl: refining keeps other filters, drops selection + paging', () => {
  const current = 'https://www.linkedin.com/jobs/search/?keywords=firmware&location=Texas&geoId=102748797'
    + '&f_E=2&f_WT=2&f_TPR=r86400&currentJobId=4012345678&start=25';
  const p = params(tf.buildSearchUrl({ keywords: 'firmware', location: 'Texas', seconds: 3600 }, current));
  assert.equal(p.get('f_E'), '2');
  assert.equal(p.get('f_WT'), '2');
  assert.equal(p.get('geoId'), '102748797', 'location unchanged, so geoId kept');
  assert.equal(p.get('f_TPR'), 'r3600', 'old window replaced');
  assert.equal(p.has('currentJobId'), false);
  assert.equal(p.has('start'), false);
});

test('buildSearchUrl: changing location drops the stale geoId', () => {
  const current = 'https://www.linkedin.com/jobs/search/?keywords=firmware&location=Texas&geoId=102748797';
  const p = params(tf.buildSearchUrl({ keywords: 'firmware', location: 'California', seconds: 600 }, current));
  assert.equal(p.get('location'), 'California');
  assert.equal(p.has('geoId'), false);
});

test('buildSearchUrl: SDUI layout and non-search pages', () => {
  const sdui = 'https://www.linkedin.com/jobs/search-results/?keywords=rtos&f_E=2';
  const fromSdui = new URL(tf.buildSearchUrl({ keywords: 'rtos', seconds: 600 }, sdui));
  assert.equal(fromSdui.pathname, '/jobs/search/', 'always lands on the classic search path');
  assert.equal(fromSdui.searchParams.get('f_E'), '2');

  const fromFeed = params(tf.buildSearchUrl({ keywords: 'rtos', seconds: 600 }, 'https://www.linkedin.com/feed/?x=1'));
  assert.equal(fromFeed.has('x'), false, 'params from non-search pages are not copied');
});

test('buildSearchUrl: rejects out-of-range windows', () => {
  assert.throws(() => tf.buildSearchUrl({ seconds: 30 }), RangeError);
  assert.throws(() => tf.buildSearchUrl({ seconds: 31 * 86400 }), RangeError);
  assert.throws(() => tf.buildSearchUrl({ seconds: 90.5 }), RangeError);
});

test('parseSearchUrl reads both layouts and ignores other pages', () => {
  assert.deepEqual(
    tf.parseSearchUrl('https://www.linkedin.com/jobs/search/?keywords=firmware&location=Austin&f_TPR=r1800&sortBy=DD'),
    { keywords: 'firmware', location: 'Austin', seconds: 1800, mostRecent: true },
  );
  assert.deepEqual(
    tf.parseSearchUrl('https://www.linkedin.com/jobs/search-results/?keywords=rtos'),
    { keywords: 'rtos', location: '', seconds: null, mostRecent: false },
  );
  assert.equal(tf.parseSearchUrl('https://www.linkedin.com/feed/'), null);
  assert.equal(tf.parseSearchUrl('https://example.com/jobs/search/?keywords=x'), null);
  assert.equal(tf.parseSearchUrl('not a url'), null);
});

test('parsePostedAge reads LinkedIn posting times', () => {
  assert.equal(tf.parsePostedAge('1 minute ago'), 60);
  assert.equal(tf.parsePostedAge('Reposted 15 minutes ago'), 900);
  assert.equal(tf.parsePostedAge('Posted 2 hours ago'), 7200);
  assert.equal(tf.parsePostedAge('an hour ago'), 3600);
  assert.equal(tf.parsePostedAge('3 days ago'), 3 * 86400);
  assert.equal(tf.parsePostedAge('1 week ago'), 7 * 86400);
  assert.equal(tf.parsePostedAge('2 months ago'), 60 * 86400);
  assert.equal(tf.parsePostedAge('15m ago'), 900);
  assert.equal(tf.parsePostedAge('2h ago'), 7200);
  assert.equal(tf.parsePostedAge('1mo ago'), 30 * 86400);
  assert.equal(tf.parsePostedAge('Just now'), 0);
  assert.equal(tf.parsePostedAge(' · 45 minutes ago · Over 100 applicants'), 2700);
});

test('parsePostedAge ignores text that is not a posting time', () => {
  for (const text of ['Promoted', '25 applicants', 'Easy Apply', 'Posted on Dec 1', '5 days a week',
    'Founded 10 years', 'and ago', '', null]) {
    assert.equal(tf.parsePostedAge(text), null, String(text));
  }
});

test('isWithinWindow is inclusive and treats unknown as outside', () => {
  assert.equal(tf.isWithinWindow(3600, 3600), true);
  assert.equal(tf.isWithinWindow(3660, 3600), false);
  assert.equal(tf.isWithinWindow(0, 600), true);
  assert.equal(tf.isWithinWindow(null, 600), false);
});

test('round trip: build then parse', () => {
  const q = { keywords: 'embedded C', location: 'Remote', seconds: 900, mostRecent: true };
  assert.deepEqual(tf.parseSearchUrl(tf.buildSearchUrl(q)), q);
});
