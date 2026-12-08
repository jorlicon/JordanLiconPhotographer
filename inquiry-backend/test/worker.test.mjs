import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker, {acceptInquiry, deliverOne, retryPending, normalize} from '../src/worker.js';

const NOW = 1796660000;
const schema = readFileSync(new URL('../migrations/0001_inquiries.sql', import.meta.url), 'utf8');
function database() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(schema);
  return {sql, prepare(query) {
    const statement = sql.prepare(query);
    const bind = values => ({
      bind: (...params) => bind(params),
      first: async () => statement.get(...values) || null,
      all: async () => ({results: statement.all(...values)}),
      run: async () => ({meta: {changes: statement.run(...values).changes}})
    });
    return bind([]);
  }};
}
function fixture(options = {}) {
  const db = database();
  const calls = [], tasks = [];
  const env = {DB: db, ALLOWED_ORIGINS: 'https://www.jordanliconphotography.com', TURNSTILE_SITE_KEY: 'test-public-key', TURNSTILE_SECRET: 'test-only-not-a-secret', RESEND_API_KEY: 're_test_only_not_a_real_key', EMAIL_FROM: 'Website <test@example.com>'};
  const fetcher = async (url, init) => {
    calls.push({url, init});
    if (url.includes('/siteverify')) return Response.json(options.challenge || {success: true, hostname: 'www.jordanliconphotography.com', action: 'inquiry'});
    assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM inquiries').get().n, 1, 'inquiry must be stored before email');
    if (options.providerFails) return Response.json({error: 'unavailable'}, {status: 503});
    if (options.providerThrows) throw Error('Network unavailable');
    return Response.json({id: 'test-email-id'});
  };
  const ctx = {waitUntil: promise => tasks.push(promise)};
  return {env, db, fetcher, calls, ctx, tasks, flush: () => Promise.all(tasks)};
}
function data(overrides = {}) {
  return {form_source: 'homepage', inquiry_id: crypto.randomUUID(), Name: 'Test Client', Email: 'client@example.com', Phone: '9155550100', 'Project Type': 'Executive headshots', Message: 'A test brief', 'cf-turnstile-response': 'test-challenge', ...overrides};
}
function request(payload, options = {}) {
  return new Request('https://www.jordanliconphotography.com/api/inquiries', {method: 'POST', headers: {Origin: options.origin || 'https://www.jordanliconphotography.com', 'Content-Type': options.type || 'application/json', 'CF-Connecting-IP': '192.0.2.1'}, body: options.body ?? JSON.stringify(payload)});
}
async function rejectStatus(fn, expected) { await assert.rejects(fn, error => error.status === expected); }

test('save first, acknowledge with reference, then notify fixed recipient', async () => {
  const f = fixture(); const payload = data();
  const response = await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW);
  assert.equal(response.status, 201);
  assert.equal((await response.json()).reference, payload.inquiry_id);
  await f.flush();
  const row = f.db.sql.prepare('SELECT * FROM inquiries').get();
  assert.equal(row.notification_status, 'sent');
  const mail = f.calls.find(call => call.url.includes('api.resend.com'));
  const message = JSON.parse(mail.init.body);
  assert.deepEqual(message.to, ['info@jordanliconphotography.com']);
  assert.equal(message.reply_to, 'client@example.com');
  assert.equal(mail.init.headers['Idempotency-Key'], 'jlp-inquiry/' + payload.inquiry_id);
});
test('email outage preserves an accepted inquiry for retry', async () => {
  const f = fixture({providerFails: true});
  assert.equal((await acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW)).status, 201);
  await f.flush();
  const row = f.db.sql.prepare('SELECT * FROM inquiries').get();
  assert.equal(row.notification_status, 'pending');
  assert.equal(row.attempts, 1);
  assert.equal(row.next_attempt_at, NOW + 60);
  assert.equal(row.last_error, 'provider_http_503');
});
test('database failure never acknowledges success', async () => {
  const f = fixture();
  f.env.DB = {prepare() {throw Error('Database unavailable');}};
  await assert.rejects(acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW), /Database unavailable/);
  assert.equal(f.tasks.length, 0);
  assert.equal(f.calls.length, 0);
});
test('retries of the same accepted inquiry do not create duplicate records or emails', async () => {
  const f = fixture(); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  const duplicate = await acceptInquiry(request({...payload, 'cf-turnstile-response': ''}), f.env, f.ctx, f.fetcher, NOW + 1);
  assert.equal((await duplicate.json()).duplicate, true);
  assert.equal(f.db.sql.prepare('SELECT COUNT(*) AS n FROM inquiries').get().n, 1);
  assert.equal(f.calls.filter(call => call.url.includes('api.resend.com')).length, 1);
  await rejectStatus(() => acceptInquiry(request({...payload, Message: 'Changed brief'}), f.env, f.ctx, f.fetcher, NOW + 2), 409);
});
test('notification retries keep a stable payload and provider idempotency key', async () => {
  const f = fixture({providerFails: true}); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  await retryPending(f.env, f.fetcher, NOW + 61);
  const messages = f.calls.filter(call => call.url.includes('api.resend.com'));
  assert.equal(messages.length, 2);
  assert.equal(messages[0].init.body, messages[1].init.body);
  assert.equal(messages[0].init.headers['Idempotency-Key'], messages[1].init.headers['Idempotency-Key']);
});
test('leases prevent concurrent notification sends', async () => {
  const f = fixture({providerFails: true}); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  await Promise.all([deliverOne(f.env, payload.inquiry_id, f.fetcher, NOW + 61), deliverOne(f.env, payload.inquiry_id, f.fetcher, NOW + 61)]);
  assert.equal(f.calls.filter(call => call.url.includes('api.resend.com')).length, 2);
});
test('stops retries before provider deduplication expires and keeps the inquiry', async () => {
  const f = fixture({providerFails: true}); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  await deliverOne(f.env, payload.inquiry_id, f.fetcher, NOW + 23 * 3600);
  assert.equal(f.db.sql.prepare('SELECT notification_status FROM inquiries').get().notification_status, 'needs_attention');
  assert.equal(f.calls.filter(call => call.url.includes('api.resend.com')).length, 1);
});
test('rejects missing, invalid, wrong-host, or wrong-action spam checks', async () => {
  for (const challenge of [{success: false}, {success: true, hostname: 'evil.example', action: 'inquiry'}, {success: true, hostname: 'www.jordanliconphotography.com', action: 'other'}]) {
    const f = fixture({challenge});
    await rejectStatus(() => acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW), 400);
    assert.equal(f.db.sql.prepare('SELECT COUNT(*) AS n FROM inquiries').get().n, 0);
  }
  const f = fixture();
  await rejectStatus(() => acceptInquiry(request(data({'cf-turnstile-response': ''})), f.env, f.ctx, f.fetcher, NOW), 400);
});
test('rejects foreign origins, malformed JSON, oversized bodies, bad field types, and header injection', async () => {
  const f = fixture();
  await rejectStatus(() => acceptInquiry(request(data(), {origin: 'https://evil.example'}), f.env, f.ctx, f.fetcher, NOW), 403);
  await rejectStatus(() => acceptInquiry(request({}, {body: '{bad'}), f.env, f.ctx, f.fetcher, NOW), 400);
  await rejectStatus(() => acceptInquiry(request({}, {body: 'a'.repeat(17000)}), f.env, f.ctx, f.fetcher, NOW), 413);
  for (const change of [{Email: 'bad'}, {Email: 'a@b.com\nBcc:x@y.com'}, {Name: ['bad']}, {Name: 'A\nB'}, {_honey: 'spam'}, {inquiry_id: 'not-a-uuid'}]) {
    await rejectStatus(() => acceptInquiry(request(data(change)), f.env, f.ctx, f.fetcher, NOW), 400);
  }
});
test('preserves architecture selections in URL-encoded submissions', async () => {
  const f = fixture(); const payload = data({form_source: 'architecture', name: 'Architect', Name: undefined, email: 'architect@example.com', Email: undefined, project_type: 'Institutional', message: 'Eight finished images', Message: undefined, 'needs[]': ['Interiors', 'Drone / aerial']});
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (value === undefined) continue;
    for (const entry of Array.isArray(value) ? value : [value]) params.append(key, entry);
  }
  await acceptInquiry(request({}, {type: 'application/x-www-form-urlencoded', body: params.toString()}), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  const stored = JSON.parse(f.db.sql.prepare('SELECT payload FROM inquiries').get().payload);
  assert.deepEqual(stored.details.coverage, ['Drone / aerial', 'Interiors']);
  assert.equal(stored.email, 'architect@example.com');
});
test('corporate required team details and architecture required message are checked', () => {
  assert.throws(() => normalize(data({form_source: 'corporate'})), /team size/);
  assert.throws(() => normalize(data({form_source: 'architecture', Message: '', project_type: 'Architecture'})), /project details/);
  assert.equal(normalize(data({form_source: 'corporate', project_details: '18 people, January'})).details.team_details, '18 people, January');
});
test('rate limits failed attempts without storing raw IP addresses', async () => {
  const f = fixture({challenge: {success: false}});
  for (let n = 0; n < 10; n++) await rejectStatus(() => acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW), 400);
  await rejectStatus(() => acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW), 429);
  const row = f.db.sql.prepare('SELECT * FROM rate_limits').get();
  assert.equal(row.requests, 11);
  assert.equal(row.client_hash.length, 64);
  assert.ok(!JSON.stringify(row).includes('192.0.2.1'));
});
test('public routes expose no saved inquiries or secrets', async () => {
  const f = fixture();
  const health = await worker.fetch(new Request('https://www.jordanliconphotography.com/api/inquiries/health'), f.env, f.ctx);
  assert.equal(health.status, 200);
  const text = await health.text();
  assert.doesNotMatch(text, /test-only|client@example|payload|fingerprint/);
  assert.equal(health.headers.get('Cache-Control'), 'no-store');
  assert.equal((await worker.fetch(new Request('https://www.jordanliconphotography.com/api/inquiries/admin'), f.env, f.ctx)).status, 404);
  assert.equal((await worker.fetch(new Request('https://www.jordanliconphotography.com/api/inquiries'), f.env, f.ctx)).status, 405);
});

test('recovers a crashed eighth attempt without blocking later retry batches', async () => {
  const f = fixture({providerFails: true}); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  f.db.sql.prepare("UPDATE inquiries SET attempts = 8, lease_until = ?, notification_status = 'pending'").run(NOW + 5);
  await retryPending(f.env, f.fetcher, NOW + 61);
  const row = f.db.sql.prepare('SELECT * FROM inquiries').get();
  assert.equal(row.notification_status, 'needs_attention');
  assert.equal(row.last_error, 'retry_attempts_exhausted');
});
test('an expired sender cannot overwrite a newer successful attempt', async () => {
  const f = fixture({providerFails: true}); const payload = data();
  await acceptInquiry(request(payload), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  let release, entered;
  const inFlight = new Promise(resolve => { entered = resolve; });
  const oldFetcher = async () => { entered(); return new Promise(resolve => { release = resolve; }); };
  const old = deliverOne(f.env, payload.inquiry_id, oldFetcher, NOW + 61);
  await inFlight;
  await deliverOne(f.env, payload.inquiry_id, async () => Response.json({id: 'new-email-id'}), NOW + 152);
  release(Response.json({error: 'late failure'}, {status: 503}));
  await old;
  const row = f.db.sql.prepare('SELECT * FROM inquiries').get();
  assert.equal(row.notification_status, 'sent');
  assert.equal(row.provider_id, 'new-email-id');
});

test('health reports delayed notifications without exposing inquiry details', async () => {
  const f = fixture({providerFails: true});
  await acceptInquiry(request(data()), f.env, f.ctx, f.fetcher, NOW); await f.flush();
  const response = await worker.fetch(new Request('https://www.jordanliconphotography.com/api/inquiries/health'), f.env, f.ctx);
  assert.equal(response.status, 503);
  const result = await response.text();
  assert.match(result, /attention_required/);
  assert.doesNotMatch(result, /Test Client|client@example|reference|count/);
});
test('health rejects masked or malformed email credentials without disclosing them', async () => {
  const f=fixture();
  f.env.RESEND_API_KEY='masked-not-a-credential';
  const response=await worker.fetch(new Request('https://www.jordanliconphotography.com/api/inquiries/health'),f.env,f.ctx);
  assert.equal(response.status,503);
  const body=await response.text();
  assert.match(body,/not_configured/);
  assert.doesNotMatch(body,/masked-not-a-credential/);
});
