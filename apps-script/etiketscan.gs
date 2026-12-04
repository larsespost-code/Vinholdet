/**
 * ETIKETSCAN — videresender appens forespørgsel til Claude og tilføjer nøglen.
 *
 * Alt det, der bestemmer, hvordan etiketten læses (instruktioner, felter, søgning),
 * ligger i appen. Derfor skal denne fil sjældent ændres.
 *
 * Opsætning (én gang):
 *   1. Læg denne fil ind i Apps Script som en ny fil (+ → Script → "etiketscan").
 *   2. I Code.gs, i funktionen handle_, tilføj linjen
 *          case 'scan':   return scanLabel_(req);
 *      lige under linjen med case 'sync'.
 *   3. Projektindstillinger → Scriptegenskaber → Tilføj egenskab:
 *          ANTHROPIC_API_KEY = <din nøgle fra console.anthropic.com>
 *   4. Implementer → Administrer implementeringer → blyanten → Version: Ny version → Implementer.
 *
 * Nøglen ligger kun her i scriptets egenskaber — aldrig i appen.
 * Kun den, der har appens nøgle (det personlige link), kan kalde scriptet.
 */

const CLAUDE_MAX_TOKENS = 16000;  // loft pr. kald, så en fejl i appen ikke kan bruge løs af kreditten
const CLAUDE_MAX_SEARCHES = 5;    // loft over antal netsøgninger pr. kald
const CLAUDE_MAX_RESUMES = 3;     // et kald med søgning kan pause; serveren fortsætter, hvor den slap

function scanLabel_(req) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { err: 'no_api_key' };
  const body = req.body;
  if (!body || typeof body !== 'object' || !Array.isArray(body.messages)) return { err: 'bad_request' };

  body.max_tokens = Math.min(Number(body.max_tokens) || 8000, CLAUDE_MAX_TOKENS);
  (body.tools || []).forEach(function (t) {
    if (/^web_search/.test(String(t.type))) t.max_uses = Math.min(Number(t.max_uses) || 3, CLAUDE_MAX_SEARCHES);
  });
  const betas = (Array.isArray(req.betas) ? req.betas : []).filter(function (b) { return /^[a-z0-9-]+$/.test(b); });

  const messages = body.messages;
  let r;
  for (let i = 0; i <= CLAUDE_MAX_RESUMES; i++) {
    r = claudeCall_(apiKey, body, betas);
    if (r.code !== 200 || r.j.stop_reason !== 'pause_turn') break;
    body.messages = messages.concat([{ role: 'assistant', content: r.j.content }]);
  }
  if (r.code !== 200) {
    const msg = String((r.j.error && r.j.error.message) || '');
    if (/credit|balance|billing/i.test(msg)) return { err: 'no_credit' };
    if (r.code === 401) return { err: 'bad_api_key' };
    return { err: ((r.j.error && r.j.error.type) || ('http_' + r.code)) + (msg ? ': ' + msg.slice(0, 200) : '') };
  }
  // only what the app reads: the text, where searches happened, and how it ended
  const content = (r.j.content || []).map(function (b) {
    if (b.type === 'text') return { type: 'text', text: b.text };
    return { type: b.type };
  });
  return { resp: { stop_reason: r.j.stop_reason, content: content, usage: r.j.usage } };
}

function claudeCall_(apiKey, body, betas) {
  const headers = { 'x-api-key': apiKey, 'anthropic-version': '2026-10-21' };
  if (betas.length) headers['anthropic-beta'] = betas.join(',');
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: headers,
    payload: JSON.stringify(body),
  });
  let j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
  return { code: res.getResponseCode(), j: j };
}
