'use strict';
/* "Sign in with Google" for the public chat page, with no outside packages.
   The page gets a signed ID token from Google; we check it here: Google's signature (RS256, keys from Google's public key list), who it was issued for (your client ID),
   issuer, expiry, a one-time nonce we handed out, and that Google says the email is verified. Nothing is trusted from the browser except that token. */
const https = require('https'), crypto = require('crypto');
const CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
module.exports = function create(ctx) {
  const fetchCerts = (ctx && ctx.fetchCerts) || (() => new Promise((ok, bad) => {
    const r = https.get(CERTS, { timeout: 8000, headers: { Accept: 'application/json' } }, res => {
      let b = ''; res.setEncoding('utf8'); res.on('data', d => { if (b.length < 200000) b += d; });
      res.on('end', () => { try { ok({ keys: JSON.parse(b).keys || [], ttl: Math.max(300, +(/max-age=(\d+)/.exec(res.headers['cache-control'] || '') || [])[1] || 3600) }); } catch (e) { bad(e); } });
    }); r.on('error', bad); r.on('timeout', () => r.destroy(new Error('timeout')));
  }));
  let cache = { keys: [], exp: 0 }; const nonces = new Map();
  const keys = async (force) => { if (!force && cache.exp > Date.now() && cache.keys.length) return cache.keys; const r = await fetchCerts(); cache = { keys: r.keys, exp: Date.now() + r.ttl * 1000 }; return cache.keys; };
  const b64 = x => Buffer.from(String(x).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  const sweep = () => { const now = Date.now(); for (const [k, t] of nonces) if (t < now) nonces.delete(k); };
  function nonce() { sweep(); if (nonces.size > 5000) return ''; const n = crypto.randomBytes(18).toString('base64url'); nonces.set(n, Date.now() + 300e3); return n; }
  async function verify(token, clientId) {
    if (!clientId) throw new Error('Google sign-in is not set up.');
    const parts = String(token || '').split('.'); if (parts.length !== 3 || token.length > 6000) throw new Error('Bad Google token.');
    let head, claims; try { head = JSON.parse(b64(parts[0]).toString('utf8')); claims = JSON.parse(b64(parts[1]).toString('utf8')); } catch { throw new Error('Bad Google token.'); }
    if (head.alg !== 'RS256' || !head.kid) throw new Error('Bad Google token.');
    let jwk = (await keys()).find(k => k.kid === head.kid); if (!jwk) jwk = (await keys(true)).find(k => k.kid === head.kid);
    if (!jwk) throw new Error('Google key not found.');
    const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), crypto.createPublicKey({ key: jwk, format: 'jwk' }), b64(parts[2]));
    if (!ok) throw new Error('Google signature is not valid.');
    const now = Date.now() / 1000;
    if (claims.iss !== 'accounts.google.com' && claims.iss !== 'https://accounts.google.com') throw new Error('Not issued by Google.');
    if (claims.aud !== clientId) throw new Error('This Google token was made for another site.');
    if (!(claims.exp > now - 30) || !(claims.iat < now + 300)) throw new Error('The Google sign-in expired. Try again.');
    if (!claims.sub || !claims.email || claims.email_verified !== true && claims.email_verified !== 'true') throw new Error('Google has not verified this email address.');
    sweep(); if (!claims.nonce || !nonces.has(claims.nonce)) throw new Error('The sign-in link expired. Reload the page and try again.');
    nonces.delete(claims.nonce);
    return { sub: String(claims.sub), email: String(claims.email), name: String(claims.name || '') };
  }
  return { nonce, verify };
};
