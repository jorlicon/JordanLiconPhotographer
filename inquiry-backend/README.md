# Website inquiry backend

The existing homepage, architecture, and corporate-team forms submit to `/api/inquiries`. The Worker validates a Turnstile token, saves the inquiry in D1, returns its reference, and requests an email notification. Email failure does not erase the accepted inquiry.

## Resources

- Cloudflare account: cee7bf4b913a9437968e0bf936abebf2.
- Worker: `jlp-inquiries`, with workers.dev and preview URLs disabled.
- D1 database: `jlp-inquiries`, ID a2ed614b-7f25-4504-84fa-f9b892ae0a5c, region WNAM.
- The database is accessible through the signed-in Cloudflare dashboard. There is no public inquiry-list or admin endpoint.
- Notification recipient is fixed in code: info@jordanliconphotography.com. Website visitors cannot choose a recipient.

## Configuration

Configure `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET`, and `RESEND_API_KEY` in the Worker's encrypted secret settings. The site key is intentionally returned by the public config endpoint; the other values must never be exposed to the browser, source repository, logs, or this document.

Configure `EMAIL_FROM` using a verified sending identity. Use a dedicated sending subdomain and preserve the existing apex MX records. Do not enable inbound receiving or authorize automatic DNS changes without the owner's approval of the exact records.

Only account/user/zone read, Workers scripts/routes write, D1 write, and Wrangler's normal background session were approved for deployment. Billing, DNS-write, KV, and email-routing OAuth scopes were excluded.

## Deployment sequence

1. Install the locked development dependencies with `npm ci`.
2. Run `npm test` from this directory in the repository checkout. In the preparation workspace, the unpublished website files are under `site/`, so use `JLP_SITE_DIR=site npm test`.
3. Run `npm run check` to verify the Worker build.
4. Apply `wrangler d1 migrations apply jlp-inquiries --remote` only to this application's database.
5. Deploy the Worker with no website route while credentials and sending-domain verification are pending.
6. Add only `www.jordanliconphotography.com/api/inquiries*` and `jordanliconphotography.com/api/inquiries*` routes, using the existing zone. Do not route the whole website through this Worker.
7. Confirm `/api/inquiries/config` returns the public site key and `/api/inquiries/health` returns 200. A configured provider does not prove mailbox delivery.
8. Publish the reviewed website changes only when server-side spam checks, durable intake, and notifications are configured. Keep the email/copy fallback.
9. Use one separately authorized labeled test inquiry. Check the saved D1 reference, provider acceptance, actual email receipt, and GA4's successful-lead event. Exclude the test from qualified inquiries and booked projects.

## Stored data and access

Only normalized contact and project details are stored. The backend does not store raw IP addresses; short-lived rate counters use a keyed daily hash. Counter rows expire after a day. No automatic deletion of inquiry records has been enabled. Agree a retention policy with the owner before adding deletion jobs.

The website privacy page must describe Cloudflare storage, Turnstile checks, and Resend notifications before switching the forms. Do not expose D1 queries or client data through an unauthenticated page. Use the Cloudflare dashboard for initial operations.

## Notification operations

The first send runs after the database save. A five-minute Cron Trigger retries pending notifications. Each claim has a 90-second lease, and completion updates are tied to that attempt. Resend requests reuse one stable idempotency key and identical payload per inquiry.

Retries stop after eight attempts or before the provider's 24-hour idempotency window expires. A row then remains available with `notification_status = needs_attention`. Review it before manually sending again; an ambiguous provider timeout may already have accepted an email.

`sent` means the email provider accepted the notification. It does not mean the message reached the recipient's inbox. Confirm delivery in the provider dashboard and mailbox.

The public health route returns no inquiry records, reference IDs, or counts. It returns 503 when configuration is missing, D1 is unavailable, an inquiry needs attention, or a pending notification is older than ten minutes. Investigate a 503 in the private D1 dashboard; do not delete the row just to clear the health status.

## Tracking and recovery

Only a confirmed saved reference sets the browser's accepted-lead context. The success page consumes that context once and requires the matching reference in its URL. Attempts, copied briefs, email drafts, and direct visits to the success page do not count as successful leads.

An unconfirmed request keeps its original brief and inquiry ID in this tab's session storage, including across reloads. The editable fields stay locked until acceptance is confirmed or the server definitively rejects the request. A retry sends the original snapshot, so changing a field or reloading cannot silently create another inquiry after a lost response. Acceptance clears the saved retry. Long briefs stay available for copying when they exceed email-link limits. The email draft is opened through a button so client details are not placed in link hrefs that analytics could collect. Confirmation analytics use an explicit field list and discard arbitrary stored attribution values.

Rollback: restore the prior reviewed website files and their versioned recovery script; keep the D1 database and all accepted inquiries. Disable only this Worker's intake routes if needed. Do not restore the broken FormSubmit submission path as the only contact option.
