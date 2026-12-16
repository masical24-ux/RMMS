/**
 * RMMS Vercel API Proxy
 *
 * Required Vercel Environment Variables:
 * - RMMS_GAS_WEB_APP_URL: deployed Apps Script Web App URL ending in /exec
 * - RMMS_VERCEL_PROXY_SECRET: same value as Apps Script Script Property
 *   RMMS_VERCEL_PROXY_SECRET
 */

const COOKIE_NAME = 'rmms_session';

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  const parts = raw.split(';');
  for (const part of parts) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const key = part.slice(0, index).trim();
    if (key === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}

function setSessionCookie(res, token) {
  // HttpOnly keeps the signed backend token inaccessible to browser JavaScript.
  res.setHeader('Set-Cookie',
    COOKIE_NAME + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; Secure; SameSite=Lax');
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie',
    COOKIE_NAME + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0');
}

function isSameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // server-to-server and same-origin navigations may omit Origin
  try {
    const originHost = new URL(origin).host;
    const requestHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
    return !!requestHost && originHost === requestHost;
  } catch (_) {
    return false;
  }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ success: false, message: 'Method tidak diizinkan.', data: null });
  }

  if (!isSameOrigin(req)) {
    return res.status(403).json({ success: false, message: 'Origin request tidak diizinkan.', data: null });
  }

  const gasUrl = process.env.RMMS_GAS_WEB_APP_URL;
  const proxySecret = process.env.RMMS_VERCEL_PROXY_SECRET;
  if (!gasUrl || !proxySecret) {
    return res.status(500).json({ success: false, message: 'Konfigurasi server RMMS belum lengkap.', data: null });
  }

  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const endpoint = String(body.endpoint || '').trim();
  if (!endpoint || endpoint.length > 100) {
    return res.status(400).json({ success: false, message: 'Endpoint API tidak valid.', data: null });
  }

  const isLogin = endpoint === 'auth.login' || endpoint === 'auth.pinLogin';
  const isLogout = endpoint === 'auth.logout';
  const token = isLogin ? '' : readCookie(req, COOKIE_NAME);

  try {
    const upstream = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({
        proxySecret: proxySecret,
        endpoint: endpoint,
        payload: body.payload && typeof body.payload === 'object' ? body.payload : {},
        token: token
      })
    });

    const raw = await upstream.text();
    let result;
    try {
      result = JSON.parse(raw);
    } catch (_) {
      throw new Error('Respons Google Apps Script bukan JSON yang valid.');
    }

    if (isLogin && result && result.success && result.data && result.data.token) {
      setSessionCookie(res, result.data.token);
      // Do not expose the signed session token to browser JavaScript.
      delete result.data.token;
    }

    if (isLogout) clearSessionCookie(res);

    return res.status(200).json(result);
  } catch (error) {
    if (isLogout) clearSessionCookie(res);
    return res.status(502).json({
      success: false,
      message: error && error.message ? error.message : 'Tidak dapat menghubungi backend RMMS.',
      data: null
    });
  }
};
