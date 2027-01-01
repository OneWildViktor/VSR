(function () {
  var params = new URLSearchParams(window.location.search);
  var hashParams = new URLSearchParams((window.location.hash || '').replace(/^#/, ''));
  var status = params.get('status') || 'error';
  var detail = params.get('detail') || '';
  // Production authentication uses the HttpOnly session cookie. Local
  // development receives a single-use exchange code, never a session token.
  var code = hashParams.get('code') || '';
  var ok = status === 'connected';
  if (
    params.has('session') ||
    hashParams.has('session') ||
    params.has('code') ||
    hashParams.has('code')
  ) {
    var cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('session');
    cleanUrl.searchParams.delete('code');
    cleanUrl.hash = '';
    window.history.replaceState(null, '', cleanUrl.toString());
  }
  window.__vsrAuthResult = { ok: ok, detail: detail };
  if (window.opener && !window.opener.closed) {
    try {
      window.opener.postMessage(
        { type: 'vsr-drive-auth', ok: ok, error: detail, code: code },
        window.location.origin
      );
    } catch (e) {
      /* ignore */
    }
  }
  // Close almost immediately, even when Google's sign-in flow severed window.opener,
  // while leaving the page hidden and giving the opener a moment to receive the message.
  window.setTimeout(function () {
    try {
      window.close();
    } catch (e) {
      /* ignore */
    }
  }, 80);

  window.setTimeout(function () {
    if (window.closed) return;
    var result = window.__vsrAuthResult || { ok: false, detail: '' };
    var title = document.getElementById('title');
    var message = document.getElementById('message');
    var back = document.getElementById('back');
    if (!title || !message || !back) return;
    title.textContent = result.ok ? 'Google Drive connected' : 'Google Drive connection failed';
    message.textContent = result.ok
      ? 'You can close this window and return to the app.'
      : result.detail === 'access_denied'
        ? 'Google Drive access was cancelled.'
        : 'Please return to the app and try again.';
    back.hidden = false;
    document.body.classList.add('is-visible');
  }, 350);
})();
