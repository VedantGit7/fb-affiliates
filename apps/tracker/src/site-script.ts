/**
 * The site script, served at /t.js (SPEC TRK-3, TRK-4). Funded Beyond adds it to every page of
 * its website:
 *
 *   <script src="https://<tracker>/t.js" data-decorate-hosts="register.example.com" defer></script>
 *
 * It stores the click ID and partner code from the landing URL in first-party cookies (for a direct
 * link with only the partner code, it asks the tracker to record the click first), adds them
 * to links to the registration hosts and to form fields named fbp_cid / fbp_ref, and exposes
 * window.FundedBeyondPartners.
 *
 * Registration hosts and their parameters come from the brand's platform connectors (each
 * platform's hand-off, see @fb/platforms), so a new platform needs no change to the website.
 * Optional attributes add one more rule by hand:
 *   data-decorate-hosts  hosts whose links get the IDs (subdomains included), comma-separated
 *   data-click-param     name to use for the click ID on decorated links (default fbp_cid)
 *   data-ref-param       name to use for the partner code on decorated links (default fbp_ref)
 *   data-cookie-domain   e.g. ".fundedbeyond.com" to share the cookies with subdomains
 *
 * The parameter that carries the partner code in direct links can have the brand's own name (BEY-2,
 * e.g. ?ref=); names used before and fbp_ref keep working. Other sites use such short names too, so
 * a code under one of them counts only once the tracker knows it. The hand-over names (fbp_cid,
 * fbp_ref) to the platforms and forms stay.
 *
 * A trader's refer-a-friend link (RAF-1) lands with a signed fbp_friend value. It is kept and handed
 * on the same way, under its own name, beside whatever partner click there is.
 *
 * Plain ES2017 so it runs in every browser still in use; no dependencies; about 2 KB compressed.
 */
import type { RegistrationHandoff } from '@fb/platforms';
import { FRIEND_COOKIE, FRIEND_PARAM } from '@fb/shared/friend-tokens';
import { CLICK_COOKIE, CLICK_ID_PARAM, REFERRAL_CODE_PARAM, REFERRAL_COOKIE } from '@fb/shared/tracking';

/**
 * The browser only knows the click ID and partner code, so {click_id} and {ref} are filled and
 * other macros come out empty (the parameter is then left off).
 */
export function siteScript(opts: {
  windowDays: number;
  rules: RegistrationHandoff[];
  /** The brand's names for the partner-code parameter, newest first */
  refParams?: string[];
  /** Days a refer-a-friend link counts; left out while the programme is off */
  friendDays?: number;
}): string {
  const cfg = JSON.stringify({
    days: opts.windowDays,
    rules: opts.rules,
    cidParam: CLICK_ID_PARAM,
    refParam: REFERRAL_CODE_PARAM,
    refParams: [...new Set([...(opts.refParams ?? []), REFERRAL_CODE_PARAM])],
    cidCookie: CLICK_COOKIE,
    refCookie: REFERRAL_COOKIE,
    friendParam: FRIEND_PARAM,
    friendCookie: FRIEND_COOKIE,
    friendDays: opts.friendDays ?? 0,
  });
  return `/* Funded Beyond Partners site script */
(function () {
  'use strict';
  var cfg = ${cfg};
  var el = document.currentScript;
  var attr = function (n) { return (el && el.getAttribute(n)) || ''; };
  var hosts = attr('data-decorate-hosts').split(',').map(function (h) { return h.trim().toLowerCase(); }).filter(Boolean);
  var byHand = {};
  byHand[attr('data-click-param') || cfg.cidParam] = '{click_id}';
  byHand[attr('data-ref-param') || cfg.refParam] = '{ref}';
  var rules = cfg.rules.concat(hosts.length ? [{ hosts: hosts, params: byHand }] : []);
  var fallback = {};
  fallback[cfg.cidParam] = '{click_id}';
  fallback[cfg.refParam] = '{ref}';
  var domain = attr('data-cookie-domain');
  var CID = /^[A-Za-z0-9_-]{10,64}$/;
  var REF = /^[A-Za-z0-9_-]{1,64}$/;
  var FRIEND = /^[A-Za-z0-9_-]{4,24}\\.[0-9a-z]{6,9}\\.[A-Za-z0-9_-]{22}$/;

  function read(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    if (!m) return null;
    try { return decodeURIComponent(m[1]); } catch (e) { return null; }
  }
  function write(name, value, maxAge) {
    document.cookie = name + '=' + encodeURIComponent(value) + '; Max-Age=' + maxAge + '; Path=/; SameSite=Lax' +
      (location.protocol === 'https:' ? '; Secure' : '') + (domain ? '; Domain=' + domain : '');
  }

  // 1. A click ID in the landing URL wins: the tracker has already applied the attribution model.
  var q = new URLSearchParams(location.search);
  var cid = q.get(cfg.cidParam);
  var ref = null, refName = '';
  cfg.refParams.forEach(function (n) {
    var v = q.get(n);
    if (!ref && v && REF.test(v)) { ref = v; refName = n; }
  });
  if (cid && CID.test(cid)) write(cfg.cidCookie, cid, cfg.days * 86400);
  if (ref && (refName === cfg.refParam || (cid && CID.test(cid)))) write(cfg.refCookie, ref, cfg.days * 86400);

  // Refer a friend: our servers check the signature; here only the shape
  var friendValue = q.get(cfg.friendParam);
  if (cfg.friendDays && friendValue && FRIEND.test(friendValue)) write(cfg.friendCookie, friendValue, cfg.friendDays * 86400);

  function friend() { var v = read(cfg.friendCookie); return cfg.friendDays && v && FRIEND.test(v) ? v : null; }
  function clickId() { var v = read(cfg.cidCookie); return v && CID.test(v) ? v : null; }
  function referralCode() { var v = read(cfg.refCookie); return v && REF.test(v) ? v : null; }

  function ruleFor(host) {
    host = host.toLowerCase();
    for (var i = 0; i < rules.length; i++) {
      if (rules[i].hosts.some(function (h) { return host === h || host.slice(-h.length - 1) === '.' + h; })) return rules[i];
    }
    return null;
  }
  function apply(u, params) {
    var c = clickId() || '', r = referralCode() || '', f = friend();
    Object.keys(params).forEach(function (name) {
      var v = params[name].replace(/\\{([a-z0-9_]+)\\}/g, function (_, m) { return m === 'click_id' ? c : m === 'ref' ? r : m === 'friend' ? f || '' : ''; });
      if (v && !u.searchParams.has(name)) u.searchParams.set(name, v);
    });
    var named = Object.keys(params).some(function (n) { return params[n].indexOf('{friend}') > -1; });
    if (f && !named && !u.searchParams.has(cfg.friendParam)) u.searchParams.set(cfg.friendParam, f);
    return u.toString();
  }
  // Any URL: the registration rule for its host, else our own fbp_cid / fbp_ref parameters
  function decorate(url) {
    try {
      var u = new URL(url, location.href);
      var rule = ruleFor(u.hostname);
      return apply(u, rule ? rule.params : fallback);
    } catch (e) { return url; }
  }
  function decorateLink(a) {
    if (a && a.href && a.hostname && ruleFor(a.hostname)) a.href = decorate(a.href);
  }
  function fillForm(form) {
    var values = {};
    values[cfg.cidParam] = clickId();
    values[cfg.refParam] = referralCode();
    values[cfg.friendParam] = friend();
    var fields = form.querySelectorAll(Object.keys(values).map(function (n) { return 'input[name="' + n + '"]'; }).join(','));
    for (var i = 0; i < fields.length; i++) {
      var v = values[fields[i].name];
      if (v && !fields[i].value) fields[i].value = v;
    }
  }
  function scan() {
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) decorateLink(links[i]);
    for (var j = 0; j < document.forms.length; j++) fillForm(document.forms[j]);
  }

  // 2. Links and forms on the page now, and any added later (caught when used)
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', scan); else scan();
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    decorateLink(a);
  }, true);
  document.addEventListener('submit', function (e) { if (e.target && e.target.querySelectorAll) fillForm(e.target); }, true);

  // 3. Direct link: the partner code (and campaign, sub-IDs) are in the URL but no click ID, because
  //    the visitor came straight here without the tracker. The tracker records the click and
  //    returns the click ID (or keeps an earlier one under first-click).
  var api = null;
  try { api = el && el.src ? new URL(el.src).origin : null; } catch (e) {}
  if (!(cid && CID.test(cid)) && ref && REF.test(ref) && api && window.fetch) {
    var body = { ref: ref, page: location.href, referrer: document.referrer || '', current: clickId() || '' };
    ['c', 'cr', 's1', 's2', 's3', 's4', 's5'].forEach(function (k) { var v = q.get(k); if (v) body[k] = v; });
    fetch(api + '/c', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' }, credentials: 'omit', keepalive: true })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.clickId || !CID.test(d.clickId)) return;
        write(cfg.cidCookie, d.clickId, cfg.days * 86400);
        if (d.ref && REF.test(d.ref)) write(cfg.refCookie, d.ref, cfg.days * 86400);
        scan();
      })
      .catch(function () {});
  }

  window.FundedBeyondPartners = {
    clickId: clickId,
    referralCode: referralCode,
    friend: friend,
    decorate: decorate,
    clear: function () { write(cfg.cidCookie, '', 0); write(cfg.refCookie, '', 0); write(cfg.friendCookie, '', 0); }
  };
})();
`;
}
