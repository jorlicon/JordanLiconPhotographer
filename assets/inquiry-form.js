(function () {
  'use strict';
  var recipient = 'info@jordanliconphotography.com';
  function init() {
    document.querySelectorAll('form[action="https://formsubmit.co/' + recipient + '"]').forEach(function (form, index) {
      if (form.dataset.deliveryReady) return;
      form.dataset.deliveryReady = 'true';
      var pending = false;
      var status = document.createElement('p');
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      var recovery = document.createElement('div');
      recovery.style.cssText = 'grid-column:1/-1;max-width:100%;overflow-wrap:anywhere;text-align:left;padding:16px 0';
      var note = document.createElement('p');
      note.textContent = 'Prefer email? Open a draft with your details below, then send it from your email app.';
      var email = document.createElement('button');
      email.type = 'button';
      email.textContent = 'Email project details';
      email.className = 'btn btn-ghost';
      var emailDraft = 'mailto:' + recipient;
      var copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-ghost';
      copy.textContent = 'Copy project details';
      var phone = document.createElement('a');
      phone.textContent = 'Call +1 915 226 6037';
      phone.href = 'tel:9152266037';
      phone.className = 'btn btn-ghost';
      var actions = document.createElement('div');
      actions.style.cssText = 'display:flex;flex-wrap:wrap;gap:12px;align-items:center';
      var details = document.createElement('textarea');
      details.readOnly = true;
      details.hidden = true;
      details.setAttribute('aria-label', 'Project details to copy into your email');
      details.style.cssText = 'box-sizing:border-box;width:100%;min-height:200px;margin-top:12px;font:inherit';
      actions.append(email, copy, phone);
      recovery.append(note, actions, status, details);
      form.appendChild(recovery);
      function brief() {
        var lines = ['Project inquiry', 'Page: ' + location.origin + location.pathname];
        new FormData(form).forEach(function (value, name) {
          var field = form.elements.namedItem(name);
          if (name.charAt(0) === '_' || !field || field.type === 'hidden' || typeof value !== 'string') return;
          if (value.trim()) lines.push(name + ': ' + value.trim());
        });
        return lines.join('\n\n');
      }
      function updateDraft() {
        var body = brief();
        var href = 'mailto:' + recipient + '?subject=' + encodeURIComponent('Website project inquiry') + '&body=' + encodeURIComponent(body);
        // Long mailto URLs fail in some email clients; the copy field keeps the full brief.
        emailDraft = href.length <= 1800 ? href : 'mailto:' + recipient + '?subject=Website%20project%20inquiry';
        details.value = body;
        return href.length <= 1800;
      }
      form.addEventListener('input', updateDraft);
      form.addEventListener('change', updateDraft);
      email.addEventListener('click', function () {
        if (!updateDraft()) {
          details.hidden = false;
          status.textContent = 'Your brief is long. Copy the full details below into the email draft, then send it.';
        }
        location.assign(emailDraft);
      });
      copy.addEventListener('click', async function () {
        updateDraft();
        try {
          await navigator.clipboard.writeText(details.value);
          status.textContent = 'Details copied. Paste them into an email to ' + recipient + ' and send it.';
        } catch (error) {
          details.hidden = false;
          details.focus();
          details.select();
          status.textContent = 'Copy the selected details into an email to ' + recipient + ' and send it.';
        }
      });
      form.addEventListener('submit', async function (event) {
        event.preventDefault();
        if (pending) return;
        pending = true;
        var submit = form.querySelector('[type="submit"]');
        if (submit) submit.disabled = true;
        form.setAttribute('aria-busy', 'true');
        status.textContent = 'Sending your inquiry...';
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 15000);
        try {
          var payload = Object.fromEntries(new FormData(form));
          var response = await fetch('https://formsubmit.co/ajax/' + recipient, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          if (!response.ok) throw new Error('Provider response ' + response.status);
          var result = await response.json();
          if (result.success !== true && result.success !== 'true') throw new Error('Delivery not accepted');
          var context = {};
          try { context = JSON.parse(sessionStorage.getItem('jlp_lead_context') || '{}') || {}; } catch (error) {}
          context.form_id = form.id || 'project-inquiry-' + index;
          context.form_name = 'project-inquiry';
          context.lead_type = 'project_inquiry';
          context.landing_page = location.pathname;
          try { sessionStorage.setItem('jlp_lead_context', JSON.stringify(context)); } catch (error) {}
          status.textContent = 'Your inquiry was accepted. Opening the confirmation page...';
          location.assign('/success.html');
        } catch (error) {
          try { sessionStorage.removeItem('jlp_lead_context'); } catch (storageError) {}
          updateDraft();
          details.hidden = false;
          status.textContent = 'Delivery could not be confirmed. Your details are still here. Use Email project details or copy them into an email to ' + recipient + '. Please send the email from your email app, or call the studio.';
          pending = false;
          if (submit) submit.disabled = false;
        } finally {
          clearTimeout(timer);
          form.removeAttribute('aria-busy');
        }
      });
      updateDraft();
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
