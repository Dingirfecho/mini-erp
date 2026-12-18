# Mini ERP en n8n

Sistema de gestión para una distribuidora/mayorista chica, armado **100 % en n8n**: la base de datos son Data Tables de n8n, la lógica corre en un nodo Code, la IA es un LLM (Gemini) llamado desde el workflow, y las pantallas las sirve un webhook de n8n.

- **App:** https://fedeandino.app.n8n.cloud/webhook/mini-erp
- **API:** `POST https://fedeandino.app.n8n.cloud/webhook/mini-erp-api` con `{ "accion": "...", "datos": {...}, "usuario": "...", "rol": "admin|supervisor|cajero|vendedor|deposito|repartidor" }`

La referencia funcional es el mapa de procesos que armamos a partir de un ERP argentino de mercado. Las pantallas, textos y marca son propios.

## Arquitectura

```
Navegador ──GET /webhook/mini-erp──► [Mini ERP · App] ── lee index.html de mini_erp_codigo
    │
    └──POST /webhook/mini-erp-api──► [Mini ERP · API]
          Leer código (motor.js) → Leer base (mini_erp_docs) → Motor (Code)
                                                               │  ¿usa IA? ──► LLM (Gemini) ──┐
                                                               │◄─────────────────────────────┘
                                                               └► Guardar cambios (upsert) → Responder

[Mini ERP · Piloto automático diario]  8:00 h → piloto (alertas + resumen IA) → cobranza automática
[Mini ERP · Instalador de código]      POST /webhook/mini-erp-instalar (con clave) → guarda motor.js / index.html
```

| Pieza | Dónde |
|---|---|
| Reglas de negocio (70 acciones, 11 procesos) | `n8n/codigo/motor.js` (función pura `motor(db, req, llm)`) |
| Nodo Code que la ejecuta | `n8n/codigo/nodo-motor.js` |
| Pantallas (17 vistas, HTML + JS sin dependencias) | `app/index.html` |
| Workflows (Workflow SDK de n8n) | `n8n/workflows/*.sdk.ts` |
| Datos | Data Table `mini_erp_docs` (coleccion, doc_id, data JSON) |
| Código instalado | Data Table `mini_erp_codigo` (archivo, contenido, version) |

`motor.js` e `index.html` **no** están pegados dentro de los workflows: viven en la tabla `mini_erp_codigo`. Así se actualizan sin tocar los workflows:

```bash
npm test                                   # prueba de punta a punta del motor (sin n8n)
MINI_ERP_CLAVE=<clave> scripts/instalar.sh # sube motor.js e index.html a n8n
```

La clave del instalador está en el nodo “¿Clave correcta?” del workflow *Mini ERP · Instalador de código* (no se versiona).

## Cobertura del mapa de procesos

| Proceso | Qué hace |
|---|---|
| 1. Venta de mostrador | Turnos con fondo inicial, venta por código/SKU/nombre, descuentos con tolerancia, varios medios de pago y vuelto, ticket o factura A/B, WhatsApp del comprobante, puntos, retiros con tope y aprobación, cierre con conteo por billetes y pase a caja fuerte, devoluciones con NC. |
| 2. Pedido mayorista | Presupuesto (borrador → enviado → aceptado/rechazado/vencido → convertido), pedido con retención automática (stock, límite de crédito, morosidad, monto alto, descuento del vendedor), liberar/rechazar, picking con escaneo, despacho con repartidor y facturación previa, tablero kanban arrastrable, avisos al cliente en cada cambio. |
| 3. Facturación electrónica | A/B/C y notas de crédito con selección de ítems, IVA por alícuota, numeración por punto de venta, CAE **simulado**, libro IVA ventas por mes, export CSV, PDF imprimible, facturación por lote. |
| 4. Compras | Panel de qué pedir (faltantes + rotación), OC con aprobación por monto, recepción por unidad/bulto/pallet con lote y vencimiento, comprobante del proveedor (manual o leído por IA desde foto/texto) con control contra remito y OC, lista de precios procesada por IA con variación y precio sugerido por margen, cuentas por pagar (vencido / 7 días / vigente), órdenes de pago. |
| 5. Inventario | Productos con SKU, códigos, IVA, costo, precio, margen, listas por tipo de cliente, ofertas por cantidad; precios masivos con vista previa; stock por almacén; ajustes con motivo y aprobación; conteo ciego con aprobación; traspasos pendiente → enviado → recibido; lotes y bajas; valuación a costo. |
| 6. Reparto | Repartidores con PIN, entregas, hoja de ruta ordenada, app del repartidor (foto + firma obligatorias, cobro, problema), link de seguimiento, gastos y rendición con diferencia a caja fuerte. |
| 7. Finanzas | Caja fuerte ARS/USD y banco, gastos con aprobación y centro de costo, cheques (cartera → depositado/endosado → cobrado/rechazado), transferencias, arqueos, conciliación bancaria pegando el extracto, cash flow 30/90 días con días críticos, compensación cliente-proveedor. |
| 8. Vendedores | Alta con zona, tope de descuento y comisión; pedidos que superan el tope van a aprobación; ranking del mes, avance de meta y comisiones. |
| 9. Clientes, CRM y cobranza | Cuenta corriente con límite y plazo, vista por vencido/por vencer/al día/a favor, antigüedad de deuda, cobros (incluye cheque), minutas, actividades y temperatura, **cobranza automática por WhatsApp** (tono según mora), difusiones. |
| 10. IA | **Pedido que entra por WhatsApp armado por la IA** (cliente, productos, cajas → unidades) para confirmar con un clic; asistente conversacional sobre los datos; piloto automático diario (stock bajo, clientes en riesgo, sin compras, margen bajo, vencimientos, pagos, cross-sell) con acciones ejecutables; lectura de comprobantes y listas de precios. Si el LLM falla, el motor usa reglas. |
| 11. Transversales | Roles con permisos validados en el servidor, aprobaciones como patrón común, auditoría de cada acción, mensajes por evento, reinicio de datos de demo. |

**Simulado en esta versión:** ARCA (CAE ficticio) y WhatsApp (los mensajes quedan registrados en *Auditoría y mensajes*). Fuera de alcance: contabilidad formal, sueldos, retenciones/IIBB, producción, consignaciones, multi-moneda.

## Datos de demo

“Distribuidora Demo” con 12 productos, 6 clientes, 3 proveedores, 2 vendedores, 2 repartidores, pedidos en distintos estados, deuda vencida y un lote vencido. Se recargan desde *Configuración → Reiniciar datos de demo* o con `{"accion":"reset_demo"}`.
