import { workflow, node, trigger } from '@n8n/workflow-sdk';

const cada = trigger({
  type: 'n8n-nodes-base.scheduleTrigger', version: 1.2,
  config: { name: 'Todos los días 8 h', parameters: { rule: { interval: [{ field: 'days', daysInterval: 1, triggerAtHour: 8, triggerAtMinute: 0 }] } } }
});
const piloto = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.2,
  config: { name: 'Correr piloto automático', parameters: { method: 'POST', url: 'https://fedeandino.app.n8n.cloud/webhook/mini-erp-api', sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: '{"accion":"piloto","usuario":"Piloto automático","rol":"admin","incluir_db":false}', options: { timeout: 120000 } } }
});
const cobranza = node({
  type: 'n8n-nodes-base.httpRequest', version: 4.2,
  config: { name: 'Cobranza automática por WhatsApp', parameters: { method: 'POST', url: 'https://fedeandino.app.n8n.cloud/webhook/mini-erp-api', sendBody: true, contentType: 'json', specifyBody: 'json', jsonBody: '{"accion":"cobranza_automatica","usuario":"Piloto automático","rol":"admin","incluir_db":false}', options: { timeout: 120000 } } }
});

export default workflow('mini-erp-piloto', 'Mini ERP · Piloto automático diario', { settings: { timezone: 'America/Argentina/Buenos_Aires', executionOrder: 'v1' } })
  .add(cada)
  .to(piloto)
  .to(cobranza);
