import express from 'express';
import crypto from 'node:crypto';

const env = process.env;
const PORT = env.PORT || 3000;
const BASE = env.BASE_URL || env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
const REDIRECT = `${BASE}/auth/linkedin/callback`;
const key = crypto.createHash('sha256').update(env.SESSION_SECRET || crypto.randomBytes(32)).digest();

// LinkedIn token lives only in an encrypted, httpOnly cookie (no database yet)
const seal = (obj) => {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([c.update(JSON.stringify(obj)), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
};
const open = (s) => {
  try {
    const b = Buffer.from(s, 'base64url');
    const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    const o = JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]));
    return o.exp > Date.now() ? o : null;
  } catch { return null; }
};
const cookie = (req, name) => req.headers.cookie?.split('; ').find((c) => c.startsWith(name + '='))?.slice(name.length + 1);
const cookieOpts = { httpOnly: true, sameSite: 'lax', secure: BASE.startsWith('https') };

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '8mb' }));
app.use(express.static('public'));

const hits = new Map();
function guard(req, res, next) {
  const now = Date.now();
  const recent = (hits.get(req.ip) || []).filter((t) => now - t < 60_000);
  hits.set(req.ip, [...recent, now]);
  if (recent.length >= 15) return res.status(429).json({ error: 'Too many requests. Wait a minute.' });
  const given = Buffer.from(req.get('x-app-password') || '');
  const real = Buffer.from(env.APP_PASSWORD || '');
  if (!real.length) return res.status(503).json({ error: 'Set APP_PASSWORD on the server.' });
  if (given.length !== real.length || !crypto.timingSafeEqual(given, real))
    return res.status(401).json({ error: 'Wrong app password.' });
  next();
}

app.get('/api/status', (req, res) => {
  res.json({
    ai: Boolean(env.AI_API_KEY && env.AI_MODEL),
    linkedinReady: Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET),
    linkedin: open(cookie(req, 'li'))?.name || null,
  });
});

app.post('/api/generate', guard, async (req, res) => {
  const { topic, tone, audience, platforms } = req.body;
  if (!topic?.trim() || !platforms?.length) return res.status(400).json({ error: 'Add a topic and tick a platform.' });
  if (!env.AI_API_KEY || !env.AI_MODEL) return res.status(503).json({ error: 'Set AI_API_KEY and AI_MODEL on the server.' });
  const r = await fetch(`${env.AI_BASE_URL || 'https://api.openai.com/v1'}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({
      model: env.AI_MODEL,
      messages: [
        { role: 'system', content: 'You write social posts. Return only a JSON object mapping each requested platform id to its post text. Adapt each one: linkedin professional and detailed; instagram caption with emojis and hashtags; x under 280 characters; reddit first line is the title, no promotional tone; youtube first line is the video title, then the description. Never invent facts, numbers or achievements.' },
        { role: 'user', content: JSON.stringify({ topic: topic.slice(0, 3000), tone, audience, platforms }) },
      ],
    }),
  });
  if (!r.ok) return res.status(502).json({ error: `AI provider returned ${r.status}.` });
  const text = (await r.json()).choices?.[0]?.message?.content || '';
  try {
    res.json(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
  } catch {
    res.status(502).json({ error: 'AI reply was not readable. Try again.' });
  }
});

app.get('/auth/linkedin', (req, res) => {
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie('li_state', state, { ...cookieOpts, maxAge: 600_000 });
  res.redirect('https://www.linkedin.com/oauth/v2/authorization?' + new URLSearchParams({
    response_type: 'code', client_id: env.LINKEDIN_CLIENT_ID || '', redirect_uri: REDIRECT,
    state, scope: 'openid profile w_member_social',
  }));
});

app.get('/auth/linkedin/callback', async (req, res) => {
  const { code, state } = req.query;
  if (!code || state !== cookie(req, 'li_state')) return res.redirect('/?error=linkedin');
  const t = await (await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
    method: 'POST',
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, redirect_uri: REDIRECT,
      client_id: env.LINKEDIN_CLIENT_ID, client_secret: env.LINKEDIN_CLIENT_SECRET,
    }),
  })).json();
  if (!t.access_token) return res.redirect('/?error=linkedin');
  const me = await (await fetch('https://api.linkedin.com/v2/userinfo', { headers: { Authorization: `Bearer ${t.access_token}` } })).json();
  if (!me.sub) return res.redirect('/?error=linkedin');
  const maxAge = t.expires_in * 1000;
  res.cookie('li', seal({ token: t.access_token, sub: me.sub, name: me.name, exp: Date.now() + maxAge }), { ...cookieOpts, maxAge });
  res.clearCookie('li_state').redirect('/');
});

app.post('/api/linkedin/disconnect', (req, res) => res.clearCookie('li').json({ ok: true }));

const used = new Set(); // blocks double publishing of the same click
app.post('/api/publish/linkedin', guard, async (req, res) => {
  const li = open(cookie(req, 'li'));
  const { text, image, requestId } = req.body;
  if (!li) return res.status(401).json({ error: 'Connect LinkedIn again.' });
  if (!text?.trim() || text.length > 3000) return res.status(400).json({ error: 'LinkedIn needs 1–3000 characters.' });
  if (!requestId || used.has(requestId)) return res.status(409).json({ error: 'Already submitted. Check LinkedIn.' });
  used.add(requestId);
  const author = `urn:li:person:${li.sub}`;
  const headers = { Authorization: `Bearer ${li.token}`, 'Content-Type': 'application/json', 'X-Restli-Protocol-Version': '2.0.0' };
  const share = { shareCommentary: { text }, shareMediaCategory: 'NONE' };

  if (image) {
    const m = /^data:image\/(?:png|jpeg);base64,(.+)$/.exec(image);
    if (!m) return res.status(400).json({ error: 'Use a JPG or PNG image.' });
    const reg = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
      method: 'POST', headers,
      body: JSON.stringify({ registerUploadRequest: {
        recipes: ['urn:li:digitalmediaRecipe:feedshare-image'], owner: author,
        serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
      } }),
    });
    const v = (await reg.json()).value;
    if (!reg.ok || !v) return res.status(502).json({ error: 'LinkedIn refused the image upload.' });
    const url = v.uploadMechanism['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'].uploadUrl;
    const up = await fetch(url, { method: 'PUT', headers: { Authorization: headers.Authorization }, body: Buffer.from(m[1], 'base64') });
    if (!up.ok) return res.status(502).json({ error: 'Image upload failed.' });
    Object.assign(share, { shareMediaCategory: 'IMAGE', media: [{ status: 'READY', media: v.asset }] });
  }

  const post = await fetch('https://api.linkedin.com/v2/ugcPosts', {
    method: 'POST', headers,
    body: JSON.stringify({
      author, lifecycleState: 'PUBLISHED',
      specificContent: { 'com.linkedin.ugc.ShareContent': share },
      visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
    }),
  });
  if (!post.ok) return res.status(502).json({ error: `LinkedIn rejected the post (${post.status}).` });
  const id = post.headers.get('x-restli-id');
  res.json({ url: id ? `https://www.linkedin.com/feed/update/${id}/` : null });
});

app.use((err, req, res, next) => {
  console.error(err.message);
  res.status(err.status || 500).json({ error: err.status === 413 ? 'Image is too large (5 MB max).' : 'Something failed. If you were publishing, check LinkedIn before retrying.' });
});

app.listen(PORT, () => console.log(`PostPilot on ${BASE}`));
