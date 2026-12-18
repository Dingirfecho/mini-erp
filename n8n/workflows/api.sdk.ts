import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

const recibir = trigger({
  type: 'n8n-nodes-base.webhook', version: 2.1,
  config: { name: 'Recibir pedido', parameters: { httpMethod: 'POST', path: 'mini-erp-api', responseMode: 'responseNode', options: { allowedOrigins: '*' } } }
});
const leerCodigo = node({
  type: 'n8n-nodes-base.dataTable', version: 1.1,
  config: { name: 'Leer código', executeOnce: true, parameters: { resource: 'row', operation: 'get', dataTableId: { __rl: true, mode: 'id', value: 'WiDDMVwSAvpQ2Xnz' }, matchType: 'allConditions', filters: { conditions: [{ keyName: 'archivo', condition: 'eq', keyValue: 'motor.js' }] }, returnAll: false, limit: 1 } }
});
const leerBase = node({
  type: 'n8n-nodes-base.dataTable', version: 1.1,
  config: { name: 'Leer base', executeOnce: true, alwaysOutputData: true, parameters: { resource: 'row', operation: 'get', dataTableId: { __rl: true, mode: 'id', value: '3OI7y78qTpCzomGR' }, returnAll: true } }
});
const motor = node({
  type: 'n8n-nodes-base.code', version: 2,
  config: { name: 'Motor', parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: `// Nodo Code "Motor" del workflow "Mini ERP · API".
// La lógica de negocio vive en motor.js, guardado en la tabla mini_erp_codigo (se sube con scripts/instalar.sh).
// Corre dos veces cuando la acción usa IA: 1) arma el pedido al LLM, 2) recibe su respuesta y ejecuta.
const filaCodigo = $('Leer código').first().json;
if (!filaCodigo || !filaCodigo.contenido) {
  return [{ json: { coleccion: '_sys', doc_id: 'error', data: '', _respuesta: JSON.stringify({ ok: false, error: 'Falta instalar motor.js en la tabla mini_erp_codigo.' }) } }];
}
const lib = new Function([filaCodigo.contenido, 'return { motor, promptLLM, ACCIONES_LLM };'].join(String.fromCharCode(10)))();

const db = {};
for (const it of $('Leer base').all()) {
  const r = it.json;
  if (!r.coleccion || String(r.coleccion).startsWith('_') || !r.data || r.data === 'null') continue;
  try { (db[r.coleccion] = db[r.coleccion] || {})[r.doc_id] = JSON.parse(r.data); } catch (e) { /* fila corrupta: se ignora */ }
}

const w = $('Recibir pedido').first().json;
const req = Object.assign({ accion: 'db' }, (w.body && typeof w.body === 'object') ? w.body : {});

// Fase 1: si la acción usa IA, devolvemos el pedido al LLM y el workflow vuelve a este nodo con la respuesta.
if ($runIndex === 0 && lib.ACCIONES_LLM.includes(req.accion)) {
  const p = lib.promptLLM(db, req);
  if (p) {
    const parts = [{ text: p.texto }];
    if (p.imagen) parts.push({ inline_data: { mime_type: p.mime || 'image/jpeg', data: String(p.imagen).replace(/^data:[^,]+,/, '') } });
    return [{ json: { __llm: { contents: [{ parts }], generationConfig: p.json ? { responseMimeType: 'application/json', temperature: 0.2 } : { temperature: 0.4 } } } }];
  }
}

// Fase 2 (o acción sin IA): texto del LLM si lo hubo; si el LLM falló, el motor usa reglas.
let llm = null;
if ($runIndex > 0) {
  const j = $input.first().json || {};
  const parts = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
  llm = parts ? parts.map(p => p.text || '').join('') : null;
}

let out;
try { out = lib.motor(db, req, llm); }
catch (e) { out = { respuesta: { ok: false, error: 'Error interno: ' + e.message }, cambios: [] }; }

const items = out.cambios.map(c => ({ json: { coleccion: c.coleccion, doc_id: c.doc_id, data: c.data === null ? 'null' : JSON.stringify(c.data) } }));
if (!items.length) items.push({ json: { coleccion: '_sys', doc_id: 'ultima_lectura', data: new Date().toISOString() } });
items[0].json._respuesta = JSON.stringify(out.respuesta);
return items;
` } }
});
const necesitaLLM = ifElse({
  version: 2.2,
  config: { name: '¿Usa IA?', parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ leftValue: expr('{{ $json.__llm !== undefined }}'), operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and' } } }
});
const gemini = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.2,
  config: {
    name: 'LLM (Gemini)', onError: 'continueRegularOutput',
    parameters: { method: 'POST', url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent', authentication: 'predefinedCredentialType', nodeCredentialType: 'googlePalmApi', sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: expr('{{ JSON.stringify($json.__llm) }}'), options: { timeout: 60000 } },
    credentials: { googlePalmApi: { id: '1hhEA57CLZty6fM9', name: 'Google Gemini(PaLM) Api account' } }
  }
});
const guardar = node({
  type: 'n8n-nodes-base.dataTable', version: 1.1,
  config: {
    name: 'Guardar cambios',
    parameters: {
      resource: 'row', operation: 'upsert',
      dataTableId: { __rl: true, mode: 'id', value: '3OI7y78qTpCzomGR' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'coleccion', condition: 'eq', keyValue: expr('{{ $json.coleccion }}') }, { keyName: 'doc_id', condition: 'eq', keyValue: expr('{{ $json.doc_id }}') }] },
      columns: {
        mappingMode: 'defineBelow',
        value: { coleccion: expr('{{ $json.coleccion }}'), doc_id: expr('{{ $json.doc_id }}'), data: expr('{{ $json.data }}') },
        matchingColumns: [],
        schema: [
          { id: 'coleccion', displayName: 'coleccion', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'doc_id', displayName: 'doc_id', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'data', displayName: 'data', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true }
        ]
      },
      options: {}
    }
  }
});
const responder = node({
  type: 'n8n-nodes-base.respondToWebhook', version: 1.5,
  config: { name: 'Responder', executeOnce: true, parameters: { respondWith: 'text', responseBody: expr("{{ $('Motor').first().json._respuesta }}"), options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }] } } } }
});

export default workflow('mini-erp-api', 'Mini ERP · API', { settings: { timezone: 'America/Argentina/Buenos_Aires', executionOrder: 'v1', executionTimeout: 300 } })
  .add(recibir)
  .to(leerCodigo)
  .to(leerBase)
  .to(motor)
  .to(necesitaLLM.onTrue(gemini.to(motor)).onFalse(guardar.to(responder)));
