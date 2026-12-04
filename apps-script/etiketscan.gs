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

function scanLabel_(req) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('ANTHROPIC_API_KEY');
  if (!apiKey) return { scan: null, err: 'no_api_key' };
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(String(req.img || ''));
  if (!m) return { scan: null, err: 'bad_image' };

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
  const code = res.getResponseCode();
  let j = {};
  try { j = JSON.parse(res.getContentText() || '{}'); } catch (e) {}
  if (code !== 200) {
    const msg = String((j.error && j.error.message) || '');
    if (/credit|balance|billing/i.test(msg)) return { scan: null, err: 'no_credit' };
    if (code === 401) return { scan: null, err: 'bad_api_key' };
    return { scan: null, err: (j.error && j.error.type) || ('http_' + code) };
  }
  if (j.stop_reason === 'refusal') return { scan: null, err: 'refusal' };
  const text = (j.content || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
  try { return { scan: JSON.parse(text) }; } catch (e) { return { scan: null, err: 'bad_answer' }; }
}
