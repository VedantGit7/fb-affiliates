/** A stand-in for the Funded Beyond website, for local testing only (not served in production). */
export function devLandingPage(): string {
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Dev landing page</title>
<style>body{font:16px system-ui;margin:2rem;max-width:40rem}pre{background:#f3f3f3;padding:1rem}</style></head>
<body>
<h1>Dev landing page</h1>
<p>Stands in for the Funded Beyond website. It loads the site script like the real site will.</p>
<p><a id="register" href="https://register.example.test/sign-up?lang=en">Register (link set by hand: data-decorate-hosts)</a></p>
<p><a id="join" href="https://join.example.test/sign-up">Register (link set by a platform connector)</a></p>
<p><a id="mt-register" href="http://127.0.0.1:4010/register?lang=en">Register on the Match-Trader simulator (port 4010)</a></p>
<form id="signup" action="#" onsubmit="return false">
  <input type="hidden" name="fbp_cid"><input type="hidden" name="fbp_ref"><input type="hidden" name="fbp_friend">
  <button type="submit">Sign up</button>
</form>
<pre id="state"></pre>
<script src="/t.js" data-decorate-hosts="register.example.test"></script>
<script>
  document.getElementById('state').textContent = JSON.stringify({
    clickId: FundedBeyondPartners.clickId(),
    referralCode: FundedBeyondPartners.referralCode(),
    friend: FundedBeyondPartners.friend(),
  }, null, 2);
</script>
</body>
</html>`;
}
