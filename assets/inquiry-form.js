(function () {
  'use strict';
  var recipient = 'info@jordanliconphotography.com';
  var challengeLoader;
  function loadChallenge() {
    if (window.turnstile) return Promise.resolve(window.turnstile);
    if (!challengeLoader) challengeLoader = new Promise(function (resolve, reject) {
      var script = document.createElement('script');
      window.jlpTurnstileLoaded = function () { resolve(window.turnstile); };
      script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=jlpTurnstileLoaded';
      script.async = true;
      script.defer = true;
      script.onerror = reject;
      document.head.appendChild(script);
    });
    return challengeLoader;
  }
  function init() {
    document.querySelectorAll('form[data-inquiry-form]').forEach(function (form, index) {
      if (form.dataset.deliveryReady) return;
      form.dataset.deliveryReady = 'true';
      var pending = false, accepted = false;
      var token = '', widgetId, unresolved = null, lockedFields = [];
      var source = form.dataset.inquiryForm;
      var retryKey = 'jlp_inquiry_retry_' + location.pathname + ':' + source + ':' + (form.id || index);
      try {
        var savedRetry = JSON.parse(sessionStorage.getItem(retryKey) || 'null');
        if (savedRetry && savedRetry.payload && savedRetry.payload.form_source === source && /^[0-9a-f-]{36}$/i.test(savedRetry.id)) unresolved = savedRetry;
      } catch (error) {}
      function lockFields() {
        if (lockedFields.length) return;
        form.querySelectorAll('input, select, textarea').forEach(function (field) {
          if (!field.disabled && !field.readOnly && field.name !== 'cf-turnstile-response') {
            field.disabled = true;
            lockedFields.push(field);
          }
        });
      }
      function unlockFields() {
        lockedFields.forEach(function (field) { field.disabled = false; });
        lockedFields = [];
      }
      function restoreFields(payload) {
        form.querySelectorAll('input, select, textarea').forEach(function (field) {
          if (!field.name || !Object.prototype.hasOwnProperty.call(payload, field.name)) return;
          var values = [].concat(payload[field.name]);
          if (field.type === 'checkbox' || field.type === 'radio') field.checked = values.indexOf(field.value) !== -1;
          else if (field.multiple && field.options) Array.from(field.options).forEach(function (option) { option.selected = values.indexOf(option.value) !== -1; });
          else field.value = values[0];
        });
      }
      var submit = form.querySelector('[type="submit"]');
      if (submit) submit.disabled = true;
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
      email.style.cssText = 'background:#f0ebe2;color:#111;max-width:100%;white-space:normal';
      var emailDraft = 'mailto:' + recipient;
      var copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'btn btn-ghost';
      copy.style.cssText = 'background:#f0ebe2;color:#111;max-width:100%;white-space:normal';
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
      var challengeBox = document.createElement('div');
      challengeBox.style.cssText = 'grid-column:1/-1;max-width:100%;min-height:70px';
      form.insertBefore(challengeBox, submit);
      async function prepareChallenge() {
        try {
          var configResponse = await fetch('/api/inquiries/config', {cache: 'no-store', signal: AbortSignal.timeout(8000)});
          if (!configResponse.ok) throw Error('Configuration unavailable');
          var config = await configResponse.json();
          if (!config.sitekey) throw Error('Spam protection unavailable');
          var challenge = await loadChallenge();
          widgetId = challenge.render(challengeBox, {
              sitekey: config.sitekey, action: 'inquiry', size: 'flexible',
              callback: function (value) { token = value; if (!pending && submit) submit.disabled = false; },
              'expired-callback': function () { token = ''; if (submit) submit.disabled = true; },
              'error-callback': function () { token = ''; if (submit) submit.disabled = true; status.textContent = 'The spam check could not load. Please use the email option below.'; }
          });
        } catch (error) {
          status.textContent = 'Online inquiries are temporarily unavailable. Please use the email option below; your details will be included.';
        }
      }
      prepareChallenge();
      function brief() {
        var lines = ['Project inquiry', 'Page: ' + location.origin + location.pathname];
        function addLine(value, name) {
          var field = form.elements.namedItem(name);
          if (name.charAt(0) === '_' || !field || field.type === 'hidden' || typeof value !== 'string') return;
          if (value.trim()) lines.push(name + ': ' + value.trim());
        }
        if (unresolved) Object.keys(unresolved.payload).forEach(function (name) {
          [].concat(unresolved.payload[name]).forEach(function (value) { addLine(value, name); });
        });
        else new FormData(form).forEach(addLine);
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
        if (!token) { status.textContent = 'Complete the spam check before sending, or use the email option below.'; return; }
        pending = true;
        if (submit) submit.disabled = true;
        form.setAttribute('aria-busy', 'true');
        status.textContent = 'Sending your inquiry...';
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 15000);
        try {
          if (!unresolved) {
            var freshPayload = {};
            new FormData(form).forEach(function (value, name) {
              if (Object.prototype.hasOwnProperty.call(freshPayload, name)) freshPayload[name] = [].concat(freshPayload[name], value);
              else freshPayload[name] = value;
            });
            delete freshPayload['cf-turnstile-response'];
            unresolved = {id: crypto.randomUUID(), payload: freshPayload};
          }
          // Keep the same snapshot through lost responses, including a page reload.
          sessionStorage.setItem(retryKey, JSON.stringify(unresolved));
          lockFields();
          var payload = Object.assign({}, unresolved.payload);
          payload.inquiry_id = unresolved.id;
          payload['cf-turnstile-response'] = token;
          var response = await fetch('/api/inquiries', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          var result = await response.json();
          if (!response.ok || result.success !== true || !/^[0-9a-f-]{36}$/i.test(result.reference || '')) {
            var failure = new Error('The inquiry could not be saved.');
            failure.definitive = [400, 403, 413, 422].indexOf(response.status) !== -1;
            throw failure;
          }
          sessionStorage.removeItem(retryKey);
          accepted = true;
          var context = {};
          context.form_id = form.id || 'project-inquiry-' + index;
          context.form_name = 'project-inquiry';
          context.lead_type = 'project_inquiry';
          context.landing_page = location.pathname;
          context.accepted = true;
          context.reference = result.reference;
          try { sessionStorage.setItem('jlp_lead_context', JSON.stringify(context)); } catch (error) {}
          status.textContent = 'Your inquiry was saved. Opening the confirmation page...';
          location.assign('/success.html?reference=' + encodeURIComponent(result.reference));
        } catch (error) {
          try { sessionStorage.removeItem('jlp_lead_context'); } catch (storageError) {}
          if (error.definitive) {
            if (unresolved) restoreFields(unresolved.payload);
            try { sessionStorage.removeItem(retryKey); } catch (storageError) {}
            unresolved = null;
            unlockFields();
          }
          updateDraft();
          details.hidden = false;
          status.textContent = 'Your inquiry could not be confirmed. Your details are still here. Retry confirms the original inquiry without sending a duplicate. You can also copy the details or email ' + recipient + '.';
          pending = false;
          token = '';
          if (window.turnstile && widgetId !== undefined) window.turnstile.reset(widgetId);
        } finally {
          clearTimeout(timer);
          form.removeAttribute('aria-busy');
        }
      });
      window.addEventListener('pageshow', function (event) {
        if (!event.persisted || !accepted) return;
        accepted = false;
        pending = false;
        unresolved = null;
        unlockFields();
        form.reset();
        token = '';
        if (submit) submit.disabled = true;
        details.hidden = true;
        status.textContent = '';
        updateDraft();
        if (window.turnstile && widgetId !== undefined) window.turnstile.reset(widgetId);
      });
      updateDraft();
      if (unresolved) {
        restoreFields(unresolved.payload);
        lockFields();
        details.hidden = false;
        status.textContent = 'An earlier inquiry is awaiting confirmation. Your original details are below. Send again to confirm that inquiry without creating a duplicate.';
      }
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
