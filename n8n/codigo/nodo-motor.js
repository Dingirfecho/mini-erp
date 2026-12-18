// Nodo Code "Motor" del workflow "Mini ERP · API".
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
