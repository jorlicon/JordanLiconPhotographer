const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/../assets/inquiry-form.js', 'utf8');

function fixture(reply, options = {}) {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.attributes = {}; }
    setAttribute(k, v) { this.attributes[k] = v; }
    removeAttribute(k) { delete this.attributes[k]; }
    addEventListener(k, v) { this.listeners[k] = v; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); }
    focus() { this.focused = true; }
    select() { this.selected = true; }
  }
  const form = new Element('form');
  form.id = 'test-inquiry';
  const fields = [['Name', 'Jane Test'], ['Email', 'test@example.com'], ['Message', options.message || 'Test <script> is plain text'], ['_subject', 'Project inquiry'], ['utm_campaign', 'private-attribution']];
  const button = new Element('button');
  form.elements = { namedItem: name => ({type: name === 'utm_campaign' || name.startsWith('_') ? 'hidden' : 'text'}) };
  form.querySelector = () => button;
  const document = {readyState: 'complete', querySelectorAll: () => [form], createElement: tag => new Element(tag)};
  const store = new Map([['jlp_lead_context', JSON.stringify({form_name: 'project-inquiry', utm_source: 'qa'})]]);
  const state = {calls: 0, redirects: [], copied: null};
  class FormData {
    constructor() { this.values = fields; }
    forEach(fn) { fields.forEach(([k, v]) => fn(v, k)); }
    [Symbol.iterator]() { return fields[Symbol.iterator](); }
  }
  const context = {
    document, FormData, AbortController,
    sessionStorage: {getItem: k => store.get(k), setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k)},
    location: {origin: 'https://example.test', pathname: '/architecture.html', assign: p => state.redirects.push(p)},
    navigator: {clipboard: {writeText: async value => { if (options.clipboardError) throw Error('Denied'); state.copied = value; }}},
    fetch: async (url, init) => { state.calls++; state.url = url; state.payload = JSON.parse(init.body); return reply(init); },
    setTimeout: fn => { state.timeout = fn; return 1; }, clearTimeout: () => {}
  };
  vm.runInNewContext(source, context);
  const recovery = form.children[0];
  const [note, actions, status, details] = recovery.children;
  const [email, copy] = actions.children;
  return {form, button, store, state, note, status, details, email, copy, submit: () => form.listeners.submit({preventDefault() {}})};
}

(async () => {
  const failure = fixture(async () => ({ok: false, status: 521}));
  await failure.submit();
  assert.equal(failure.state.calls, 1);
  assert.deepEqual(failure.state.redirects, []);
  assert.equal(failure.store.has('jlp_lead_context'), false);
  assert.match(failure.status.textContent, /Delivery could not be confirmed/);
  assert.equal(failure.details.hidden, false);
  assert.equal(failure.button.disabled, false);
  assert.match(failure.details.value, /Jane Test/);
  assert.doesNotMatch(failure.details.value, /private-attribution|_subject/);
  assert.match(failure.details.value, /<script>/);
  assert.equal(failure.email.tag, 'button');
  assert.equal(failure.email.href, undefined);
  failure.email.listeners.click();
  assert.match(decodeURIComponent(failure.state.redirects[0]), /mailto:info@jordanliconphotography.com/);
  assert.match(decodeURIComponent(failure.state.redirects[0]), /test@example.com/);
  await failure.copy.listeners.click();
  assert.equal(failure.state.copied, failure.details.value);

  for (const success of [true, 'true']) {
    const accepted = fixture(async () => ({ok: true, json: async () => ({success})}));
    await accepted.submit();
    assert.deepEqual(accepted.state.redirects, ['/success.html']);
    assert.equal(JSON.parse(accepted.store.get('jlp_lead_context')).form_name, 'project-inquiry');
    assert.equal(accepted.state.payload.Name, 'Jane Test');
    assert.equal(accepted.state.url, 'https://formsubmit.co/ajax/info@jordanliconphotography.com');
  }
  for (const response of [
    {ok: true, json: async () => ({success: false})},
    {ok: true, json: async () => ({success: 'false'})},
    {ok: true, json: async () => { throw Error('HTML response'); }}
  ]) {
    const rejected = fixture(async () => response);
    await rejected.submit();
    assert.deepEqual(rejected.state.redirects, []);
    assert.equal(rejected.store.has('jlp_lead_context'), false);
  }
  const timeout = fixture(init => new Promise((resolve, reject) => init.signal.addEventListener('abort', () => reject(Error('Timeout')))));
  const first = timeout.submit();
  await timeout.submit();
  assert.equal(timeout.state.calls, 1);
  timeout.state.timeout();
  await first;
  assert.match(timeout.status.textContent, /Delivery could not be confirmed/);

  const long = fixture(async () => ({ok: false, status: 521}), {message: 'a'.repeat(4000), clipboardError: true});
  await long.submit();
  long.email.listeners.click();
  assert.ok(long.state.redirects[0].length < 1800);
  assert.ok(long.details.value.length > 4000);
  await long.copy.listeners.click();
  assert.equal(long.details.selected, true);
  assert.equal(long.details.hidden, false);
  assert.doesNotMatch(source, /gtag\(|generate_lead|console\.log|localStorage/);
  console.log('Passed: 521, success responses, rejected responses, malformed JSON, timeout, duplicate submit, email/copy fallback, long briefs, and no false lead events.');
})().catch(error => {console.error(error); process.exitCode = 1;});
