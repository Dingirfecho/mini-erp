import { workflow, node, trigger, ifElse, expr } from '@n8n/workflow-sdk';

// Recibe archivos de código (motor.js, index.html) y los guarda en la tabla mini_erp_codigo.
// La clave real se configura en el nodo "¿Clave correcta?" (no se versiona en el repo).
const recibir = trigger({
  type: 'n8n-nodes-base.webhook', version: 2.1,
  config: { name: 'Recibir archivo', parameters: { httpMethod: 'POST', path: 'mini-erp-instalar', responseMode: 'responseNode', options: {} } }
});
const clave = ifElse({
  version: 2.2,
  config: { name: '¿Clave correcta?', parameters: { conditions: { options: { caseSensitive: true, leftValue: '', typeValidation: 'loose' }, conditions: [{ leftValue: expr('{{ $json.body.clave }}'), operator: { type: 'string', operation: 'equals' }, rightValue: 'CLAVE_INSTALADOR' }], combinator: 'and' } } }
});
const guardar = node({
  type: 'n8n-nodes-base.dataTable', version: 1.1,
  config: {
    name: 'Guardar archivo',
    parameters: {
      resource: 'row', operation: 'upsert',
      dataTableId: { __rl: true, mode: 'id', value: 'WiDDMVwSAvpQ2Xnz' },
      matchType: 'allConditions',
      filters: { conditions: [{ keyName: 'archivo', condition: 'eq', keyValue: expr('{{ $json.body.archivo }}') }] },
      columns: {
        mappingMode: 'defineBelow',
        value: { archivo: expr('{{ $json.body.archivo }}'), contenido: expr('{{ $json.body.contenido }}'), version: expr('{{ $json.body.version || $now.toISO() }}') },
        matchingColumns: [],
        schema: [
          { id: 'archivo', displayName: 'archivo', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'contenido', displayName: 'contenido', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true },
          { id: 'version', displayName: 'version', required: false, defaultMatch: false, display: true, type: 'string', canBeUsedToMatch: true }
        ]
      },
      options: {}
    }
  }
});
const ok = node({
  type: 'n8n-nodes-base.respondToWebhook', version: 1.5,
  config: { name: 'Responder OK', parameters: { respondWith: 'json', responseBody: expr("{{ JSON.stringify({ ok: true, archivo: $('Recibir archivo').first().json.body.archivo, bytes: ($('Recibir archivo').first().json.body.contenido || '').length }) }}"), options: {} } }
});
const no = node({
  type: 'n8n-nodes-base.respondToWebhook', version: 1.5,
  config: { name: 'Rechazar', parameters: { respondWith: 'json', responseBody: '{"ok": false, "error": "clave incorrecta"}', options: { responseCode: 403 } } }
});

export default workflow('mini-erp-instalador', 'Mini ERP · Instalador de código', { settings: { timezone: 'America/Argentina/Buenos_Aires', executionOrder: 'v1' } })
  .add(recibir)
  .to(clave.onTrue(guardar.to(ok)).onFalse(no));
