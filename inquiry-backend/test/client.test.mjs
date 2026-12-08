import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const siteRoot = process.env.JLP_SITE_DIR ? resolve(process.env.JLP_SITE_DIR) : fileURLToPath(new URL('../../', import.meta.url));
const code = readFileSync(join(siteRoot, 'assets/inquiry-form.js'), 'utf8');
const reference = '65babc8f-4600-413a-99e8-097ed710c440';
async function fixture(options = {}) {
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.listeners = {}; this.dataset = {}; this.style = {}; this.attrs = {}; }
    setAttribute(k, v) { this.attrs[k] = v; }
    removeAttribute(k) { delete this.attrs[k]; }
    addEventListener(k, v) { this.listeners[k] = v; }
    append(...nodes) { this.children.push(...nodes); }
    appendChild(node) { this.append(node); }
    insertBefore(node, before) { this.children.splice(this.children.indexOf(before), 0, node); }
    focus() { this.focused = true; }
    select() { this.selected = true; }
  }
  const form = new Element('form'), submit = new Element('button');
  form.id = 'project-inquiry-form'; form.children = [submit];
  form.dataset.inquiryForm = options.source || 'homepage';
  form.querySelector = () => submit;
  const editable = [{name:'Name', disabled:false}, {name:'Message', disabled:false}, {name:'needs[]',type:'checkbox',value:'Interiors'}, {name:'needs[]',type:'checkbox',value:'Exteriors'}];
  form.querySelectorAll = () => editable;
  form.elements = {namedItem: name => ({type: ['form_source', 'cf-turnstile-response'].includes(name) ? 'hidden' : 'text'})};
  const fields = [['form_source', options.source || 'homepage'], ['Name', 'Test Client'], ['Email', 'test@example.com'], ['Phone', '9155550100'], ['Message', options.message || 'Test brief'], ['needs[]', 'Interiors'], ['needs[]', 'Drone / aerial']];
  const state = {posts: [], redirects: [], resets: 0};
  const storage = options.storage || new Map([['jlp_lead_context', JSON.stringify({form_name: 'project-inquiry', utm_source: 'client@example.com', referrer: 'https://example.com/?email=client@example.com'})]]);
  const challenge = {ready: () => {throw Error('Async Turnstile scripts must use their onload callback');}, render: (box, config) => {state.challengeBox = box; state.widget = config; if (!options.noToken) config.callback('test-token'); return 'widget-1';}, reset: () => {state.resets++;}};
  class FormData { forEach(fn) { fields.forEach(([key, value]) => fn(value, key)); } }
  const context = {
    window: {turnstile: challenge, addEventListener:(name,fn)=>{state[name]=fn;}},
    document: {readyState: 'complete', querySelectorAll: () => [form], createElement: tag => new Element(tag)},
    FormData, crypto, AbortController, AbortSignal,
    location: {origin: 'https://www.jordanliconphotography.com', pathname: options.pathname || '/', assign: href => state.redirects.push(href)},
    sessionStorage: {getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key)},
    navigator: {clipboard: {writeText: async value => { if (options.clipboardFails) throw Error('Denied'); state.copied = value; }}},
    setTimeout: () => 1, clearTimeout() {},
    fetch: async (url, init) => {
      if (url.endsWith('/config')) return {ok: true, json: async () => options.configFails ? {} : {sitekey: 'test-public-key'}};
      state.posts.push(JSON.parse(init.body));
      if (options.transport) return options.transport(url, init);
      return {ok: !options.sendFails, json: async () => options.sendFails ? {success: false, error: 'Unavailable'} : {success: true, reference}};
    }
  };
  if (options.dynamicLoader) {
    delete context.window.turnstile;
    context.document.head={appendChild:script=>{
      state.challengeScript=script;
      context.window.turnstile=challenge;
      context.window.jlpTurnstileLoaded();
    }};
  }
  form.reset = () => {state.formReset = true;};
  vm.runInNewContext(code, context);
  await new Promise(setImmediate);
  const recovery = form.children.find(el => el.children.some(child => child.tag === 'p'));
  const [note, actions, status, details] = recovery.children;
  const [email, copy] = actions.children;
  return {state, storage, fields, editable, form, submit, email, copy, status, details, send: () => form.listeners.submit({preventDefault() {}})};
}
test('acknowledges saved inquiries and preserves all coverage values', async () => {
  const f = await fixture(); await f.send();
  assert.equal(f.state.posts.length, 1);
  assert.deepEqual(f.state.posts[0]['needs[]'], ['Interiors', 'Drone / aerial']);
  assert.equal(f.state.posts[0]['cf-turnstile-response'], 'test-token');
  assert.match(f.state.posts[0].inquiry_id, /^[0-9a-f-]{36}$/);
  assert.equal(f.state.redirects[0], '/success.html?reference=' + reference);
  const context = JSON.parse(f.storage.get('jlp_lead_context'));
  assert.equal(context.accepted, true);
  assert.equal(context.reference, reference);
  assert.equal(context.utm_source, undefined);
  assert.equal(context.referrer, undefined);
  assert.doesNotMatch(JSON.stringify(context), /Test Client|test@example.com|9155550100|Test brief/);
});
test('loads Turnstile through its explicit onload callback without calling ready', async () => {
  const f=await fixture({dynamicLoader:true});
  assert.match(f.state.challengeScript.src,/onload=jlpTurnstileLoaded/);
  assert.equal(f.submit.disabled,false);
  assert.ok(f.state.widget);
});
test('invisible verification reserves no form space and still gates submission', async () => {
  const f=await fixture({noToken:true});
  assert.equal(f.state.challengeBox.style.cssText,'position:absolute;width:0;height:0');
  assert.equal(f.state.widget.size,undefined);
  assert.equal(f.state.widget.action,'inquiry');
  assert.equal(f.submit.disabled,true);
  f.state.widget.callback('background-token');
  assert.equal(f.submit.disabled,false);
  f.state.widget['expired-callback']();
  assert.equal(f.submit.disabled,true);
});
test('failed sends preserve details, clear pending lead context, and renew the spam check', async () => {
  const f = await fixture({sendFails: true}); await f.send();
  assert.deepEqual(f.state.redirects, []);
  assert.equal(f.storage.has('jlp_lead_context'), false);
  assert.equal(f.details.hidden, false);
  assert.match(f.details.value, /Test Client/);
  assert.equal(f.state.resets, 1);
  assert.match(f.status.textContent, /could not be confirmed/);
  const firstId = f.state.posts[0].inquiry_id;
  f.state.widget.callback('next-token'); await f.send();
  assert.equal(f.state.posts[1].inquiry_id, firstId, 'uncertain retries reuse the same id');
  f.fields.find(([key]) => key === 'Message')[1] = 'A changed brief';
  f.state.widget.callback('another-token'); await f.send();
  assert.equal(f.state.posts[2].inquiry_id, firstId);
  assert.equal(f.state.posts[2].Message, 'Test brief', 'ambiguous retries preserve the exact submitted snapshot');
  const reloaded = await fixture({storage:f.storage});
  await reloaded.send();
  assert.equal(reloaded.state.posts[0].inquiry_id, firstId);
  assert.equal(reloaded.state.posts[0].Message, 'Test brief');
  assert.equal([...reloaded.storage.keys()].some(key=>key.startsWith('jlp_inquiry_retry_')), false);
});
test('retry snapshots stay on the original page and restore controls before rejection', async () => {
  const first = await fixture({source:'architecture',pathname:'/architecture.html',sendFails:true});
  await first.send();
  const corporate = await fixture({source:'corporate',pathname:'/corporate-team-headshots-el-paso.html',storage:first.storage});
  assert.ok(corporate.editable.every(field=>!field.disabled));
  await corporate.send();
  assert.equal(corporate.state.posts[0].form_source,'corporate');
  const reloaded = await fixture({source:'architecture',pathname:'/architecture.html',storage:first.storage,transport:async()=>({ok:false,status:400,json:async()=>({success:false})})});
  assert.equal(reloaded.editable[0].value,'Test Client');
  assert.equal(reloaded.editable[2].checked,true);
  assert.equal(reloaded.editable[3].checked,false);
  await reloaded.send();
  assert.ok(reloaded.editable.every(field=>!field.disabled));
  assert.equal(reloaded.editable[1].value,'Test brief');
});
test('missing configuration and missing spam tokens fail closed but leave recovery actions', async () => {
  for (const options of [{configFails: true}, {noToken: true}]) {
    const f = await fixture(options); await f.send();
    assert.equal(f.state.posts.length, 0);
    assert.equal(f.submit.disabled, true);
    assert.equal(f.email.tag, 'button');
    assert.equal(f.email.href, undefined);
    await f.copy.listeners.click();
    assert.match(f.state.copied, /Test Client/);
  }
});
test('long email briefs stay copyable and never appear in anchor URLs', async () => {
  const f = await fixture({message: 'x'.repeat(4000), clipboardFails: true});
  f.email.listeners.click();
  assert.ok(f.state.redirects[0].length < 1800);
  assert.equal(f.details.hidden, false);
  assert.ok(f.details.value.length > 4000);
  await f.copy.listeners.click();
  assert.equal(f.details.selected, true);
});
test('concurrent clicks cannot send a second request', async () => {
  let release;
  const f = await fixture({transport: () => new Promise(resolve => {release = resolve;})});
  const first = f.send(); await f.send();
  assert.equal(f.state.posts.length, 1);
  assert.ok(f.editable.every(field => field.disabled));
  release({ok: true, json: async () => ({success: true, reference})}); await first;
});
test('Back restores an editable fresh form after a confirmed submission', async () => {
  const f = await fixture(); await f.send();
  f.state.pageshow({persisted:true});
  assert.ok(f.editable.every(field=>!field.disabled));
  assert.equal(f.state.formReset,true);
  assert.equal(f.submit.disabled,true);
  f.state.widget.callback('fresh-token'); await f.send();
  assert.equal(f.state.posts.length,2);
  assert.notEqual(f.state.posts[0].inquiry_id,f.state.posts[1].inquiry_id);
});
test('success page counts only a matching accepted reference, once per stored context', () => {
  const html = readFileSync(join(siteRoot, 'success.html'), 'utf8');
  const tracking = html.match(/<script data-jlp-conversion-tracking>([\s\S]*?)<\/script>/)[1];
  function run(context, queryReference = reference) {
    const events = [], storage = new Map(context ? [['jlp_lead_context', JSON.stringify(context)]] : []);
    const sandbox = {window: {gtag: (...args) => events.push(args)}, location: {pathname: '/success.html', search: '?reference=' + queryReference}, URLSearchParams,
      sessionStorage: {getItem: key => storage.get(key), removeItem: key => storage.delete(key)}, document: {querySelectorAll: () => []}};
    vm.runInNewContext(tracking, sandbox); vm.runInNewContext(tracking, sandbox);
    return events.filter(event => event[1] === 'generate_lead').length;
  }
  assert.equal(run({form_name: 'project-inquiry', accepted: true, reference}), 1);
  assert.equal(run({form_name: 'project-inquiry', reference}), 0);
  assert.equal(run({form_name: 'project-inquiry', accepted: true, reference}, 'wrong'), 0);
  assert.equal(run(null), 0);
});
test('confirmation analytics discard stored private attribution and arbitrary fields', () => {
  const html = readFileSync(join(siteRoot, 'success.html'), 'utf8');
  const tracking = html.match(/<script data-jlp-conversion-tracking>([\s\S]*?)<\/script>/)[1];
  const events = [];
  const sandbox = {window:{gtag:(...args)=>events.push(args)}, location:{pathname:'/success.html',search:'?reference='+reference},URLSearchParams,
    sessionStorage:{getItem:()=>JSON.stringify({form_name:'project-inquiry',accepted:true,reference,referrer:'https://example.com/?email=client@example.com',utm_content:'client@example.com',message:'private brief'}),removeItem(){}},document:{querySelectorAll:()=>[]}};
  vm.runInNewContext(tracking,sandbox);
  assert.equal(events.length,1);
  assert.doesNotMatch(JSON.stringify(events),/client@example.com|private brief|utm_content|referrer/);
});
test('all inquiry-page submit handlers use only safe event metadata', () => {
  for (const filename of ['index.html','architecture.html','corporate-team-headshots-el-paso.html']) {
    const html=readFileSync(join(siteRoot,filename),'utf8');
    const handler=html.match(/form\.addEventListener\("submit",function\(\)\{([\s\S]*?)\n    \}\);/)[1];
    const events=[];
    vm.runInNewContext(handler,{form:{id:'project-inquiry'},location:{pathname:'/'+filename},pushEvent:(...args)=>events.push(args)});
    assert.equal(events.length,2);
    assert.deepEqual(Object.keys(events[0][1]).sort(),['form_id','form_name','landing_page','lead_type']);
  }
});
