const MAX_BODY = 16384;
const RETRY_SECONDS = [60, 300, 900, 3600, 7200, 14400, 21600];
const SOURCES = {homepage: 'Project inquiry', architecture: 'Architecture inquiry', corporate: 'Corporate team inquiry'};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HEADERS = {'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'};

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function json(data, status = 200) {
  return Response.json(data, {status, headers: HEADERS});
}
function origins(env) { return (env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean); }
function field(data, names, max = 200) {
  const value = names.map(name => data[name]).find(value => value !== undefined) ?? '';
  if (typeof value !== 'string' || value.length > max || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(value)) {
    throw new RequestError(400, 'Please check the length and format of your project details.');
  }
  return value.trim().replace(/\r\n?/g, '\n');
}
export function normalize(data) {
  const source = field(data, ['form_source'], 30);
  if (!Object.hasOwn(SOURCES, source)) throw new RequestError(400, 'Unknown inquiry form.');
  const name = field(data, ['Name', 'name'], 150);
  const email = field(data, ['Email', 'email'], 254);
  const phone = field(data, ['Phone', 'phone'], 80);
  if (!name || /\n/.test(name) || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) throw new RequestError(400, 'Enter your name and a valid email address.');
  if (source === 'homepage' && phone.length < 7) throw new RequestError(400, 'Enter a phone number with at least 7 characters.');
  const needs = data['needs[]'] ?? [];
  const choices = typeof needs === 'string' ? [needs] : needs;
  const allowedNeeds = ['Interiors', 'Exteriors', 'Drone / aerial', 'Motion / video', 'Construction progress', 'Licensing / campaign'];
  if (!Array.isArray(choices) || choices.length > allowedNeeds.length || choices.some(value => !allowedNeeds.includes(value))) throw new RequestError(400, 'Check your coverage selections.');
  const details = {
    project_type: field(data, ['Project Type', 'project_type']),
    timeline: field(data, ['Timeline', 'ideal_shoot_date']),
    budget: field(data, ['Budget Range']),
    location: field(data, ['Location', 'project_location']),
    usage: field(data, ['Usage Needs'], 2000),
    package: field(data, ['Selected Package']),
    team_details: field(data, ['project_details'], 1000),
    coverage: [...new Set(choices)].sort(),
    message: field(data, ['Message', 'message'], 6000)
  };
  if (source === 'architecture' && (!details.project_type || !details.message)) throw new RequestError(400, 'Choose a project type and include your project details.');
  if (source === 'corporate' && !details.team_details) throw new RequestError(400, 'Include your team size and timing.');
  if (field(data, ['_honey'], 500)) throw new RequestError(400, 'This inquiry could not be accepted.');
  return {source, name, email, phone, details};
}
async function body(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BODY) throw new RequestError(413, 'Your inquiry is too long. Please shorten it or email the studio.');
  const reader = request.body?.getReader();
  if (!reader) throw new RequestError(400, 'No inquiry was provided.');
  let length = 0;
  const chunks = [];
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > MAX_BODY) { await reader.cancel(); throw new RequestError(413, 'Your inquiry is too long. Please shorten it or email the studio.'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  let text;
  try { text = new TextDecoder('utf-8', {fatal: true}).decode(bytes); }
  catch { throw new RequestError(400, 'The inquiry contains invalid text encoding.'); }
  const type = request.headers.get('Content-Type')?.split(';')[0].trim();
  if (type === 'application/json') {
    let data;
    try { data = JSON.parse(text); } catch { throw new RequestError(400, 'The inquiry could not be read.'); }
    if (!data || Array.isArray(data) || typeof data !== 'object') throw new RequestError(400, 'The inquiry could not be read.');
    return data;
  }
  if (type !== 'application/x-www-form-urlencoded') throw new RequestError(415, 'Unsupported inquiry format.');
  const params = new URLSearchParams(text);
  const data = Object.fromEntries(params);
  data['needs[]'] = params.getAll('needs[]');
  return data;
}
async function digest(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
async function clientHash(ip, secret, now) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const bytes = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(Math.floor(now / 86400) + ':' + ip));
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function acceptInquiry(request, env, ctx, fetcher = fetch, now = Math.floor(Date.now() / 1000)) {
  const origin = request.headers.get('Origin');
  if (!origin || !origins(env).includes(origin)) throw new RequestError(403, 'Use the inquiry form on the studio website.');
  if (!env.DB || !env.TURNSTILE_SECRET || !env.TURNSTILE_SITE_KEY) throw new RequestError(503, 'Online inquiries are temporarily unavailable. Please use the email option below.');
  const data = await body(request);
  const inquiry = normalize(data);
  const id = field(data, ['inquiry_id'], 36);
  if (!UUID.test(id)) throw new RequestError(400, 'Reload the form and try again.');
  const fingerprint = await digest(JSON.stringify(inquiry));
  const previous = await env.DB.prepare('SELECT id, fingerprint FROM inquiries WHERE id = ?').bind(id).first();
  if (previous) {
    if (previous.fingerprint !== fingerprint) throw new RequestError(409, 'An earlier version of this inquiry was already received. Please reload before sending a different inquiry.');
    return json({success: true, reference: id, duplicate: true});
  }
  const hash = await clientHash(request.headers.get('CF-Connecting-IP') || 'unknown', env.TURNSTILE_SECRET, now);
  const rate = await env.DB.prepare('INSERT INTO rate_limits(client_hash, window_start, requests) VALUES (?, ?, 1) ON CONFLICT(client_hash, window_start) DO UPDATE SET requests = requests + 1 RETURNING requests').bind(hash, Math.floor(now / 600) * 600).first();
  if (rate.requests > 10) throw new RequestError(429, 'Too many attempts. Please wait a few minutes or use the email option.');
  const token = field(data, ['cf-turnstile-response'], 2048);
  if (!token) throw new RequestError(400, 'Complete the spam check before sending.');
  let challenge;
  try {
    const response = await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({secret: env.TURNSTILE_SECRET, response: token, idempotency_key: id}),
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw Error('Challenge unavailable');
    challenge = await response.json();
  } catch { throw new RequestError(503, 'The spam check is unavailable. Please use the email option or try again later.'); }
  const hostnames = origins(env).map(value => new URL(value).hostname);
  if (!challenge.success || challenge.action !== 'inquiry' || !hostnames.includes(challenge.hostname)) throw new RequestError(400, 'The spam check expired or failed. Please complete it again.');
  await env.DB.prepare('INSERT INTO inquiries(id, fingerprint, source, created_at, payload, next_attempt_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING').bind(id, fingerprint, inquiry.source, now, JSON.stringify(inquiry), now).run();
  const saved = await env.DB.prepare('SELECT id, fingerprint FROM inquiries WHERE id = ?').bind(id).first();
  if (!saved || saved.fingerprint !== fingerprint) throw new RequestError(409, 'The inquiry could not be confirmed. Please use the email option.');
  ctx.waitUntil(deliverOne(env, id, fetcher, now).catch(() => console.error('inquiry_notification_deferred', {reference: id})));
  return json({success: true, reference: id}, 201);
}
function notification(row, env) {
  const inquiry = JSON.parse(row.payload);
  const details = Object.entries(inquiry.details).filter(([, value]) => Array.isArray(value) ? value.length : value).map(([key, value]) => key.replaceAll('_', ' ') + ': ' + (Array.isArray(value) ? value.join(', ') : value));
  return {
    from: env.EMAIL_FROM, to: ['info@jordanliconphotography.com'], reply_to: inquiry.email,
    subject: '[Website inquiry] ' + SOURCES[inquiry.source] + ' - ' + row.id.slice(0, 8),
    text: ['Reference: ' + row.id, 'Received: ' + new Date(row.created_at * 1000).toISOString(), 'Name: ' + inquiry.name, 'Email: ' + inquiry.email, 'Phone: ' + inquiry.phone, ...details].join('\n\n')
  };
}
export async function deliverOne(env, id, fetcher = fetch, now = Math.floor(Date.now() / 1000)) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) return;
  // Stop automatic sends before the provider's 24-hour idempotency window expires.
  await env.DB.prepare("UPDATE inquiries SET notification_status = 'needs_attention', last_error = 'retry_window_expired' WHERE id = ? AND notification_status = 'pending' AND created_at <= ?").bind(id, now - 23 * 3600).run();
  const row = await env.DB.prepare("UPDATE inquiries SET lease_until = ?, attempts = attempts + 1 WHERE id = ? AND notification_status = 'pending' AND next_attempt_at <= ? AND lease_until <= ? AND attempts < 8 RETURNING *").bind(now + 90, id, now, now).first();
  if (!row) return;
  let errorCode = 'provider_unavailable';
  try {
    const response = await fetcher('https://api.resend.com/emails', {
      method: 'POST', headers: {'Authorization': 'Bearer ' + env.RESEND_API_KEY, 'Content-Type': 'application/json', 'Idempotency-Key': 'jlp-inquiry/' + id},
      body: JSON.stringify(notification(row, env)), signal: AbortSignal.timeout(8000)
    });
    if (response.ok) {
      const result = await response.json();
      if (typeof result.id !== 'string' || result.id.length > 100) throw Error('Missing email ID');
      await env.DB.prepare("UPDATE inquiries SET notification_status = 'sent', provider_id = ?, lease_until = 0, last_error = NULL WHERE id = ? AND attempts = ? AND notification_status = 'pending'").bind(result.id, id, row.attempts).run();
      return;
    }
    errorCode = 'provider_http_' + response.status;
    try {
      const failure = await response.json();
      if (failure.message === 'API key is invalid') errorCode = 'provider_invalid_api_key';
      else if (typeof failure.name === 'string' && /^[a-z_]{1,50}$/.test(failure.name)) errorCode += '_' + failure.name;
    } catch { /* Never log raw provider responses or inquiry contents. */ }
  } catch { /* Leave the saved inquiry available when notification delivery fails. */ }
  const status = row.attempts >= 8 ? 'needs_attention' : 'pending';
  const delay = RETRY_SECONDS[Math.min(row.attempts - 1, RETRY_SECONDS.length - 1)];
  await env.DB.prepare("UPDATE inquiries SET notification_status = ?, next_attempt_at = ?, lease_until = 0, last_error = ? WHERE id = ? AND attempts = ? AND notification_status = 'pending'").bind(status, now + delay, errorCode, id, row.attempts).run();
  console.warn('inquiry_notification_retry', {reference: id, attempt: row.attempts, code: errorCode});
}
export async function retryPending(env, fetcher = fetch, now) {
  const tick = now ?? Math.floor(Date.now() / 1000);
  await env.DB.prepare("UPDATE inquiries SET notification_status = 'needs_attention', last_error = 'retry_attempts_exhausted' WHERE notification_status = 'pending' AND attempts >= 8 AND lease_until <= ?").bind(tick).run();
  const {results} = await env.DB.prepare("SELECT id FROM inquiries WHERE notification_status = 'pending' AND next_attempt_at <= ? AND lease_until <= ? ORDER BY created_at LIMIT 20").bind(tick, tick).all();
  for (const row of results) await deliverOne(env, row.id, fetcher, now ?? Math.floor(Date.now() / 1000));
  await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(tick - 86400).run();
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    try {
      if (request.method === 'GET' && url.pathname === '/api/inquiries/config') return json({sitekey: env.TURNSTILE_SITE_KEY || null});
      if (request.method === 'GET' && url.pathname === '/api/inquiries/health') {
        await env.DB.prepare('SELECT 1 AS ok').first();
        const configured = Boolean(env.TURNSTILE_SITE_KEY && env.TURNSTILE_SECRET && /^re_[A-Za-z0-9_-]{16,}$/.test(env.RESEND_API_KEY || '') && env.EMAIL_FROM);
        const delayed = await env.DB.prepare("SELECT 1 AS delayed FROM inquiries WHERE notification_status = 'needs_attention' OR (notification_status = 'pending' AND created_at < ?) LIMIT 1").bind(Math.floor(Date.now() / 1000) - 600).first();
        return json({storage: 'ready', notifications: !configured ? 'not_configured' : delayed ? 'attention_required' : 'configured'}, configured && !delayed ? 200 : 503);
      }
      if (url.pathname !== '/api/inquiries') return json({error: 'Not found.'}, 404);
      if (request.method !== 'POST') return json({error: 'Method not allowed.'}, 405);
      return await acceptInquiry(request, env, ctx);
    } catch (error) {
      if (error instanceof RequestError) return json({success: false, error: error.message}, error.status);
      console.error('inquiry_request_failed');
      return json({success: false, error: 'Your inquiry could not be saved. Your details are still on the page; please use the email option.'}, 503);
    }
  },
  async scheduled(controller, env, ctx) { ctx.waitUntil(retryPending(env)); }
};
