// Prueba de punta a punta del motor simulando la tabla de n8n (filas coleccion/doc_id/data).
const { motor } = require('../n8n/codigo/motor.js');
const filas = new Map();
function db() { const d = {}; for (const r of filas.values()) { if (r.data === 'null') continue; (d[r.coleccion] = d[r.coleccion] || {})[r.doc_id] = JSON.parse(r.data); } return d; }
let fallos = 0;
function run(accion, datos = {}, opts = {}) {
  const out = motor(db(), { accion, datos, usuario: opts.usuario || 'test', rol: opts.rol || 'admin', incluir_db: opts.db || false }, opts.llm || null);
  for (const c of out.cambios) filas.set(c.coleccion + '|' + c.doc_id, { coleccion: c.coleccion, doc_id: c.doc_id, data: c.data === null ? 'null' : JSON.stringify(c.data) });
  const r = out.respuesta;
  const esperado = opts.falla ? !r.ok : r.ok;
  if (!esperado) { fallos++; console.log('✗', accion, r.error || r.mensaje); } else console.log('✓', accion.padEnd(26), (r.mensaje || r.error || '').slice(0, 110));
  return r;
}
run('reset_demo');
let r = run('db', {}, { db: true });
const t = r.tablero;
console.log('  tablero: deuda vencida', t.deuda_vencida, 'pedidos', t.pedidos_pendientes, 'sugerencias', t.sugerencias_compra.length, 'aging', JSON.stringify(t.aging));
// 1 POS
const tu = run('turno_abrir', { cajero: 'Ana', fondo_inicial: 20000 }).turno_id;
run('pos_vender', { turno_id: tu, items: [{ producto_id: 'PRD-0001', cant: 2 }, { producto_id: 'PRD-0003', cant: 3 }], pagos: [{ medio: 'efectivo', monto: 10000 }] });
const v2 = run('pos_vender', { turno_id: tu, cliente_id: 'CLI-0002', items: [{ producto_id: 'PRD-0005', cant: 1 }], pagos: [{ medio: 'tarjeta', monto: 4410 }], comprobante: 'auto', enviar_por: 'whatsapp' });
run('pos_vender', { turno_id: tu, items: [{ producto_id: 'PRD-0005', cant: 1, desc_pct: 30 }] }, { rol: 'cajero', falla: true });
run('pos_devolver', { venta_id: v2.venta_id });
run('turno_retiro', { turno_id: tu, monto: 5000, motivo: 'pago flete' });
const ret = run('turno_retiro', { turno_id: tu, monto: 300000, motivo: 'adelanto' }, { rol: 'cajero' });
run('turno_cerrar', { turno_id: tu, billetes: { 10000: 2, 1000: 4, 100: 2 }, fondo_siguiente: 10000 });
// 2 Pedido mayorista
const pre = run('presupuesto_crear', { cliente_id: 'CLI-0006', items: [{ producto_id: 'PRD-0006', cant: 40 }, { producto_id: 'PRD-0008', cant: 12 }], enviar: true }).presupuesto;
run('presupuesto_estado', { presupuesto_id: pre.id, estado: 'aceptado' });
const ped = run('presupuesto_convertir', { presupuesto_id: pre.id }).pedido;
console.log('  pedido', ped.id, ped.estado, ped.motivos_retencion);
const pedR = run('pedido_crear', { cliente_id: 'CLI-0004', items: [{ producto_id: 'PRD-0004', cant: 500 }] }).pedido;
console.log('  retenido:', pedR.retenido, pedR.motivos_retencion);
run('pedido_preparar', { pedido_id: pedR.id }, { falla: true });
run('pedido_liberar', { pedido_id: pedR.id }, { rol: 'vendedor', falla: true });
run('aprobacion_resolver', { aprobacion_id: pedR.aprobacion_id, rechazar: true });
if (ped.estado === 'confirmado') {
  run('pedido_preparar', { pedido_id: ped.id });
  run('picking_escanear', { pedido_id: ped.id, codigo: 'FID-SPA-500', cant: 40 });
  run('picking_escanear', { pedido_id: ped.id, codigo: 'ACE-GIR-15', cant: 12 });
  run('pedido_despachar', { pedido_id: ped.id, repartidor_id: 'REP-0001', facturar: true });
}
run('pedido_mover', { pedido_id: 'PED-0005', estado: 'en_preparacion' });
run('pedido_mover', { pedido_id: 'PED-0005', estado: 'en_camino', repartidor_id: 'REP-0001' });
// 6 Reparto
const hr = run('hoja_crear', { repartidor_id: 'REP-0001' }).hoja_id;
run('hoja_iniciar', { hoja_id: hr });
let d1 = db();
const ents = d1.hojas_ruta[hr].entregas;
run('entrega_marcar', { entrega_id: ents[0], estado: 'entregada', pin: '0000', foto: 'x', firma: 'y' }, { falla: true });
run('entrega_marcar', { entrega_id: ents[0], estado: 'entregada', pin: '1234', foto: 'foto.jpg', firma: 'Juan', cobro: { medio: 'efectivo', monto: 50000 } });
if (ents[1]) run('entrega_marcar', { entrega_id: ents[1], estado: 'entregada', foto: 'f', firma: 'g', cobro: { medio: 'transferencia', monto: 20000 } });
run('hoja_gasto', { hoja_id: hr, concepto: 'combustible', monto: 8000 });
run('hoja_rendir', { hoja_id: hr, efectivo_contado: 41500 });
run('pedidos_facturar_lote');
// 3 Facturación
const fa = run('factura_emitir', { cliente_id: 'CLI-0002', items: [{ producto_id: 'PRD-0009', cant: 24 }], cuenta_corriente: true, descontar_stock: true }).factura;
console.log('  factura', fa.tipo, fa.numero, fa.neto, JSON.stringify(fa.iva), fa.total);
run('factura_emitir', { cliente_id: 'CLI-0005', tipo: 'A', items: [{ producto_id: 'PRD-0009', cant: 1 }] }, { falla: true });
run('nota_credito', { factura_id: fa.id, items_idx: [0], reponer_stock: true });
// 9 Clientes y cobranza
run('cliente_guardar', { nombre: 'Nuevo Mayorista SRL', tipo: 'mayorista', cond_iva: 'RI', cuit: '30-12345678-9', cc_habilitada: true, limite_credito: 300000, telefono: '+54 9 11 5555-0999' });
run('cliente_guardar', { nombre: 'Sin CUIT', tipo: 'mayorista', cond_iva: 'RI' }, { falla: true });
run('cobro_registrar', { cliente_id: 'CLI-0004', monto: 50000, medio: 'transferencia', referencia: 'OP 123' });
run('cobro_registrar', { cliente_id: 'CLI-0001', monto: 30000, medio: 'cheque', cheque: { numero: '999', banco: 'Nación', vence: '2027-01-10' } });
run('minuta', { cliente_id: 'CLI-0001', monto: 3500, concepto: 'flete' });
run('actividad_crear', { cliente_id: 'CLI-0004', tipo: 'reunion', nota: 'visita', temperatura: 'caliente' });
run('cobranza_automatica');
run('difusion', { tipo: 'mayorista', plantilla: 'Hola {nombre}, llegó la nueva lista.' });
// 4 Compras
run('remito_recibir', { oc_id: 'OC-0001', items: [{ producto_id: 'PRD-0004', cant: 7, unidad: 'bulto', lote: 'C-1', vence: '2027-06-01' }] });
r = run('comprobante_prov_cargar', { proveedor_id: 'PRV-0001', numero: '0005-00000077', items: [{ producto_id: 'PRD-0004', cant: 168, costo: 1010 }] });
console.log('  diferencias:', r.comprobante.diferencias);
r = run('comprobante_prov_cargar', { imagen_base64: 'x' }, { llm: '```json\n{"proveedor":"Molinos y Almacén SRL","cuit":"30-70333444-9","tipo":"A","numero":"0003-00012399","fecha":"2026-12-17","items":[{"codigo":"","descripcion":"Yerba mate Monte Verde 1kg","cantidad":50,"precio_unitario":3050}],"total":184525}\n```' });
const oc = run('oc_crear', { proveedor_id: 'PRV-0002', items: [{ producto_id: 'PRD-0007', cant: 1200 }] }, { rol: 'compras' });
console.log('  oc estado', oc.orden.estado);
run('oc_aprobar', { oc_id: oc.orden.id });
run('remito_recibir', { oc_id: oc.orden.id });
const lp = run('lista_precios_procesar', { proveedor_id: 'PRV-0002', texto: 'YER-1KG;Yerba mate 1 kg;3400\nFID-SPA-500;Fideos spaghetti 500 g;800\nXX1;Polenta 500 g;600' });
console.log('  lista:', JSON.stringify(lp.filas.map(f => [f.nombre || f.descripcion, f.variacion_pct, f.precio_sugerido, f.alerta])));
run('lista_precios_aplicar', { lista_id: lp.lista_id });
run('orden_pago', { proveedor_id: 'PRV-0002', comprobantes: [{ id: 'CP-0001' }], cuenta_id: 'banco' });
run('compras_generar_sugeridas');
// 5 Inventario
run('producto_guardar', { nombre: 'Jugo en polvo', sku: 'JUG-POL', costo: 150, precio: 300, iva: 21, minimo: 50, stock_inicial: 100, proveedor_id: 'PRV-0001' });
run('producto_guardar', { nombre: 'Dup', sku: 'JUG-POL' }, { falla: true });
r = run('precios_masivo', { categoria: 'Bebidas', tipo: 'porcentaje', valor: 8, aplica: 'venta', vista_previa: true });
run('precios_masivo', { categoria: 'Bebidas', tipo: 'porcentaje', valor: 8, aplica: 'venta' });
run('ajuste_stock', { producto_id: 'PRD-0012', cant: -1, motivo: 'rotura' });
run('ajuste_stock', { producto_id: 'PRD-0005', cant: -100, motivo: 'robo' }, { rol: 'deposito' });
const cn = run('conteo_crear', { almacen: 'central', items: [{ producto_id: 'PRD-0010', contado: 60 }] }).conteo_id;
run('conteo_aprobar', { conteo_id: cn });
run('traspaso_crear', { origen: 'central', destino: 'sucursal', items: [{ producto_id: 'PRD-0003', cant: 20 }] });
d1 = db(); const trs = Object.keys(d1.traspasos)[0];
run('traspaso_estado', { traspaso_id: trs, estado: 'enviado' });
run('traspaso_estado', { traspaso_id: trs, estado: 'recibido' });
run('lote_baja', { producto_id: 'PRD-0012', lote: 'L-2298' });
// 7 Finanzas
run('gasto_cargar', { categoria: 'Luz', monto: 120000, cuenta_id: 'banco' });
run('gasto_aprobar', { gasto_id: 'GAS-0002' });
run('transferencia_cuentas', { origen: 'banco', destino: 'caja_fuerte', monto: 100000 });
run('cheque_estado', { cheque_id: 'CHQ-0001', estado: 'depositado' });
run('cheque_estado', { cheque_id: 'CHQ-0001', estado: 'cobrado' });
run('arqueo', { cuenta_id: 'caja_fuerte', contado: 1000000, tipo: 'sorpresivo' });
run('conciliar', { extracto: '2026-12-18;Transferencia recibida;50000\n2026-12-18;Comisión mantenimiento;-1500\n2026-12-18;Desconocido;777', ajustar_comisiones: true });
run('compensar', { cliente_id: 'CLI-0001', proveedor_id: 'PRV-0001', monto: 1000 });
// 8 Vendedores
run('vendedor_guardar', { nombre: 'Pablo Sosa', zona: 'Merlo', tope_descuento: 3, comision_pct: 2.5, meta_mensual: 2000000 });
r = run('pedido_crear', { cliente_id: 'CLI-0006', vendedor_id: 'VEN-0001', items: [{ producto_id: 'PRD-0006', cant: 10, desc_pct: 9 }] });
console.log('  motivos:', r.pedido.motivos_retencion);
// 10 IA
r = run('pedido_desde_mensaje', { texto: 'Hola, soy del Almacén Don Tito. Mandame 2 cajas de gaseosa cola, 10 yerbas y 5 lavandinas', telefono: '1155550101' });
console.log('  borrador reglas:', JSON.stringify(r.borrador));
r = run('pedido_desde_mensaje', { texto: 'x', confirmar: true }, { llm: '{"cliente_id":"CLI-0003","items":[{"producto_id":"PRD-0003","descripcion":"agua","cantidad":12,"confianza":"alta"}],"entrega":"envio","notas":""}' });
r = run('asistente', { pregunta: '¿Quién me debe más?' });
console.log('  asistente:', r.respuesta);
r = run('piloto', {}, { db: true });
const al = Object.values(r.db.alertas).filter(a => a.estado === 'abierta');
console.log('  alertas:', al.map(a => a.tipo + ': ' + a.texto).join('\n    '));
const conAcc = al.find(a => a.accion && a.tipo === 'stock_bajo') || al.find(a => a.accion);
if (conAcc) run('alerta_ejecutar', { alerta_id: conAcc.id });
// 11 Transversales
d1 = db();
for (const a of Object.values(d1.aprobaciones).filter(a => a.estado === 'pendiente')) run('aprobacion_resolver', { aprobacion_id: a.id });
run('config_guardar', { tolerancia_descuento: 12 }, { rol: 'cajero', falla: true });
r = run('db', {}, { db: true });
console.log('  tablero final:', JSON.stringify({ ventas_hoy: r.tablero.ventas_hoy, deuda_vencida: r.tablero.deuda_vencida, caja: r.tablero.caja, comisiones: r.tablero.comisiones.map(c => [c.nombre, c.vendido, c.comision]), libro: r.tablero.libro_iva, cf: r.tablero.cashflow.d30.minimo }));
console.log('  tamaño respuesta db:', JSON.stringify(r).length, 'filas:', filas.size);
console.log(fallos ? `\n${fallos} FALLOS` : '\nTODO OK');
process.exit(fallos ? 1 : 0);
