import { workflow, node, trigger, expr } from '@n8n/workflow-sdk';

const abrir = trigger({
  type: 'n8n-nodes-base.webhook', version: 2.1,
  config: { name: 'Abrir la app', parameters: { httpMethod: 'GET', path: 'mini-erp', responseMode: 'responseNode', options: {} } }
});
const leerHtml = node({
  type: 'n8n-nodes-base.dataTable', version: 1.1,
  config: { name: 'Leer pantalla', parameters: { resource: 'row', operation: 'get', dataTableId: { __rl: true, mode: 'id', value: 'WiDDMVwSAvpQ2Xnz' }, matchType: 'allConditions', filters: { conditions: [{ keyName: 'archivo', condition: 'eq', keyValue: 'index.html' }] }, returnAll: false, limit: 1 } }
});
const servir = node({
  type: 'n8n-nodes-base.respondToWebhook', version: 1.5,
  config: { name: 'Servir HTML', parameters: { respondWith: 'text', responseBody: expr('{{ $json.contenido }}'), options: { responseHeaders: { entries: [{ name: 'Content-Type', value: 'text/html; charset=utf-8' }, { name: 'Cache-Control', value: 'no-cache' }] } } } }
});

export default workflow('mini-erp-app', 'Mini ERP · App (pantallas)', { settings: { timezone: 'America/Argentina/Buenos_Aires', executionOrder: 'v1' } })
  .add(abrir)
  .to(leerHtml)
  .to(servir);
