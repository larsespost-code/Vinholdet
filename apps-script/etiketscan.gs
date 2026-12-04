/**
 * ETIKETSCAN — læser et foto af vinens etiket med Claude og returnerer felterne.
 *
 * Opsætning (én gang):
 *   1. Læg denne fil ind i Apps Script som en ny fil (+ → Script → "etiketscan").
 *   2. I Code.gs, i funktionen handle_, tilføj linjen
 *          case 'scan':   return scanLabel_(req);
 *      lige under linjen med case 'sync'.
 *   3. Projektindstillinger → Scriptegenskaber → Tilføj egenskab:
 *          ANTHROPIC_API_KEY = <din nøgle fra console.anthropic.com>
 *   4. Implementer → Administrer implementeringer → blyanten → Version: Ny version → Implementer.
 *      Webapp-URL'en forbliver den samme.
 *
 * Søgning: kaldes med search:true, må Claude slå vinen op på nettet (højst 3 søgninger).
 * Det koster typisk 5–15 cent og tager 15–40 sekunder; en almindelig scanning ca. 1 cent.
 *
 * Nøglen ligger kun her i scriptets egenskaber — aldrig i appen.
 * Billedet sendes til Anthropic for at blive læst og gemmes ikke her.
 */

const SCAN_MODEL = 'claude-opus-5-5';

const SCAN_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['navn', 'land', 'region', 'appellation', 'drue1', 'drue2', 'aargang', 'type', 'vintype', 'drue_paa_etiketten'],
  properties: {
    navn:        { type: 'string', description: 'Vinens navn: producent og evt. cuvée, som på etiketten' },
    land:        { type: 'string', description: 'Landet på dansk, fx Frankrig, Italien, Spanien, Tyskland, Østrig, Portugal, USA' },
    region:      { type: 'string', description: 'Den store vingeografiske enhed, fx Bourgogne, Bordeaux, Rhône, Piemonte, Toscana, Mosel, Rioja' },
    appellation: { type: 'string', description: 'Den officielle appellation på etiketten (AOC/DOCG/DO/AVA/GI) uden endelsen; tom hvis den er det samme som regionen eller ikke står der' },
    drue1:       { type: 'string', description: 'Den dominerende druesort' },
    drue2:       { type: 'string', description: 'En yderligere druesort ved blend, ellers tom' },
    aargang:     { type: 'string', description: 'Årgangen som firecifret årstal, NV for non-vintage, eller tom' },
    type:        { type: 'string', description: 'Officiel type-/kvalitetsbetegnelse på etiketten, fx Grand Cru, Premier Cru, Brut, Spätlese, Riserva, Gran Reserva; ellers tom' },
    vintype:     { type: 'string', enum: ['Rød', 'Hvid', 'Rosé', 'Orange', 'Bobler', 'Restsød/Sød', ''] },
    drue_paa_etiketten: { type: 'boolean', description: 'true hvis druesorten står på etiketten, false hvis den er udledt af appellationen' },
  },
};

const SCAN_PROMPT = [
  'Du hjælper en dansk blindsmagnings-app. Billedet viser en vinetiket (evt. en bagetiket).',
  'Udfyld felterne ud fra det, der står på etiketten. Skriv region, appellation, druer og betegnelser på originalsproget som på etiketten (fx "Côte-Rôtie", "Brunello di Montalcino"), men landet på dansk.',
  'Står druesorten ikke på etiketten, så angiv den typiske dominerende drue for appellationen og vintypen (fx rød Gevrey-Chambertin → Pinot Noir, Chablis → Chardonnay, Barolo → Nebbiolo) og sæt drue_paa_etiketten til false.',
  'Er appellationen også selve regionen (fx Champagne, Rioja), så skriv den kun under region og lad appellation være tom.',
  'Lad et felt være tomt, hvis det hverken står på etiketten eller kan udledes sikkert. Gæt aldrig årgangen.',
].join('\n');

const SEARCH_PROMPT = [
  'Søg nu på nettet efter netop denne vin for at udfylde det, som etiketten ikke siger: producent, drue(r), appellation, region og evt. årgang.',
  'Brug navnet, producenten, appellationen og evt. lotkoder fra etiketten som søgeord. Producentens egen side, vinhandlere og vinmonopoler er gode kilder.',
  'Skriv kun noget, som kilderne bekræfter for netop denne cuvée. Navn skal være "Producent – Cuvée", hvis producenten findes.',
  'Svar til sidst med ét JSON-objekt og intet andet, med felterne: navn, land, region, appellation, drue1, drue2, aargang, type, vintype, drue_paa_etiketten, kilde.',
  'vintype er en af: Rød, Hvid, Rosé, Orange, Bobler, Restsød/Sød eller tom. drue_paa_etiketten er true, hvis druen er bekræftet af en kilde eller står på etiketten. kilde er URL\'en på den bedste kilde, ellers tom.',
].join('\n');

function anthropicCall_(apiKey, body) {
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post',
    contentType: 'application/json',
    muteHttpExceptions: true,
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
    },
    payload: JSON.stringify(body),
  });
  let j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
  return { code: res.getResponseCode(), j: j };
}

function apiError_(code, j) {
  const msg = String((j.error && j.error.message) || '');
  if (/credit|balance|billing/i.test(msg)) return 'no_credit';
  if (code === 401) return 'bad_api_key';
  return (j.error && j.error.type) || ('http_' + code);
}

// With search: Claude may look the wine up on the web (at most 3 searches), then answers in JSON text.
function searchLabel_(apiKey, mediaType, data) {
  const messages = [{
    role: 'user',
    content: [
      { type: 'image', source: { type: 'base64', media_type: mediaType, data: data } },
      { type: 'text', text: SCAN_PROMPT + '\n\n' + SEARCH_PROMPT },
    ],
  }];
  const body = {
    model: SCAN_MODEL,
    max_tokens: 8000,
    output_config: { effort: 'low' },
    fallbacks: 'default',
    tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 3 }],
    messages: messages,
  };
  let r;
  for (let turn = 0; turn < 3; turn++) {
    r = anthropicCall_(apiKey, body);
    if (r.code !== 200) return { scan: null, err: apiError_(r.code, r.j) };
    if (r.j.stop_reason !== 'pause_turn') break;
    body.messages = messages.concat([{ role: 'assistant', content: r.j.content }]); // the server resumes where it paused
  }
  if (r.j.stop_reason === 'refusal') return { scan: null, err: 'refusal' };
  const blocks = r.j.content || [];
  let last = -1;
  blocks.forEach(function (b, i) { if (b.type === 'web_search_tool_result') last = i; });
  const text = blocks.slice(last + 1).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  const a = text.indexOf('{'), z = text.lastIndexOf('}');
  if (a < 0 || z < a) return { scan: null, err: 'bad_answer', searched: true };
  try { return { scan: JSON.parse(text.slice(a, z + 1)), searched: true }; } catch (e) { return { scan: null, err: 'bad_answer', searched: true }; }
}

function scanLabel_(req) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { scan: null, err: 'no_api_key' };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(req.img || ''));
  if (!m) return { scan: null, err: 'bad_image' };
  if (req.search) return searchLabel_(apiKey, m[1], m[2]);

  const body = {
    model: SCAN_MODEL,
    max_tokens: 8000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCAN_SCHEMA } },
    fallbacks: 'default', // a declined request is retried on another model inside the same call
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: m[1], data: m[2] } },
        { type: 'text', text: SCAN_PROMPT },
      ],
    }],
  };
  const r = anthropicCall_(apiKey, body);
  const j = r.j;
  if (r.code !== 200) return { scan: null, err: apiError_(r.code, j) };
  if (j.stop_reason === 'refusal') return { scan: null, err: 'refusal' };
  const text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  try { return { scan: JSON.parse(text) }; } catch (e) { return { scan: null, err: 'bad_answer' }; }
}
