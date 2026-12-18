// ============================================================================
// Mini ERP · Motor de reglas
// Se copia TAL CUAL dentro del nodo Code "Motor" del workflow "Mini ERP · API".
// Si cambiás una regla acá, regenerá el workflow (npm run build) y subilo.
// Función pura: motor(db, req, llm) -> { respuesta, cambios }
//   db: { coleccion: { id: doc } }   req: { accion, datos, usuario, rol }
//   llm: texto devuelto por el LLM (o null)
// ============================================================================

const COLECCIONES = ['config','almacenes','productos','clientes','proveedores','vendedores','repartidores',
  'presupuestos','pedidos','facturas','cc_movs','turnos','ventas','cuentas','tes_movs','gastos','cheques',
  'ordenes_compra','remitos','comprobantes_prov','ordenes_pago','stock_movs','conteos','traspasos',
  'entregas','hojas_ruta','aprobaciones','auditoria','mensajes','actividades','alertas','listas_precios_prov'];

const ROLES_APRUEBAN = ['admin', 'supervisor'];

// ---------- utilidades ----------
const r2 = n => Math.round((Number(n) || 0) * 100) / 100;
const ahoraISO = () => new Date().toISOString();
const hoy = () => new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10); // hora Argentina
const sumarDias = (f, d) => { const x = new Date(f + 'T12:00:00Z'); x.setUTCDate(x.getUTCDate() + d); return x.toISOString().slice(0, 10); };
const difDias = (a, b) => Math.round((new Date(a + 'T12:00:00Z') - new Date(b + 'T12:00:00Z')) / 864e5);
const lista = (db, c) => Object.values(db[c] || {});
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
const fmt = n => '$ ' + r2(n).toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

class ErrorNegocio extends Error {}
const fallar = m => { throw new ErrorNegocio(m); };

// ---------- contexto de escritura ----------
function crearCtx(db, req) {
  const cambios = {};
  const ctx = {
    db, req,
    usuario: req.usuario || 'admin',
    rol: req.rol || 'admin',
    get(c, id) { return db[c] && db[c][id]; },
    req2(c, id, que) { const d = ctx.get(c, id); if (!d) fallar(`No existe ${que || c} "${id}".`); return d; },
    put(c, doc) {
      db[c] = db[c] || {};
      db[c][doc.id] = doc;
      cambios[c + '|' + doc.id] = { coleccion: c, doc_id: doc.id, data: doc };
      return doc;
    },
    borrar(c, id) {
      if (db[c]) delete db[c][id];
      cambios[c + '|' + id] = { coleccion: c, doc_id: id, data: null };
    },
    nuevoId(prefijo) {
      const cfg = ctx.config();
      cfg.contadores = cfg.contadores || {};
      let id;
      do {
        cfg.contadores[prefijo] = (cfg.contadores[prefijo] || 0) + 1;
        id = prefijo + '-' + String(cfg.contadores[prefijo]).padStart(4, '0');
      } while (COLECCIONES.some(c => db[c] && db[c][id]));
      ctx.put('config', cfg);
      return id;
    },
    config() { return (db.config && db.config.general) || { id: 'general', contadores: {} }; },
    auditar(accion, detalle) {
      const id = 'AUD-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      ctx.put('auditoria', { id, fecha: ahoraISO(), usuario: ctx.usuario, rol: ctx.rol, accion, detalle: String(detalle || '').slice(0, 300) });
    },
    mensaje(destino, texto, evento) {
      const id = ctx.nuevoId('MSG');
      ctx.put('mensajes', { id, fecha: ahoraISO(), canal: 'whatsapp', destino, texto, evento, estado: 'simulado' });
      return id;
    },
    aprobacion(tipo, ref, motivo, payload) {
      const id = ctx.nuevoId('APR');
      ctx.put('aprobaciones', { id, tipo, ref, motivo, payload: payload || null, solicitante: ctx.usuario, estado: 'pendiente', fecha: ahoraISO() });
      return id;
    },
    exigirSupervisor() { if (!ROLES_APRUEBAN.includes(ctx.rol)) fallar('Esta acción necesita un supervisor o administrador.'); },
    cambios: () => Object.values(cambios),
  };
  return ctx;
}

// ---------- stock ----------
function stockDe(p, alm) { return alm ? Number((p.stock || {})[alm] || 0) : Object.values(p.stock || {}).reduce((a, b) => a + Number(b || 0), 0); }
function moverStock(ctx, productoId, almacen, cant, tipo, ref) {
  const p = ctx.req2('productos', productoId, 'el producto');
  p.stock = p.stock || {};
  p.stock[almacen] = r2(Number(p.stock[almacen] || 0) + cant);
  ctx.put('productos', p);
  const id = 'SM-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  ctx.put('stock_movs', { id, fecha: ahoraISO(), producto_id: productoId, almacen, cant: r2(cant), tipo, ref });
}

// ---------- precios e ítems ----------
function armarItems(ctx, items, cliente) {
  if (!Array.isArray(items) || !items.length) fallar('Cargá al menos un producto.');
  const cfg = ctx.config();
  return items.map(it => {
    if (it.manual) return { producto_id: null, nombre: it.nombre || 'Ítem manual', cant: Number(it.cant) || 1, precio: r2(it.precio), iva: Number(it.iva ?? 21), desc_pct: Number(it.desc_pct || 0) };
    const p = ctx.req2('productos', it.producto_id, 'el producto');
    let precio = Number(it.precio ?? p.precio);
    if (it.precio == null && cliente && cliente.lista && p.listas && p.listas[cliente.lista] != null) precio = Number(p.listas[cliente.lista]);
    const cant = Number(it.cant) || 1;
    // ofertas escalonadas por cantidad
    if (it.precio == null && Array.isArray(p.escalas)) {
      const esc = p.escalas.filter(e => cant >= e.desde).sort((a, b) => b.desde - a.desde)[0];
      if (esc) precio = r2(precio * (1 - esc.desc_pct / 100));
    }
    return { producto_id: p.id, nombre: p.nombre, cant, precio: r2(precio), iva: Number(p.iva ?? 21), desc_pct: Number(it.desc_pct || 0) };
  });
}
function totalItems(items, descGeneral) {
  const bruto = items.reduce((a, i) => a + i.cant * i.precio * (1 - (i.desc_pct || 0) / 100), 0);
  return r2(bruto * (1 - (Number(descGeneral) || 0) / 100));
}
function maxDesc(items, descGeneral) { return Math.max(Number(descGeneral) || 0, ...items.map(i => i.desc_pct || 0)); }

// ---------- cuenta corriente ----------
function saldoCC(db, tipo, id) {
  return r2(lista(db, 'cc_movs').filter(m => m.tercero_tipo === tipo && m.tercero_id === id).reduce((a, m) => a + (m.debe || 0) - (m.haber || 0), 0));
}
function deudaVencida(db, tipo, id, fecha) {
  // FIFO: los haberes cancelan los debes más viejos
  const movs = lista(db, 'cc_movs').filter(m => m.tercero_tipo === tipo && m.tercero_id === id).sort((a, b) => (a.fecha < b.fecha ? -1 : 1));
  let haber = movs.reduce((a, m) => a + (m.haber || 0), 0);
  const pendientes = [];
  for (const m of movs.filter(m => m.debe > 0)) {
    const aplica = Math.min(haber, m.debe); haber -= aplica;
    const resto = r2(m.debe - aplica);
    if (resto > 0) pendientes.push({ ...m, pendiente: resto });
  }
  const f = fecha || hoy();
  const vencido = r2(pendientes.filter(m => m.vence && m.vence < f).reduce((a, m) => a + m.pendiente, 0));
  const porVencer7 = r2(pendientes.filter(m => m.vence && m.vence >= f && difDias(m.vence, f) <= 7).reduce((a, m) => a + m.pendiente, 0));
  const masVieja = pendientes.filter(m => m.vence && m.vence < f).map(m => difDias(f, m.vence)).sort((a, b) => b - a)[0] || 0;
  return { vencido, porVencer7, pendientes, diasMora: masVieja };
}
function movCC(ctx, tipo, terceroId, concepto, debe, haber, vence, comprobante) {
  const id = ctx.nuevoId('CC');
  return ctx.put('cc_movs', { id, fecha: hoy(), tercero_tipo: tipo, tercero_id: terceroId, concepto, debe: r2(debe), haber: r2(haber), vence: vence || null, comprobante: comprobante || null });
}

// ---------- tesorería ----------
function movTesoreria(ctx, cuentaId, monto, concepto, ref) {
  const c = ctx.req2('cuentas', cuentaId, 'la cuenta');
  c.saldo = r2((c.saldo || 0) + monto);
  ctx.put('cuentas', c);
  const id = ctx.nuevoId('TM');
  ctx.put('tes_movs', { id, fecha: hoy(), cuenta_id: cuentaId, monto: r2(monto), concepto, ref: ref || null, conciliado: false });
}
const cuentaPorMedio = (medio) => (medio === 'transferencia' || medio === 'banco' || medio === 'tarjeta' || medio === 'qr' || medio === 'billetera') ? 'banco' : 'caja_fuerte';

// ---------- facturación electrónica (ARCA simulado) ----------
function emitirFactura(ctx, { cliente_id, items, desc_general, origen, tipo, asociada }) {
  const cfg = ctx.config();
  const cli = cliente_id ? ctx.get('clientes', cliente_id) : null;
  let t = tipo;
  if (!t) t = cfg.cond_iva_empresa === 'MT' ? 'C' : (cli && cli.cond_iva === 'RI' ? 'A' : 'B');
  if ((t === 'A' || t === 'NCA') && !(cli && cli.cuit)) fallar('La factura A exige CUIT y razón social del cliente.');
  const factor = 1 - (Number(desc_general) || 0) / 100;
  const ivas = {}; let neto = 0, total = 0;
  for (const i of items) {
    const linea = i.cant * i.precio * (1 - (i.desc_pct || 0) / 100) * factor;
    const n = t.endsWith('C') ? linea : linea / (1 + i.iva / 100);
    neto += n; total += linea;
    if (!t.endsWith('C')) ivas[i.iva] = r2((ivas[i.iva] || 0) + linea - n);
  }
  const clave = 'num_' + t;
  cfg[clave] = (cfg[clave] || 0) + 1; ctx.put('config', cfg);
  const numero = String(cfg.punto_venta || 1).padStart(5, '0') + '-' + String(cfg[clave]).padStart(8, '0');
  const id = ctx.nuevoId('FC');
  const cae = String(Math.floor(7e13 + Math.random() * 9e12));
  const fac = {
    id, tipo: t, numero, fecha: hoy(), cliente_id: cliente_id || null, cliente_nombre: cli ? cli.nombre : 'Consumidor final',
    items, neto: r2(neto), iva: ivas, total: r2(total), estado: 'autorizada', modo: 'simulado',
    cae, cae_vto: sumarDias(hoy(), 10), origen: origen || null, asociada: asociada || null,
  };
  ctx.put('facturas', fac);
  return fac;
}

// ---------- retenciones automáticas de pedidos ----------
function motivosRetencion(ctx, ped) {
  const db = ctx.db, cfg = ctx.config(), mot = [];
  for (const i of ped.items) {
    if (!i.producto_id) continue;
    const p = ctx.get('productos', i.producto_id);
    const comprometido = lista(db, 'pedidos').filter(x => x.id !== ped.id && ['confirmado', 'en_preparacion'].includes(x.estado))
      .reduce((a, x) => a + x.items.filter(y => y.producto_id === i.producto_id).reduce((s, y) => s + y.cant, 0), 0);
    if (stockDe(p, ped.almacen) - comprometido < i.cant) mot.push(`Sin stock suficiente de ${p.nombre}`);
  }
  if (ped.condicion === 'cc') {
    const cli = ctx.get('clientes', ped.cliente_id);
    if (!cli.cc_habilitada) mot.push('El cliente no tiene cuenta corriente habilitada');
    else if (saldoCC(db, 'cliente', cli.id) + ped.total > (cli.limite_credito || 0)) mot.push('Supera el límite de crédito');
    if (deudaVencida(db, 'cliente', cli.id).vencido > 0) mot.push('Cliente con deuda vencida');
  }
  if (ped.total >= (cfg.monto_alto_pedido || Infinity)) mot.push('Monto alto');
  if (ped.vendedor_id) {
    const v = ctx.get('vendedores', ped.vendedor_id);
    if (v && maxDesc(ped.items, ped.desc_general) > (v.tope_descuento || 0)) mot.push('Descuento mayor al tope del vendedor');
  } else if (maxDesc(ped.items, ped.desc_general) > (cfg.tolerancia_descuento || 0)) mot.push('Descuento mayor a la tolerancia');
  return mot;
}
function cambiarEstadoPedido(ctx, ped, estado, nota) {
  ped.estado = estado;
  ped.historial = ped.historial || [];
  ped.historial.push({ fecha: ahoraISO(), estado, usuario: ctx.usuario, nota: nota || '' });
  ctx.put('pedidos', ped);
  const cli = ctx.get('clientes', ped.cliente_id);
  const txt = { confirmado: 'confirmamos tu pedido', en_preparacion: 'estamos preparando tu pedido', en_camino: 'tu pedido salió para entrega', entregado: 'entregamos tu pedido', cancelado: 'tu pedido fue cancelado' }[estado];
  if (cli && txt) ctx.mensaje(cli.telefono || cli.nombre, `Hola ${cli.nombre}, ${txt} ${ped.numero}. Total ${fmt(ped.total)}.`, 'pedido_' + estado);
}

// ---------- acciones ----------
const A = {};

// ===== 1. Venta de mostrador =====
A.turno_abrir = (ctx, d) => {
  if (lista(ctx.db, 'turnos').some(t => t.estado === 'abierto' && t.cajero === (d.cajero || ctx.usuario))) fallar('Ese cajero ya tiene un turno abierto.');
  const id = ctx.nuevoId('TUR');
  ctx.put('turnos', { id, cajero: d.cajero || ctx.usuario, apertura: ahoraISO(), fondo_inicial: r2(d.fondo_inicial), estado: 'abierto', efectivo_ventas: 0, otros_medios: {}, retiros: [] });
  return { ok: true, turno_id: id, mensaje: `Turno ${id} abierto con fondo ${fmt(d.fondo_inicial)}.` };
};
A.pos_vender = (ctx, d) => {
  const t = ctx.req2('turnos', d.turno_id, 'el turno');
  if (t.estado !== 'abierto') fallar('El turno está cerrado.');
  const cli = d.cliente_id ? ctx.req2('clientes', d.cliente_id, 'el cliente') : null;
  const items = armarItems(ctx, d.items, cli);
  const total = totalItems(items, d.desc_general);
  const cfg = ctx.config();
  if (maxDesc(items, d.desc_general) > (cfg.tolerancia_descuento || 0) && !ROLES_APRUEBAN.includes(ctx.rol) && !d.autorizado_por)
    fallar(`El descuento supera la tolerancia (${cfg.tolerancia_descuento}%). Pedí autorización a un supervisor.`);
  const pagos = (d.pagos && d.pagos.length ? d.pagos : [{ medio: 'efectivo', monto: total }]).map(p => ({ medio: p.medio, monto: r2(p.monto) }));
  const pagado = r2(pagos.reduce((a, p) => a + p.monto, 0));
  if (pagado < total - 0.01) fallar(`Faltan ${fmt(total - pagado)} para completar el cobro.`);
  const vuelto = r2(pagado - total);
  const alm = d.almacen || cfg.almacen_defecto || 'central';
  const id = ctx.nuevoId('VTA');
  for (const i of items) if (i.producto_id) moverStock(ctx, i.producto_id, alm, -i.cant, 'venta_mostrador', id);
  // efectivo neto de vuelto
  let restante = total;
  for (const p of pagos) {
    const aplicado = Math.min(p.monto, restante); restante = r2(restante - aplicado);
    if (p.medio === 'efectivo') t.efectivo_ventas = r2(t.efectivo_ventas + aplicado);
    else if (p.medio === 'cuenta_corriente') {
      if (!cli) fallar('Para vender a cuenta corriente elegí un cliente.');
      movCC(ctx, 'cliente', cli.id, `Venta mostrador ${id}`, aplicado, 0, sumarDias(hoy(), cli.dias_plazo || 30), id);
    } else t.otros_medios[p.medio] = r2((t.otros_medios[p.medio] || 0) + aplicado);
  }
  ctx.put('turnos', t);
  let factura = null;
  if (d.comprobante && d.comprobante !== 'ticket') factura = emitirFactura(ctx, { cliente_id: cli && cli.id, items, desc_general: d.desc_general, origen: { tipo: 'venta', id }, tipo: d.comprobante === 'auto' ? null : d.comprobante });
  const puntos = cli ? Math.floor(total / (cfg.pesos_por_punto || 1000)) : 0;
  if (cli && puntos) { cli.puntos = (cli.puntos || 0) + puntos; ctx.put('clientes', cli); }
  ctx.put('ventas', { id, fecha: hoy(), hora: ahoraISO(), turno_id: t.id, cliente_id: cli ? cli.id : null, items, desc_general: Number(d.desc_general || 0), total, pagos, vuelto, factura_id: factura && factura.id, estado: 'completada', canal: 'mostrador' });
  if (cli && d.enviar_por === 'whatsapp') ctx.mensaje(cli.telefono, `Gracias por tu compra. Comprobante ${factura ? factura.tipo + ' ' + factura.numero : id} por ${fmt(total)}.`, 'comprobante');
  return { ok: true, venta_id: id, total, vuelto, factura, puntos, mensaje: `Venta ${id} por ${fmt(total)}${vuelto ? ` · vuelto ${fmt(vuelto)}` : ''}.` };
};
A.turno_retiro = (ctx, d) => {
  const t = ctx.req2('turnos', d.turno_id, 'el turno');
  const cfg = ctx.config(); const monto = r2(d.monto);
  if (monto > (cfg.tope_retiro || Infinity) && !ROLES_APRUEBAN.includes(ctx.rol)) {
    const apr = ctx.aprobacion('retiro_caja', { coleccion: 'turnos', id: t.id }, `Retiro de ${fmt(monto)}: ${d.motivo}`, { monto, motivo: d.motivo });
    return { ok: true, pendiente: apr, mensaje: `El retiro supera el tope (${fmt(cfg.tope_retiro)}). Quedó pendiente de aprobación ${apr}.` };
  }
  t.retiros.push({ fecha: ahoraISO(), monto, motivo: d.motivo, usuario: ctx.usuario });
  ctx.put('turnos', t);
  return { ok: true, mensaje: `Retiro de ${fmt(monto)} registrado.` };
};
function esperadoTurno(t) { return r2(t.fondo_inicial + t.efectivo_ventas - t.retiros.reduce((a, r) => a + r.monto, 0)); }
A.turno_cerrar = (ctx, d) => {
  const t = ctx.req2('turnos', d.turno_id, 'el turno');
  if (t.estado !== 'abierto') fallar('El turno ya está cerrado.');
  const den = d.billetes || {};
  const contado = d.contado != null ? r2(d.contado) : r2(Object.entries(den).reduce((a, [v, c]) => a + Number(v) * Number(c), 0));
  const esperado = esperadoTurno(t);
  const fondoSig = r2(d.fondo_siguiente || 0);
  const aCajaFuerte = r2(contado - fondoSig);
  t.estado = 'cerrado';
  t.cierre = { fecha: ahoraISO(), esperado, contado, diferencia: r2(contado - esperado), billetes: den, fondo_siguiente: fondoSig, a_caja_fuerte: aCajaFuerte };
  ctx.put('turnos', t);
  if (aCajaFuerte > 0) movTesoreria(ctx, 'caja_fuerte', aCajaFuerte, `Cierre de turno ${t.id}`, t.id);
  for (const [medio, monto] of Object.entries(t.otros_medios || {})) if (monto > 0) movTesoreria(ctx, 'banco', monto, `Cobros ${medio} turno ${t.id}`, t.id);
  return { ok: true, cierre: t.cierre, mensaje: `Turno cerrado. Esperado ${fmt(esperado)}, contado ${fmt(contado)}, diferencia ${fmt(contado - esperado)}.` };
};
A.pos_devolver = (ctx, d) => {
  const v = ctx.req2('ventas', d.venta_id, 'la venta');
  if (v.estado !== 'completada') fallar('La venta ya fue devuelta o anulada.');
  const alm = ctx.config().almacen_defecto || 'central';
  for (const i of v.items) if (i.producto_id) moverStock(ctx, i.producto_id, alm, i.cant, 'devolucion', v.id);
  let nc = null;
  if (v.factura_id) {
    const f = ctx.get('facturas', v.factura_id);
    nc = emitirFactura(ctx, { cliente_id: v.cliente_id, items: v.items, desc_general: v.desc_general, origen: { tipo: 'devolucion', id: v.id }, tipo: 'NC' + f.tipo, asociada: f.id });
  }
  v.estado = v.factura_id ? 'devuelta' : 'anulada';
  ctx.put('ventas', v);
  return { ok: true, nota_credito: nc, mensaje: `Venta ${v.id} ${v.estado}. Stock repuesto${nc ? `, nota de crédito ${nc.numero}` : ''}.` };
};

// ===== 2. Pedido mayorista =====
A.presupuesto_crear = (ctx, d) => {
  const cli = ctx.req2('clientes', d.cliente_id, 'el cliente');
  const items = armarItems(ctx, d.items, cli);
  const id = ctx.nuevoId('PRE');
  const doc = { id, numero: id, fecha: hoy(), cliente_id: cli.id, items, desc_general: Number(d.desc_general || 0), total: totalItems(items, d.desc_general), validez_dias: Number(d.validez_dias || 7), condicion: d.condicion || 'cc', vendedor_id: d.vendedor_id || null, estado: d.enviar ? 'enviado' : 'borrador', etapa_crm: 'propuesta' };
  ctx.put('presupuestos', doc);
  if (d.enviar) ctx.mensaje(cli.telefono, `Hola ${cli.nombre}, te enviamos el presupuesto ${id} por ${fmt(doc.total)}, válido ${doc.validez_dias} días.`, 'presupuesto');
  return { ok: true, presupuesto: doc, mensaje: `Presupuesto ${id} por ${fmt(doc.total)}.` };
};
A.presupuesto_estado = (ctx, d) => {
  const p = ctx.req2('presupuestos', d.presupuesto_id, 'el presupuesto');
  if (!['enviado', 'aceptado', 'rechazado'].includes(d.estado)) fallar('Estado inválido.');
  p.estado = d.estado; ctx.put('presupuestos', p);
  return { ok: true, mensaje: `Presupuesto ${p.id} ${d.estado}.` };
};
A.presupuesto_convertir = (ctx, d) => {
  const p = ctx.req2('presupuestos', d.presupuesto_id, 'el presupuesto');
  if (p.estado === 'convertido') fallar('Ya se convirtió en pedido.');
  if (difDias(hoy(), p.fecha) > p.validez_dias) { p.estado = 'vencido'; ctx.put('presupuestos', p); fallar('El presupuesto está vencido.'); }
  const r = A.pedido_crear(ctx, { cliente_id: p.cliente_id, items: p.items.map(i => ({ ...i })), desc_general: p.desc_general, condicion: p.condicion, vendedor_id: p.vendedor_id, origen: 'presupuesto ' + p.id, entrega: d.entrega || 'envio' });
  p.estado = 'convertido'; p.pedido_id = r.pedido.id; ctx.put('presupuestos', p);
  return r;
};
A.pedido_crear = (ctx, d) => {
  const cli = ctx.req2('clientes', d.cliente_id, 'el cliente');
  const items = armarItems(ctx, d.items, cli);
  const id = ctx.nuevoId('PED');
  const ped = {
    id, numero: id, fecha: hoy(), cliente_id: cli.id, cliente_nombre: cli.nombre, items, desc_general: Number(d.desc_general || 0),
    total: totalItems(items, d.desc_general), entrega: d.entrega || 'envio', direccion: d.direccion || cli.direccion || '', condicion: d.condicion || (cli.cc_habilitada ? 'cc' : 'contado'),
    vendedor_id: d.vendedor_id || cli.vendedor_id || null, origen: d.origen || 'oficina', almacen: d.almacen || ctx.config().almacen_defecto || 'central',
    estado: 'pendiente', retenido: false, motivos_retencion: [], historial: [{ fecha: ahoraISO(), estado: 'pendiente', usuario: ctx.usuario }],
  };
  const mot = motivosRetencion(ctx, ped);
  if (mot.length) {
    ped.retenido = true; ped.motivos_retencion = mot;
    ped.aprobacion_id = ctx.aprobacion('pedido_retenido', { coleccion: 'pedidos', id }, mot.join(' · '));
    ctx.put('pedidos', ped);
  } else cambiarEstadoPedido(ctx, ped, 'confirmado', 'Confirmado automáticamente');
  return { ok: true, pedido: ped, mensaje: ped.retenido ? `Pedido ${id} retenido: ${mot.join(', ')}.` : `Pedido ${id} confirmado por ${fmt(ped.total)}.` };
};
A.pedido_liberar = (ctx, d) => {
  ctx.exigirSupervisor();
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (!ped.retenido) fallar('El pedido no está retenido.');
  ped.retenido = false; ped.liberado_por = ctx.usuario;
  if (ped.aprobacion_id) { const a = ctx.get('aprobaciones', ped.aprobacion_id); if (a) { a.estado = 'aprobada'; a.resolvio = ctx.usuario; ctx.put('aprobaciones', a); } }
  cambiarEstadoPedido(ctx, ped, 'confirmado', 'Liberado por ' + ctx.usuario);
  return { ok: true, mensaje: `Pedido ${ped.id} liberado y confirmado.` };
};
A.pedido_rechazar = (ctx, d) => {
  ctx.exigirSupervisor();
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  ped.retenido = false;
  if (ped.aprobacion_id) { const a = ctx.get('aprobaciones', ped.aprobacion_id); if (a) { a.estado = 'rechazada'; a.resolvio = ctx.usuario; ctx.put('aprobaciones', a); } }
  cambiarEstadoPedido(ctx, ped, 'cancelado', 'Rechazado: ' + (d.motivo || 'sin motivo'));
  return { ok: true, mensaje: `Pedido ${ped.id} rechazado.` };
};
A.pedido_preparar = (ctx, d) => {
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (ped.retenido) fallar('El pedido está retenido: primero liberalo.');
  if (ped.estado !== 'confirmado') fallar('Solo se preparan pedidos confirmados.');
  ped.picking = { responsable: d.responsable || ctx.usuario, prioridad: d.prioridad || 'normal', items: ped.items.map(i => ({ producto_id: i.producto_id, nombre: i.nombre, cant: i.cant, escaneado: 0 })) };
  cambiarEstadoPedido(ctx, ped, 'en_preparacion');
  return { ok: true, mensaje: `Pedido ${ped.id} en preparación (picking para ${ped.picking.responsable}).` };
};
A.picking_escanear = (ctx, d) => {
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (!ped.picking) fallar('El pedido no tiene picking.');
  const q = norm(d.codigo);
  const p = lista(ctx.db, 'productos').find(x => norm(x.sku) === q || (x.codigos || []).map(norm).includes(q));
  if (!p) fallar('Código no reconocido.');
  const li = ped.picking.items.find(i => i.producto_id === p.id);
  if (!li) fallar(`${p.nombre} no está en este pedido.`);
  if (li.escaneado >= li.cant) fallar(`${p.nombre} ya está completo.`);
  li.escaneado += Number(d.cant || 1); ctx.put('pedidos', ped);
  const completo = ped.picking.items.every(i => i.escaneado >= i.cant);
  return { ok: true, completo, mensaje: `${p.nombre}: ${li.escaneado}/${li.cant}${completo ? ' · picking completo' : ''}.` };
};
function descontarStockPedido(ctx, ped) {
  if (ped.stock_descontado) return;
  for (const i of ped.items) if (i.producto_id) moverStock(ctx, i.producto_id, ped.almacen, -i.cant, 'pedido', ped.id);
  ped.stock_descontado = true;
}
A.pedido_facturar = (ctx, d) => {
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (ped.factura_id) fallar('El pedido ya está facturado.');
  if (ped.retenido || ped.estado === 'cancelado' || ped.estado === 'pendiente') fallar('El pedido no está en condiciones de facturarse.');
  const f = emitirFactura(ctx, { cliente_id: ped.cliente_id, items: ped.items, desc_general: ped.desc_general, origen: { tipo: 'pedido', id: ped.id }, tipo: d.tipo });
  ped.factura_id = f.id; ctx.put('pedidos', ped);
  const cli = ctx.get('clientes', ped.cliente_id);
  if (ped.condicion === 'cc') movCC(ctx, 'cliente', ped.cliente_id, `Factura ${f.tipo} ${f.numero}`, f.total, 0, sumarDias(hoy(), cli.dias_plazo || 30), f.id);
  return { ok: true, factura: f, mensaje: `Factura ${f.tipo} ${f.numero} por ${fmt(f.total)} · CAE ${f.cae} (simulado).` };
};
A.pedidos_facturar_lote = (ctx, d) => {
  const ids = d.pedido_ids && d.pedido_ids.length ? d.pedido_ids : lista(ctx.db, 'pedidos').filter(p => !p.factura_id && ['en_camino', 'entregado'].includes(p.estado)).map(p => p.id);
  const hechas = [];
  for (const id of ids) { try { hechas.push(A.pedido_facturar(ctx, { pedido_id: id }).factura.numero); } catch (e) { if (!(e instanceof ErrorNegocio)) throw e; } }
  return { ok: true, facturas: hechas, mensaje: `${hechas.length} pedidos facturados por lote.` };
};
A.pedido_despachar = (ctx, d) => {
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (!['confirmado', 'en_preparacion'].includes(ped.estado) || ped.retenido) fallar('Solo se despachan pedidos confirmados o en preparación.');
  descontarStockPedido(ctx, ped);
  if (d.facturar && !ped.factura_id) A.pedido_facturar(ctx, { pedido_id: ped.id });
  if (ped.entrega === 'retiro') { cambiarEstadoPedido(ctx, ped, 'entregado', 'Retiró en el local'); return { ok: true, mensaje: `Pedido ${ped.id} entregado (retiro en local).` }; }
  const rep = ctx.req2('repartidores', d.repartidor_id, 'el repartidor');
  const eid = ctx.nuevoId('ENT');
  ctx.put('entregas', { id: eid, pedido_id: ped.id, repartidor_id: rep.id, cliente_id: ped.cliente_id, destinatario: ped.cliente_nombre, direccion: ped.direccion, franja: d.franja || '', bultos: ped.items.reduce((a, i) => a + i.cant, 0), a_cobrar: ped.condicion === 'contado' ? ped.total : 0, estado: 'pendiente', fecha: hoy() });
  ped.entrega_id = eid;
  cambiarEstadoPedido(ctx, ped, 'en_camino', 'Asignado a ' + rep.nombre);
  return { ok: true, entrega_id: eid, mensaje: `Pedido ${ped.id} despachado con ${rep.nombre} (entrega ${eid}).` };
};
A.pedido_cancelar = (ctx, d) => {
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  if (ped.estado === 'entregado') fallar('Un pedido entregado no se cancela: anulá la entrega.');
  if (ped.stock_descontado) { for (const i of ped.items) if (i.producto_id) moverStock(ctx, i.producto_id, ped.almacen, i.cant, 'cancelacion', ped.id); ped.stock_descontado = false; }
  cambiarEstadoPedido(ctx, ped, 'cancelado', d.motivo);
  return { ok: true, mensaje: `Pedido ${ped.id} cancelado.` };
};
A.pedido_mover = (ctx, d) => { // tablero kanban
  const ped = ctx.req2('pedidos', d.pedido_id, 'el pedido');
  const destino = d.estado;
  if (destino === 'en_preparacion') return A.pedido_preparar(ctx, d);
  if (destino === 'en_camino') return A.pedido_despachar(ctx, { ...d, repartidor_id: d.repartidor_id || Object.keys(ctx.db.repartidores || {})[0] });
  if (destino === 'cancelado') return A.pedido_cancelar(ctx, d);
  if (destino === 'confirmado' && ped.retenido) return A.pedido_liberar(ctx, d);
  if (destino === 'entregado' && ped.entrega_id) return A.entrega_marcar(ctx, { entrega_id: ped.entrega_id, estado: 'entregada', foto: 'kanban', firma: ctx.usuario });
  fallar('Ese movimiento no está permitido.');
};

// ===== 3. Facturación =====
A.factura_emitir = (ctx, d) => {
  const cli = d.cliente_id ? ctx.req2('clientes', d.cliente_id, 'el cliente') : null;
  const items = armarItems(ctx, d.items, cli);
  const f = emitirFactura(ctx, { cliente_id: cli && cli.id, items, desc_general: d.desc_general, origen: { tipo: 'manual' }, tipo: d.tipo });
  if (d.descontar_stock) for (const i of items) if (i.producto_id) moverStock(ctx, i.producto_id, ctx.config().almacen_defecto || 'central', -i.cant, 'venta_directa', f.id);
  if (cli && d.cuenta_corriente) movCC(ctx, 'cliente', cli.id, `Factura ${f.tipo} ${f.numero}`, f.total, 0, sumarDias(hoy(), cli.dias_plazo || 30), f.id);
  return { ok: true, factura: f, mensaje: `Factura ${f.tipo} ${f.numero} por ${fmt(f.total)}.` };
};
A.nota_credito = (ctx, d) => {
  const f = ctx.req2('facturas', d.factura_id, 'la factura');
  if (f.tipo.startsWith('NC')) fallar('No se hace nota de crédito sobre otra nota de crédito.');
  const idx = d.items_idx && d.items_idx.length ? d.items_idx : f.items.map((_, i) => i);
  const items = idx.map(i => f.items[i]).filter(Boolean);
  const nc = emitirFactura(ctx, { cliente_id: f.cliente_id, items, origen: { tipo: 'nota_credito', id: f.id }, tipo: 'NC' + f.tipo, asociada: f.id });
  if (f.cliente_id && lista(ctx.db, 'cc_movs').some(m => m.comprobante === f.id)) movCC(ctx, 'cliente', f.cliente_id, `NC ${nc.numero}`, 0, nc.total, null, nc.id);
  if (d.reponer_stock) for (const i of items) if (i.producto_id) moverStock(ctx, i.producto_id, ctx.config().almacen_defecto || 'central', i.cant, 'nota_credito', nc.id);
  return { ok: true, factura: nc, mensaje: `Nota de crédito ${nc.numero} por ${fmt(nc.total)}.` };
};
A.factura_anular = (ctx, d) => {
  ctx.exigirSupervisor();
  const f = ctx.req2('facturas', d.factura_id, 'la factura');
  if (f.modo !== 'prueba') fallar('Una factura autorizada se anula con nota de crédito.');
  f.estado = 'anulada'; ctx.put('facturas', f);
  return { ok: true, mensaje: 'Factura anulada.' };
};

// ===== 4. Compras =====
A.oc_crear = (ctx, d) => {
  const prov = ctx.req2('proveedores', d.proveedor_id, 'el proveedor');
  if (!d.items || !d.items.length) fallar('La orden necesita ítems.');
  const items = d.items.map(i => { const p = ctx.req2('productos', i.producto_id, 'el producto'); return { producto_id: p.id, nombre: p.nombre, cant: Number(i.cant), costo: r2(i.costo ?? p.costo), presentacion: i.presentacion || 'unidad' }; });
  const total = r2(items.reduce((a, i) => a + i.cant * i.costo, 0));
  const id = ctx.nuevoId('OC');
  const cfg = ctx.config();
  const necesita = total > (cfg.tope_oc_sin_aprobacion || Infinity) && !ROLES_APRUEBAN.includes(ctx.rol);
  const oc = { id, numero: id, fecha: hoy(), proveedor_id: prov.id, proveedor_nombre: prov.nombre, fecha_estimada: d.fecha_estimada || sumarDias(hoy(), prov.dias_entrega || 3), condicion: d.condicion || prov.condicion || 'cc 30', items, total, estado: necesita ? 'pendiente_aprobacion' : 'aprobada', origen: d.origen || 'manual' };
  if (necesita) oc.aprobacion_id = ctx.aprobacion('orden_compra', { coleccion: 'ordenes_compra', id }, `OC por ${fmt(total)} a ${prov.nombre}`);
  ctx.put('ordenes_compra', oc);
  return { ok: true, orden: oc, mensaje: `Orden de compra ${id} a ${prov.nombre} por ${fmt(total)}${necesita ? ' (pendiente de aprobación)' : ''}.` };
};
A.oc_aprobar = (ctx, d) => {
  ctx.exigirSupervisor();
  const oc = ctx.req2('ordenes_compra', d.oc_id, 'la orden');
  oc.estado = 'aprobada'; ctx.put('ordenes_compra', oc);
  if (oc.aprobacion_id) { const a = ctx.get('aprobaciones', oc.aprobacion_id); a.estado = 'aprobada'; a.resolvio = ctx.usuario; ctx.put('aprobaciones', a); }
  return { ok: true, mensaje: `OC ${oc.id} aprobada.` };
};
A.remito_recibir = (ctx, d) => {
  const oc = d.oc_id ? ctx.req2('ordenes_compra', d.oc_id, 'la orden') : null;
  if (oc && oc.estado === 'pendiente_aprobacion') fallar('La OC todavía no está aprobada.');
  const provId = oc ? oc.proveedor_id : d.proveedor_id;
  ctx.req2('proveedores', provId, 'el proveedor');
  const alm = d.almacen || ctx.config().almacen_defecto || 'central';
  const base = d.items && d.items.length ? d.items : oc.items.map(i => ({ producto_id: i.producto_id, cant: i.cant - (i.recibido || 0) }));
  const id = ctx.nuevoId('REM');
  const items = [];
  for (const i of base) {
    const p = ctx.req2('productos', i.producto_id, 'el producto');
    const factor = i.unidad === 'bulto' ? (p.unid_bulto || 1) : i.unidad === 'pallet' ? (p.unid_pallet || 1) : 1;
    const unidades = Number(i.cant) * factor;
    if (unidades <= 0) continue;
    moverStock(ctx, p.id, alm, unidades, 'compra', id);
    if (i.lote) { p.lotes = p.lotes || []; p.lotes.push({ lote: i.lote, vence: i.vence || null, cant: unidades, almacen: alm }); ctx.put('productos', p); }
    items.push({ producto_id: p.id, nombre: p.nombre, unidades, lote: i.lote || null, vence: i.vence || null });
    if (oc) { const li = oc.items.find(x => x.producto_id === p.id); if (li) li.recibido = (li.recibido || 0) + unidades; }
  }
  if (oc) { oc.estado = oc.items.every(i => (i.recibido || 0) >= i.cant) ? 'recibida' : 'recibida_parcial'; ctx.put('ordenes_compra', oc); }
  ctx.put('remitos', { id, fecha: hoy(), oc_id: oc ? oc.id : null, proveedor_id: provId, almacen: alm, items });
  return { ok: true, remito_id: id, mensaje: `Remito ${id}: ${items.length} productos ingresados al stock.` };
};
function diferenciasComprobante(ctx, comp) {
  const dif = [];
  const rem = comp.remito_id ? ctx.get('remitos', comp.remito_id) : null;
  const oc = rem && rem.oc_id ? ctx.get('ordenes_compra', rem.oc_id) : null;
  for (const i of comp.items) {
    if (rem) { const r = rem.items.find(x => x.producto_id === i.producto_id); if (!r) dif.push(`${i.nombre}: facturado y no recibido`); else if (r.unidades !== i.cant) dif.push(`${i.nombre}: facturó ${i.cant}, llegaron ${r.unidades}`); }
    if (oc) { const o = oc.items.find(x => x.producto_id === i.producto_id); if (o && Math.abs(o.costo - i.costo) > 0.01) dif.push(`${i.nombre}: precio ${fmt(i.costo)} vs OC ${fmt(o.costo)}`); }
  }
  return dif;
}
A.comprobante_prov_cargar = (ctx, d, llm) => {
  let datos = d;
  if (llm) datos = { ...d, ...interpretarComprobante(ctx, llm) };
  const prov = datos.proveedor_id ? ctx.req2('proveedores', datos.proveedor_id, 'el proveedor') : fallar('No pudimos identificar el proveedor del comprobante.');
  const items = (datos.items || []).map(i => { const p = i.producto_id ? ctx.get('productos', i.producto_id) : null; return { producto_id: p ? p.id : null, nombre: p ? p.nombre : i.nombre, cant: Number(i.cant), costo: r2(i.costo) }; });
  const total = r2(datos.total || items.reduce((a, i) => a + i.cant * i.costo, 0) * 1.21);
  const remito = datos.remito_id || (lista(ctx.db, 'remitos').filter(r => r.proveedor_id === prov.id && !lista(ctx.db, 'comprobantes_prov').some(c => c.remito_id === r.id)).sort((a, b) => (a.fecha < b.fecha ? 1 : -1))[0] || {}).id || null;
  const id = ctx.nuevoId('CP');
  const comp = { id, proveedor_id: prov.id, proveedor_nombre: prov.nombre, tipo: datos.tipo || 'A', numero: datos.numero || '', fecha: datos.fecha || hoy(), vence: sumarDias(datos.fecha || hoy(), prov.dias_pago || 30), items, total, remito_id: remito, pagado: 0, origen: llm ? 'escaneo IA' : 'manual' };
  comp.diferencias = diferenciasComprobante(ctx, comp);
  comp.estado = comp.diferencias.length ? 'con_diferencias' : remito ? 'confirmado' : 'sin_remito';
  ctx.put('comprobantes_prov', comp);
  movCC(ctx, 'proveedor', prov.id, `Comprobante ${comp.tipo} ${comp.numero}`, 0, total, comp.vence, id); // deuda nuestra = haber
  for (const i of items) if (i.producto_id) { const p = ctx.get('productos', i.producto_id); if (p && i.costo && Math.abs(p.costo - i.costo) > 0.01) { p.costo_anterior = p.costo; p.costo = i.costo; ctx.put('productos', p); } }
  return { ok: true, comprobante: comp, mensaje: `Comprobante ${comp.numero || id} de ${prov.nombre} por ${fmt(total)} · ${comp.estado === 'confirmado' ? 'coincide con el remito' : comp.estado === 'sin_remito' ? 'sin remito para cruzar (queda a controlar)' : comp.diferencias.length + ' diferencias con remito/OC'}.` };
};
A.lista_precios_procesar = (ctx, d, llm) => {
  const prov = ctx.req2('proveedores', d.proveedor_id, 'el proveedor');
  const filas = llm ? (parseJSON(llm).productos || []) : parsearListaTexto(d.texto || '');
  const margen = Number(d.margen ?? ctx.config().margen_objetivo ?? 35);
  const res = filas.map(f => {
    const p = emparejarProducto(ctx, f.codigo || f.sku || '', f.descripcion || f.nombre || '');
    const costo = r2(f.costo || f.precio);
    if (!p) return { descripcion: f.descripcion || f.nombre, costo, producto_id: null, estado: 'nuevo' };
    const varPct = p.costo ? r2((costo - p.costo) / p.costo * 100) : null;
    const sugerido = r2(costo * (1 + margen / 100) * (1 + (p.iva ?? 21) / 100));
    return { descripcion: f.descripcion || f.nombre, costo, producto_id: p.id, nombre: p.nombre, costo_actual: p.costo, variacion_pct: varPct, precio_actual: p.precio, precio_sugerido: sugerido, alerta: Math.abs(varPct || 0) > 15 ? 'variación fuera de rango' : null };
  });
  const id = ctx.nuevoId('LPP');
  ctx.put('listas_precios_prov', { id, fecha: hoy(), proveedor_id: prov.id, margen, filas: res, estado: 'para_revisar' });
  return { ok: true, lista_id: id, filas: res, mensaje: `Lista de ${prov.nombre}: ${res.filter(r => r.producto_id).length} productos reconocidos, ${res.filter(r => !r.producto_id).length} nuevos.` };
};
A.lista_precios_aplicar = (ctx, d) => {
  const l = ctx.req2('listas_precios_prov', d.lista_id, 'la lista');
  let n = 0;
  for (const f of l.filas) if (f.producto_id && (!d.solo || d.solo.includes(f.producto_id))) {
    const p = ctx.get('productos', f.producto_id); p.costo_anterior = p.costo; p.costo = f.costo; if (d.actualizar_venta !== false) p.precio = f.precio_sugerido; ctx.put('productos', p); n++;
  }
  l.estado = 'aplicada'; ctx.put('listas_precios_prov', l);
  return { ok: true, mensaje: `${n} productos actualizados con la lista.` };
};
A.orden_pago = (ctx, d) => {
  const prov = ctx.req2('proveedores', d.proveedor_id, 'el proveedor');
  const cuenta = d.cuenta_id || 'banco';
  let total = 0; const aplic = [];
  for (const c of d.comprobantes || []) {
    const comp = ctx.req2('comprobantes_prov', c.id, 'el comprobante');
    const monto = r2(c.monto ?? (comp.total - comp.pagado));
    comp.pagado = r2(comp.pagado + monto); ctx.put('comprobantes_prov', comp);
    aplic.push({ id: comp.id, numero: comp.numero, monto }); total += monto;
  }
  if (d.adelanto) { total += r2(d.adelanto); aplic.push({ id: null, numero: 'Pago a cuenta', monto: r2(d.adelanto) }); }
  if (!total) fallar('Elegí comprobantes o un monto a cuenta.');
  const cta = ctx.req2('cuentas', cuenta, 'la cuenta');
  if (cta.saldo < total) fallar(`Saldo insuficiente en ${cta.nombre} (${fmt(cta.saldo)}).`);
  const id = ctx.nuevoId('OP');
  movTesoreria(ctx, cuenta, -total, `Orden de pago ${id} a ${prov.nombre}`, id);
  movCC(ctx, 'proveedor', prov.id, `Orden de pago ${id}`, total, 0, null, id);
  ctx.put('ordenes_pago', { id, fecha: hoy(), proveedor_id: prov.id, proveedor_nombre: prov.nombre, cuenta_id: cuenta, aplicaciones: aplic, total: r2(total) });
  return { ok: true, mensaje: `Orden de pago ${id} a ${prov.nombre} por ${fmt(total)}.` };
};
A.compras_generar_sugeridas = (ctx) => {
  const sug = sugerenciasCompra(ctx.db);
  const hechas = [];
  for (const s of sug) hechas.push(A.oc_crear(ctx, { proveedor_id: s.proveedor_id, items: s.items.map(i => ({ producto_id: i.producto_id, cant: i.sugerido })), origen: 'sugerencia' }).orden.id);
  return { ok: true, ordenes: hechas, mensaje: hechas.length ? `Se generaron ${hechas.length} órdenes de compra: ${hechas.join(', ')}.` : 'No hay faltantes para pedir.' };
};

// ===== 5. Inventario =====
A.producto_guardar = (ctx, d) => {
  if (!d.nombre || !d.sku) fallar('Nombre y SKU son obligatorios.');
  const dup = lista(ctx.db, 'productos').find(p => p.sku === d.sku && p.id !== d.id);
  if (dup) fallar(`El SKU ${d.sku} ya lo usa ${dup.nombre}.`);
  const prev = d.id ? ctx.get('productos', d.id) : null;
  const id = prev ? prev.id : ctx.nuevoId('PRD');
  const p = { ...(prev || { stock: {}, lotes: [] }), ...d, id, costo: r2(d.costo ?? (prev && prev.costo)), precio: r2(d.precio ?? (prev && prev.precio)), iva: Number(d.iva ?? (prev ? prev.iva : 21)), minimo: Number(d.minimo ?? (prev ? prev.minimo : 0)), activo: d.activo !== false };
  if (!prev && d.stock_inicial) p.stock = { [ctx.config().almacen_defecto || 'central']: Number(d.stock_inicial) };
  delete p.stock_inicial;
  ctx.put('productos', p);
  return { ok: true, producto: p, mensaje: `Producto ${p.nombre} guardado.` };
};
A.precios_masivo = (ctx, d) => {
  const prods = lista(ctx.db, 'productos').filter(p => (!d.categoria || p.categoria === d.categoria) && (!d.marca || p.marca === d.marca) && (!d.proveedor_id || p.proveedor_id === d.proveedor_id));
  const ap = (v) => d.tipo === 'monto' ? r2(v + Number(d.valor)) : r2(v * (1 + Number(d.valor) / 100));
  const vista = prods.map(p => ({ id: p.id, nombre: p.nombre, costo: p.costo, nuevo_costo: ['costo', 'ambos'].includes(d.aplica) ? ap(p.costo) : p.costo, precio: p.precio, nuevo_precio: ['venta', 'ambos'].includes(d.aplica || 'venta') ? ap(p.precio) : p.precio }));
  if (d.vista_previa) return { ok: true, vista, mensaje: `${vista.length} productos afectados (vista previa).` };
  for (const v of vista) { const p = ctx.get('productos', v.id); p.costo = v.nuevo_costo; p.precio = v.nuevo_precio; ctx.put('productos', p); }
  return { ok: true, vista, mensaje: `Precios actualizados en ${vista.length} productos.` };
};
A.ajuste_stock = (ctx, d) => {
  const p = ctx.req2('productos', d.producto_id, 'el producto');
  const cant = Number(d.cant); if (!cant) fallar('Indicá la cantidad (negativa para faltante).');
  const alm = d.almacen || 'central';
  const valor = Math.abs(cant * p.costo);
  if (valor > (ctx.config().umbral_ajuste || Infinity) && !ROLES_APRUEBAN.includes(ctx.rol)) {
    const apr = ctx.aprobacion('ajuste_stock', { coleccion: 'productos', id: p.id }, `${cant > 0 ? 'Sobrante' : 'Faltante'} de ${Math.abs(cant)} ${p.nombre} (${d.motivo}) · ${fmt(valor)}`, { producto_id: p.id, cant, almacen: alm, motivo: d.motivo });
    return { ok: true, pendiente: apr, mensaje: `Ajuste grande: quedó pendiente de aprobación ${apr}.` };
  }
  moverStock(ctx, p.id, alm, cant, 'ajuste:' + (d.motivo || 'sin motivo'), null);
  return { ok: true, mensaje: `Ajuste aplicado: ${p.nombre} ${cant > 0 ? '+' : ''}${cant} (${d.motivo}).` };
};
A.conteo_crear = (ctx, d) => {
  const alm = d.almacen || 'central';
  const id = ctx.nuevoId('CNT');
  const items = (d.items || []).map(i => { const p = ctx.req2('productos', i.producto_id, 'el producto'); return { producto_id: p.id, nombre: p.nombre, contado: Number(i.contado), sistema: stockDe(p, alm) }; });
  ctx.put('conteos', { id, fecha: hoy(), almacen: alm, ciego: d.ciego !== false, items, estado: 'pendiente_aprobacion', usuario: ctx.usuario });
  return { ok: true, conteo_id: id, diferencias: items.filter(i => i.contado !== i.sistema).length, mensaje: `Conteo ${id} cargado: ${items.filter(i => i.contado !== i.sistema).length} diferencias, espera aprobación.` };
};
A.conteo_aprobar = (ctx, d) => {
  ctx.exigirSupervisor();
  const c = ctx.req2('conteos', d.conteo_id, 'el conteo');
  if (c.estado !== 'pendiente_aprobacion') fallar('El conteo ya fue resuelto.');
  if (d.rechazar) { c.estado = 'rechazado'; ctx.put('conteos', c); return { ok: true, mensaje: 'Conteo rechazado.' }; }
  for (const i of c.items) { const p = ctx.get('productos', i.producto_id); const dif = i.contado - stockDe(p, c.almacen); if (dif) moverStock(ctx, p.id, c.almacen, dif, 'conteo', c.id); }
  c.estado = 'aplicado'; c.aprobo = ctx.usuario; ctx.put('conteos', c);
  return { ok: true, mensaje: `Conteo ${c.id} aplicado al stock.` };
};
A.traspaso_crear = (ctx, d) => {
  if (d.origen === d.destino) fallar('Origen y destino deben ser distintos.');
  const id = ctx.nuevoId('TRS');
  const items = d.items.map(i => { const p = ctx.req2('productos', i.producto_id, 'el producto'); if (stockDe(p, d.origen) < i.cant) fallar(`No hay ${i.cant} de ${p.nombre} en ${d.origen}.`); return { producto_id: p.id, nombre: p.nombre, cant: Number(i.cant) }; });
  ctx.put('traspasos', { id, fecha: hoy(), origen: d.origen, destino: d.destino, items, estado: 'pendiente' });
  return { ok: true, mensaje: `Traspaso ${id} creado.` };
};
A.traspaso_estado = (ctx, d) => {
  const t = ctx.req2('traspasos', d.traspaso_id, 'el traspaso');
  if (d.estado === 'enviado' && t.estado === 'pendiente') for (const i of t.items) moverStock(ctx, i.producto_id, t.origen, -i.cant, 'traspaso_salida', t.id);
  else if (d.estado === 'recibido' && t.estado === 'enviado') for (const i of t.items) moverStock(ctx, i.producto_id, t.destino, i.cant, 'traspaso_entrada', t.id);
  else fallar('Transición inválida (pendiente → enviado → recibido).');
  t.estado = d.estado; ctx.put('traspasos', t);
  return { ok: true, mensaje: `Traspaso ${t.id} ${d.estado}.` };
};
A.lote_baja = (ctx, d) => {
  const p = ctx.req2('productos', d.producto_id, 'el producto');
  const l = (p.lotes || []).find(x => x.lote === d.lote); if (!l) fallar('Lote inexistente.');
  moverStock(ctx, p.id, l.almacen || 'central', -l.cant, 'baja_vencimiento', d.lote);
  const p2 = ctx.get('productos', p.id); p2.lotes = p2.lotes.filter(x => x.lote !== d.lote); ctx.put('productos', p2);
  return { ok: true, mensaje: `Lote ${d.lote} dado de baja (${l.cant} u.).` };
};

// ===== 6. Reparto =====
A.repartidor_guardar = (ctx, d) => {
  const id = d.id || ctx.nuevoId('REP');
  ctx.put('repartidores', { id, nombre: d.nombre, pin: String(d.pin || Math.floor(1000 + Math.random() * 9000)), telefono: d.telefono || '' });
  return { ok: true, mensaje: `Repartidor ${d.nombre} guardado.` };
};
A.hoja_crear = (ctx, d) => {
  const rep = ctx.req2('repartidores', d.repartidor_id, 'el repartidor');
  const ents = (d.entregas && d.entregas.length ? d.entregas : lista(ctx.db, 'entregas').filter(e => e.repartidor_id === rep.id && e.estado === 'pendiente' && !e.hoja_id).map(e => e.id));
  if (!ents.length) fallar('No hay entregas pendientes para ese repartidor.');
  // orden por cercanía simple: por zona/dirección alfabética (sin GPS en la maqueta)
  const orden = ents.map(id => ctx.req2('entregas', id, 'la entrega')).sort((a, b) => norm(a.direccion).localeCompare(norm(b.direccion))).map(e => e.id);
  const id = ctx.nuevoId('HR');
  for (const eid of orden) { const e = ctx.get('entregas', eid); e.hoja_id = id; ctx.put('entregas', e); }
  ctx.put('hojas_ruta', { id, fecha: d.fecha || hoy(), turno: d.turno || 'mañana', repartidor_id: rep.id, repartidor_nombre: rep.nombre, entregas: orden, estado: 'armada', gastos: [] });
  return { ok: true, hoja_id: id, mensaje: `Hoja de ruta ${id} con ${orden.length} entregas para ${rep.nombre}.` };
};
A.hoja_iniciar = (ctx, d) => {
  const h = ctx.req2('hojas_ruta', d.hoja_id, 'la hoja');
  h.estado = 'en_curso'; ctx.put('hojas_ruta', h);
  for (const eid of h.entregas) { const e = ctx.get('entregas', eid); if (e.estado === 'pendiente') { e.estado = 'en_camino'; ctx.put('entregas', e); const c = ctx.get('clientes', e.cliente_id); if (c) ctx.mensaje(c.telefono, `Tu pedido está en camino. Seguilo acá: https://seguimiento.demo/${e.id}`, 'seguimiento'); } }
  return { ok: true, mensaje: `Hoja ${h.id} en curso.` };
};
A.entrega_marcar = (ctx, d) => {
  const e = ctx.req2('entregas', d.entrega_id, 'la entrega');
  if (d.pin) { const rep = ctx.get('repartidores', e.repartidor_id); if (rep.pin !== String(d.pin)) fallar('PIN incorrecto.'); }
  const ped = ctx.get('pedidos', e.pedido_id);
  if (d.estado === 'entregada') {
    if (!d.foto || !d.firma) fallar('Para marcar entregado hacen falta foto y firma.');
    e.estado = 'entregada'; e.prueba = { foto: d.foto, firma: d.firma, fecha: ahoraISO() };
    if (d.cobro && Number(d.cobro.monto)) {
      e.cobro = { medio: d.cobro.medio || 'efectivo', monto: r2(d.cobro.monto) };
      if (e.cobro.medio === 'cuenta_corriente') { if (ped && !ped.factura_id) A.pedido_facturar(ctx, { pedido_id: ped.id }); }
      else if (ped) {
        if (ped.condicion === 'cc') movCC(ctx, 'cliente', ped.cliente_id, `Cobro en entrega ${e.id}`, 0, e.cobro.monto, null, e.id);
        if (e.cobro.medio !== 'efectivo') movTesoreria(ctx, 'banco', e.cobro.monto, `Cobro ${e.cobro.medio} entrega ${e.id}`, e.id);
      }
    }
    if (ped) cambiarEstadoPedido(ctx, ped, 'entregado');
  } else if (d.estado === 'con_problema') { e.estado = 'con_problema'; e.problema = d.motivo || 'Sin detalle'; }
  else if (d.estado === 'cancelada') {
    e.estado = 'cancelada';
    if (ped) { if (ped.stock_descontado) { for (const i of ped.items) if (i.producto_id) moverStock(ctx, i.producto_id, ped.almacen, i.cant, 'entrega_cancelada', e.id); ped.stock_descontado = false; } ped.entrega_id = null; cambiarEstadoPedido(ctx, ped, 'confirmado', 'Entrega cancelada'); }
  } else fallar('Estado de entrega inválido.');
  ctx.put('entregas', e);
  return { ok: true, mensaje: `Entrega ${e.id}: ${e.estado}.` };
};
A.hoja_gasto = (ctx, d) => {
  const h = ctx.req2('hojas_ruta', d.hoja_id, 'la hoja');
  h.gastos.push({ concepto: d.concepto || 'combustible', monto: r2(d.monto), aprobado: ROLES_APRUEBAN.includes(ctx.rol) });
  ctx.put('hojas_ruta', h);
  return { ok: true, mensaje: 'Gasto cargado en la hoja.' };
};
A.hoja_rendir = (ctx, d) => {
  const h = ctx.req2('hojas_ruta', d.hoja_id, 'la hoja');
  if (h.estado === 'completada') fallar('La hoja ya fue rendida.');
  const ents = h.entregas.map(id => ctx.get('entregas', id));
  const efectivoEsperado = r2(ents.filter(e => e.cobro && e.cobro.medio === 'efectivo').reduce((a, e) => a + e.cobro.monto, 0));
  const gastos = r2(h.gastos.reduce((a, g) => a + g.monto, 0));
  const esperado = r2(efectivoEsperado - gastos);
  const contado = r2(d.efectivo_contado ?? esperado);
  h.rendicion = { fecha: ahoraISO(), efectivo_cobrado: efectivoEsperado, gastos, esperado, contado, diferencia: r2(contado - esperado), ajustes: d.ajustes || [] };
  h.estado = 'completada'; ctx.put('hojas_ruta', h);
  if (contado > 0) movTesoreria(ctx, 'caja_fuerte', contado, `Rendición hoja ${h.id}`, h.id);
  return { ok: true, rendicion: h.rendicion, mensaje: `Hoja ${h.id} rendida: ${fmt(contado)} a caja fuerte (diferencia ${fmt(contado - esperado)}).` };
};

// ===== 7. Finanzas =====
A.gasto_cargar = (ctx, d) => {
  const id = ctx.nuevoId('GAS');
  const directo = d.aprobado_directo && ROLES_APRUEBAN.includes(ctx.rol);
  ctx.put('gastos', { id, fecha: d.fecha || hoy(), categoria: d.categoria || 'General', centro: d.centro || 'Administración', descripcion: d.descripcion || '', monto: r2(d.monto), cuenta_id: d.cuenta_id || 'caja_fuerte', estado: directo ? 'aprobado' : 'pendiente' });
  if (directo) movTesoreria(ctx, d.cuenta_id || 'caja_fuerte', -r2(d.monto), `Gasto ${id}: ${d.categoria}`, id);
  return { ok: true, mensaje: `Gasto ${id} ${directo ? 'registrado' : 'anotado, pendiente de aprobación'}.` };
};
A.gasto_aprobar = (ctx, d) => {
  ctx.exigirSupervisor();
  const g = ctx.req2('gastos', d.gasto_id, 'el gasto');
  if (g.estado !== 'pendiente') fallar('El gasto ya fue resuelto.');
  g.estado = d.rechazar ? 'rechazado' : 'aprobado'; ctx.put('gastos', g);
  if (!d.rechazar) movTesoreria(ctx, g.cuenta_id, -g.monto, `Gasto ${g.id}: ${g.categoria}`, g.id);
  return { ok: true, mensaje: `Gasto ${g.id} ${g.estado}.` };
};
A.transferencia_cuentas = (ctx, d) => {
  const o = ctx.req2('cuentas', d.origen, 'la cuenta origen'); ctx.req2('cuentas', d.destino, 'la cuenta destino');
  const m = r2(d.monto); if (o.saldo < m) fallar(`Saldo insuficiente en ${o.nombre}.`);
  movTesoreria(ctx, d.origen, -m, `Transferencia a ${d.destino}`, null);
  movTesoreria(ctx, d.destino, m, `Transferencia desde ${d.origen}`, null);
  return { ok: true, mensaje: `Transferidos ${fmt(m)}.` };
};
A.cheque_cargar = (ctx, d) => {
  const id = ctx.nuevoId('CHQ');
  ctx.put('cheques', { id, tipo: d.tipo || 'terceros', numero: d.numero, banco: d.banco, monto: r2(d.monto), vence: d.vence, librador: d.librador || '', cliente_id: d.cliente_id || null, estado: 'en_cartera', fecha: hoy() });
  if (d.cliente_id) movCC(ctx, 'cliente', d.cliente_id, `Cobro con cheque ${d.numero}`, 0, r2(d.monto), null, id);
  return { ok: true, mensaje: `Cheque ${d.numero} en cartera.` };
};
A.cheque_estado = (ctx, d) => {
  const c = ctx.req2('cheques', d.cheque_id, 'el cheque');
  const ok = { en_cartera: ['depositado', 'endosado', 'rechazado'], depositado: ['cobrado', 'rechazado'] }[c.estado] || [];
  if (!ok.includes(d.estado)) fallar(`No se puede pasar de ${c.estado} a ${d.estado}.`);
  c.estado = d.estado; if (d.endosado_a) c.endosado_a = d.endosado_a; ctx.put('cheques', c);
  if (d.estado === 'cobrado') movTesoreria(ctx, 'banco', c.monto, `Cheque ${c.numero} acreditado`, c.id);
  if (d.estado === 'rechazado' && c.cliente_id) movCC(ctx, 'cliente', c.cliente_id, `Cheque rechazado ${c.numero}`, c.monto, 0, hoy(), c.id);
  return { ok: true, mensaje: `Cheque ${c.numero}: ${d.estado}.` };
};
A.arqueo = (ctx, d) => {
  const c = ctx.req2('cuentas', d.cuenta_id || 'caja_fuerte', 'la cuenta');
  const dif = r2(Number(d.contado) - c.saldo);
  if (dif && d.ajustar) { ctx.exigirSupervisor(); movTesoreria(ctx, c.id, dif, `Ajuste por arqueo (${d.tipo || 'rutina'})`, null); }
  return { ok: true, diferencia: dif, mensaje: `Arqueo ${d.tipo || 'de rutina'} de ${c.nombre}: sistema ${fmt(c.saldo)}, contado ${fmt(d.contado)}, diferencia ${fmt(dif)}${dif && d.ajustar ? ' (ajustado)' : ''}.` };
};
A.conciliar = (ctx, d) => {
  // extracto: líneas "fecha;concepto;monto"
  const lineas = String(d.extracto || '').split(/\n/).map(l => l.split(/[;,\t]/)).filter(c => c.length >= 3 && !isNaN(parseFloat(c[c.length - 1])));
  const movs = lista(ctx.db, 'tes_movs').filter(m => m.cuenta_id === 'banco' && !m.conciliado);
  const res = [];
  for (const c of lineas) {
    const monto = r2(parseFloat(c[c.length - 1].replace(/\./g, '').replace(',', '.').trim()) || parseFloat(c[c.length - 1]));
    const m = movs.find(x => !x._usado && Math.abs(x.monto - monto) < 0.01);
    if (m) { m._usado = true; const mm = ctx.get('tes_movs', m.id); mm.conciliado = true; ctx.put('tes_movs', mm); res.push({ linea: c.join(' | '), match: m.id, estado: 'conciliado' }); }
    else if (/comisi|imp|sellad|mantenim/i.test(c[1] || '') && d.ajustar_comisiones) { movTesoreria(ctx, 'banco', monto, `Ajuste conciliación: ${c[1]}`, null); res.push({ linea: c.join(' | '), estado: 'ajuste por comisión' }); }
    else res.push({ linea: c.join(' | '), estado: 'sin match' });
  }
  return { ok: true, resultado: res, mensaje: `${res.filter(r => r.estado === 'conciliado').length} de ${res.length} líneas conciliadas.` };
};
A.compensar = (ctx, d) => {
  const cli = ctx.req2('clientes', d.cliente_id, 'el cliente'); const prov = ctx.req2('proveedores', d.proveedor_id, 'el proveedor');
  const nosDebe = saldoCC(ctx.db, 'cliente', cli.id); const leDebemos = -saldoCC(ctx.db, 'proveedor', prov.id);
  const m = r2(Math.min(nosDebe, leDebemos, d.monto || Infinity)); if (m <= 0) fallar('No hay saldos para compensar.');
  movCC(ctx, 'cliente', cli.id, 'Compensación con proveedor', 0, m, null, null);
  movCC(ctx, 'proveedor', prov.id, 'Compensación con cliente', m, 0, null, null);
  return { ok: true, mensaje: `Compensados ${fmt(m)} entre ${cli.nombre} y ${prov.nombre}.` };
};

// ===== 8. Vendedores =====
A.vendedor_guardar = (ctx, d) => {
  const id = d.id || ctx.nuevoId('VEN');
  ctx.put('vendedores', { id, nombre: d.nombre, usuario: d.usuario || '', zona: d.zona || '', tope_descuento: Number(d.tope_descuento || 5), comision_pct: Number(d.comision_pct || 3), listas: d.listas || ['general'], meta_mensual: Number(d.meta_mensual || 0) });
  return { ok: true, mensaje: `Vendedor ${d.nombre} guardado.` };
};

// ===== 9. Clientes, CRM y cobranza =====
A.cliente_guardar = (ctx, d) => {
  if (!d.nombre || !d.tipo || !d.cond_iva) fallar('Nombre, tipo y condición impositiva son obligatorios.');
  if (d.cond_iva === 'RI' && !d.cuit) fallar('Un responsable inscripto necesita CUIT.');
  const prev = d.id ? ctx.get('clientes', d.id) : null;
  const id = prev ? prev.id : ctx.nuevoId('CLI');
  const c = { ...(prev || { puntos: 0, temperatura: 'tibio' }), ...d, id, limite_credito: r2(d.limite_credito ?? (prev && prev.limite_credito)), cc_habilitada: !!(d.cc_habilitada ?? (prev && prev.cc_habilitada)), dias_plazo: Number(d.dias_plazo ?? (prev ? prev.dias_plazo : 30)) };
  ctx.put('clientes', c);
  return { ok: true, cliente: c, mensaje: `Cliente ${c.nombre} guardado.` };
};
A.cobro_registrar = (ctx, d) => {
  const cli = ctx.req2('clientes', d.cliente_id, 'el cliente');
  const m = r2(d.monto); if (m <= 0) fallar('Monto inválido.');
  if (d.medio === 'cheque') return A.cheque_cargar(ctx, { ...d.cheque, monto: m, cliente_id: cli.id });
  const id = ctx.nuevoId('REC');
  movCC(ctx, 'cliente', cli.id, `Recibo ${id} (${d.medio || 'efectivo'}${d.referencia ? ' ' + d.referencia : ''})`, 0, m, null, id);
  movTesoreria(ctx, cuentaPorMedio(d.medio), m, `Cobro ${id} ${cli.nombre}`, id);
  ctx.mensaje(cli.telefono, `Recibimos tu pago de ${fmt(m)}. Saldo actual ${fmt(saldoCC(ctx.db, 'cliente', cli.id))}. ¡Gracias!`, 'recibo');
  return { ok: true, recibo: id, mensaje: `Recibo ${id}: ${cli.nombre} pagó ${fmt(m)}.` };
};
A.minuta = (ctx, d) => {
  const cli = ctx.req2('clientes', d.cliente_id, 'el cliente');
  movCC(ctx, 'cliente', cli.id, `Minuta: ${d.concepto || 'gasto por cuenta del cliente'}`, r2(d.monto), 0, sumarDias(hoy(), cli.dias_plazo || 30), null);
  return { ok: true, mensaje: `Minuta de ${fmt(d.monto)} cargada a ${cli.nombre}.` };
};
A.actividad_crear = (ctx, d) => {
  ctx.req2('clientes', d.cliente_id, 'el cliente');
  const id = ctx.nuevoId('ACT');
  ctx.put('actividades', { id, cliente_id: d.cliente_id, tipo: d.tipo || 'llamada', nota: d.nota || '', fecha: d.fecha || hoy(), hecha: !!d.hecha, usuario: ctx.usuario });
  if (d.temperatura) { const c = ctx.get('clientes', d.cliente_id); c.temperatura = d.temperatura; ctx.put('clientes', c); }
  return { ok: true, mensaje: `Actividad ${d.tipo || 'llamada'} registrada.` };
};
A.cobranza_automatica = (ctx, d) => {
  const enviados = [];
  for (const c of lista(ctx.db, 'clientes')) {
    const dv = deudaVencida(ctx.db, 'cliente', c.id);
    if (dv.vencido > 0) {
      const tono = dv.diasMora > 30 ? 'firme' : 'amable';
      const txt = tono === 'firme'
        ? `${c.nombre}, tenés ${fmt(dv.vencido)} vencidos hace ${dv.diasMora} días. Para seguir despachando necesitamos regularizar esta semana. ¿Te paso el CBU?`
        : `Hola ${c.nombre}, te recordamos que hay ${fmt(dv.vencido)} vencidos. Si ya pagaste, ignorá este mensaje. ¡Gracias!`;
      ctx.mensaje(c.telefono, txt, 'cobranza_' + tono); enviados.push(c.nombre);
    } else if (dv.porVencer7 > 0 && d.incluir_por_vencer !== false) {
      ctx.mensaje(c.telefono, `Hola ${c.nombre}, te recordamos que en los próximos días vencen ${fmt(dv.porVencer7)}.`, 'recordatorio_vencimiento'); enviados.push(c.nombre);
    }
  }
  return { ok: true, enviados, mensaje: enviados.length ? `Cobranza automática: ${enviados.length} mensajes de WhatsApp (simulados) a ${enviados.join(', ')}.` : 'Nadie con deuda vencida ni por vencer.' };
};
A.mensaje_enviar = (ctx, d) => { ctx.mensaje(d.destino, d.texto, d.evento || 'difusion'); return { ok: true, mensaje: 'Mensaje encolado (simulado).' }; };
A.difusion = (ctx, d) => {
  const cl = lista(ctx.db, 'clientes').filter(c => (!d.tipo || c.tipo === d.tipo) && (!d.temperatura || c.temperatura === d.temperatura));
  for (const c of cl) ctx.mensaje(c.telefono, String(d.plantilla || '').replace(/\{nombre\}/g, c.nombre), 'difusion');
  return { ok: true, mensaje: `Difusión a ${cl.length} clientes (simulada).` };
};

// ===== 10. IA =====
A.pedido_desde_mensaje = (ctx, d, llm) => {
  const borrador = llm ? interpretarPedidoLLM(ctx, llm, d) : interpretarPedidoReglas(ctx, d.texto || '', d);
  if (d.confirmar && borrador.cliente_id && borrador.items.length) {
    const r = A.pedido_crear(ctx, { cliente_id: borrador.cliente_id, items: borrador.items.map(i => ({ producto_id: i.producto_id, cant: i.cant })), origen: 'whatsapp (IA)', entrega: borrador.entrega || 'envio' });
    return { ...r, borrador };
  }
  return { ok: true, borrador, mensaje: borrador.items.length ? `La IA armó un pedido de ${borrador.items.length} productos${borrador.cliente_nombre ? ' para ' + borrador.cliente_nombre : ''}. Revisalo y confirmá.` : 'No reconocimos productos en el mensaje.' };
};
A.asistente = (ctx, d, llm) => {
  const t = llm ? limpiarTexto(llm) : respuestaReglas(ctx.db, d.pregunta || '');
  return { ok: true, respuesta: t, mensaje: t };
};
A.piloto = (ctx, d, llm) => {
  const det = detectarAlertas(ctx.db);
  // cerrar alertas abiertas viejas y crear las nuevas
  for (const a of lista(ctx.db, 'alertas').filter(a => a.estado === 'abierta')) { a.estado = 'reemplazada'; ctx.put('alertas', a); }
  for (const a of det) ctx.put('alertas', { ...a, id: ctx.nuevoId('ALR'), fecha: ahoraISO(), estado: 'abierta' });
  const resumen = llm ? limpiarTexto(llm) : `Piloto automático: ${det.length} alertas. ` + det.slice(0, 4).map(a => a.texto).join(' · ');
  const cfg = ctx.config(); cfg.ultimo_piloto = { fecha: ahoraISO(), resumen, alertas: det.length }; ctx.put('config', cfg);
  return { ok: true, resumen, alertas: det.length, mensaje: resumen };
};
A.alerta_ejecutar = (ctx, d) => {
  const a = ctx.req2('alertas', d.alerta_id, 'la alerta');
  if (a.estado !== 'abierta') fallar('La alerta ya fue resuelta.');
  let r = { ok: true, mensaje: 'Alerta descartada.' };
  if (!d.descartar && a.accion) r = A[a.accion.accion](ctx, a.accion.datos || {});
  a.estado = d.descartar ? 'descartada' : 'ejecutada'; a.resolvio = ctx.usuario; ctx.put('alertas', a);
  return r;
};
A.cliente_marcar_riesgo = (ctx, d) => {
  const c = ctx.req2('clientes', d.cliente_id, 'el cliente'); c.en_riesgo = true; c.temperatura = 'frio'; ctx.put('clientes', c);
  A.actividad_crear(ctx, { cliente_id: c.id, tipo: 'tarea', nota: 'Llamar: cliente en riesgo de abandono (piloto automático)' });
  return { ok: true, mensaje: `${c.nombre} marcado en riesgo y con tarea de llamado.` };
};
A.precio_sugerido_aplicar = (ctx, d) => {
  const p = ctx.req2('productos', d.producto_id, 'el producto'); p.precio = r2(d.precio); ctx.put('productos', p);
  return { ok: true, mensaje: `Precio de ${p.nombre} actualizado a ${fmt(d.precio)}.` };
};

// ===== 11. Transversales =====
A.aprobacion_resolver = (ctx, d) => {
  ctx.exigirSupervisor();
  const a = ctx.req2('aprobaciones', d.aprobacion_id, 'la aprobación');
  if (a.estado !== 'pendiente') fallar('Ya fue resuelta.');
  const ok = !d.rechazar;
  if (a.tipo === 'pedido_retenido') return ok ? A.pedido_liberar(ctx, { pedido_id: a.ref.id }) : A.pedido_rechazar(ctx, { pedido_id: a.ref.id, motivo: d.motivo });
  if (a.tipo === 'orden_compra') { if (ok) return A.oc_aprobar(ctx, { oc_id: a.ref.id }); const oc = ctx.get('ordenes_compra', a.ref.id); oc.estado = 'cancelada'; ctx.put('ordenes_compra', oc); }
  if (a.tipo === 'retiro_caja' && ok) { const t = ctx.get('turnos', a.ref.id); t.retiros.push({ fecha: ahoraISO(), monto: a.payload.monto, motivo: a.payload.motivo, usuario: a.solicitante, aprobo: ctx.usuario }); ctx.put('turnos', t); }
  if (a.tipo === 'ajuste_stock' && ok) moverStock(ctx, a.payload.producto_id, a.payload.almacen, a.payload.cant, 'ajuste:' + a.payload.motivo, a.id);
  a.estado = ok ? 'aprobada' : 'rechazada'; a.resolvio = ctx.usuario; ctx.put('aprobaciones', a);
  return { ok: true, mensaje: `Aprobación ${a.id} ${a.estado}.` };
};
A.config_guardar = (ctx, d) => { ctx.exigirSupervisor(); const c = ctx.config(); Object.assign(c, d); ctx.put('config', c); return { ok: true, mensaje: 'Configuración guardada.' }; };
A.reset_demo = (ctx) => {
  for (const c of COLECCIONES) for (const id of Object.keys(ctx.db[c] || {})) ctx.borrar(c, id);
  const s = semilla();
  for (const [c, docs] of Object.entries(s)) for (const doc of docs) ctx.put(c, doc);
  return { ok: true, mensaje: 'Datos de demo cargados.' };
};
A.db = () => ({ ok: true });

// ---------- tableros (lectura) ----------
function sugerenciasCompra(db) {
  const desde = sumarDias(hoy(), -28);
  const ventas = {};
  for (const m of lista(db, 'stock_movs')) if (m.cant < 0 && (m.tipo === 'venta_mostrador' || m.tipo === 'pedido') && m.fecha.slice(0, 10) >= desde) ventas[m.producto_id] = (ventas[m.producto_id] || 0) - m.cant;
  const enCamino = {};
  for (const oc of lista(db, 'ordenes_compra')) if (['aprobada', 'pendiente_aprobacion', 'recibida_parcial'].includes(oc.estado)) for (const i of oc.items) enCamino[i.producto_id] = (enCamino[i.producto_id] || 0) + i.cant - (i.recibido || 0);
  const porProv = {};
  for (const p of lista(db, 'productos').filter(p => p.activo !== false)) {
    const st = stockDe(p) + (enCamino[p.id] || 0);
    const diario = (ventas[p.id] || 0) / 28;
    const objetivo = Math.max(p.minimo * 2, Math.ceil(diario * 21));
    if (st <= p.minimo || (diario > 0 && st / diario < 7)) {
      const sug = Math.max(objetivo - st, p.unid_bulto || 1);
      const prov = p.proveedor_id || 'sin_proveedor';
      porProv[prov] = porProv[prov] || { proveedor_id: prov, proveedor_nombre: (db.proveedores && db.proveedores[prov] || {}).nombre || 'Sin proveedor', items: [] };
      porProv[prov].items.push({ producto_id: p.id, nombre: p.nombre, stock: stockDe(p), minimo: p.minimo, venta_diaria: r2(diario), sugerido: Math.ceil(sug), costo: p.costo, cortado: p.cortado || false });
    }
  }
  return Object.values(porProv).filter(x => x.proveedor_id !== 'sin_proveedor');
}
function detectarAlertas(db) {
  const out = [], f = hoy();
  const sug = sugerenciasCompra(db);
  for (const s of sug) out.push({ tipo: 'stock_bajo', severidad: 'alta', texto: `Stock bajo en ${s.items.length} productos de ${s.proveedor_nombre} (${s.items.map(i => i.nombre).slice(0, 3).join(', ')})`, accion: { accion: 'oc_crear', datos: { proveedor_id: s.proveedor_id, items: s.items.map(i => ({ producto_id: i.producto_id, cant: i.sugerido })), origen: 'piloto' }, etiqueta: 'Generar orden de compra' } });
  for (const c of lista(db, 'clientes')) {
    const dv = deudaVencida(db, 'cliente', c.id);
    if (dv.diasMora > 30) out.push({ tipo: 'cliente_riesgo', severidad: 'alta', texto: `${c.nombre} debe ${fmt(dv.vencido)} con ${dv.diasMora} días de mora`, accion: { accion: 'cliente_marcar_riesgo', datos: { cliente_id: c.id }, etiqueta: 'Marcar en riesgo y agendar llamado' } });
    const ult = lista(db, 'pedidos').filter(p => p.cliente_id === c.id).map(p => p.fecha).sort().pop();
    if (c.tipo === 'mayorista' && (!ult || difDias(f, ult) > 21)) out.push({ tipo: 'sin_compras', severidad: 'media', texto: `${c.nombre} no compra hace ${ult ? difDias(f, ult) : 'más de 30'} días`, accion: { accion: 'actividad_crear', datos: { cliente_id: c.id, tipo: 'llamada', nota: 'Reactivar: sin compras recientes (piloto)' }, etiqueta: 'Agendar llamado' } });
  }
  const margenObj = (db.config && db.config.general && db.config.general.margen_objetivo) || 35;
  for (const p of lista(db, 'productos')) {
    const neto = p.precio / (1 + (p.iva ?? 21) / 100);
    const margen = p.costo ? (neto - p.costo) / p.costo * 100 : 100;
    if (margen < margenObj / 2) { const sugerido = r2(p.costo * (1 + margenObj / 100) * (1 + (p.iva ?? 21) / 100)); out.push({ tipo: 'margen_bajo', severidad: 'media', texto: `${p.nombre}: margen ${r2(margen)}% (objetivo ${margenObj}%)`, accion: { accion: 'precio_sugerido_aplicar', datos: { producto_id: p.id, precio: sugerido }, etiqueta: `Subir precio a ${fmt(sugerido)}` } }); }
    for (const l of p.lotes || []) if (l.vence && difDias(l.vence, f) <= 15) out.push({ tipo: 'vencimiento', severidad: difDias(l.vence, f) < 0 ? 'alta' : 'media', texto: `Lote ${l.lote} de ${p.nombre} (${l.cant} u.) vence ${l.vence}`, accion: difDias(l.vence, f) < 0 ? { accion: 'lote_baja', datos: { producto_id: p.id, lote: l.lote }, etiqueta: 'Dar de baja el lote' } : null });
    if (stockDe(p) < 0) out.push({ tipo: 'stock_negativo', severidad: 'alta', texto: `${p.nombre} tiene stock negativo`, accion: null });
  }
  for (const t of lista(db, 'turnos')) if (t.estado === 'abierto' && (Date.now() - new Date(t.apertura)) > 24 * 3600e3) out.push({ tipo: 'turno_abierto', severidad: 'media', texto: `El turno ${t.id} de ${t.cajero} lleva más de 24 h abierto`, accion: null });
  const cps = lista(db, 'comprobantes_prov').filter(c => c.total - c.pagado > 0 && c.vence && difDias(c.vence, f) <= 3);
  if (cps.length) out.push({ tipo: 'pagos', severidad: 'media', texto: `${cps.length} comprobantes de proveedores vencen en 3 días o menos (${fmt(cps.reduce((a, c) => a + c.total - c.pagado, 0))})`, accion: null });
  // cross-sell: productos que compran clientes parecidos
  const compras = {};
  for (const p of lista(db, 'pedidos')) for (const i of p.items) { compras[p.cliente_id] = compras[p.cliente_id] || new Set(); compras[p.cliente_id].add(i.producto_id); }
  const pares = {};
  for (const set of Object.values(compras)) for (const a of set) for (const b of set) if (a !== b) pares[a + '>' + b] = (pares[a + '>' + b] || 0) + 1;
  const top = Object.entries(pares).sort((x, y) => y[1] - x[1])[0];
  if (top && top[1] >= 2) {
    const [a, b] = top[0].split('>'); const pa = db.productos[a], pb = db.productos[b];
    const sinB = Object.entries(compras).filter(([, s]) => s.has(a) && !s.has(b)).map(([c]) => (db.clientes[c] || {}).nombre).filter(Boolean);
    if (pa && pb && sinB.length) out.push({ tipo: 'cross_sell', severidad: 'baja', texto: `Quienes compran ${pa.nombre} suelen llevar ${pb.nombre}: ofrecéselo a ${sinB.slice(0, 3).join(', ')}`, accion: null });
  }
  return out;
}
function cashflow(db, dias) {
  const f = hoy(), fin = sumarDias(f, dias);
  let saldo = lista(db, 'cuentas').filter(c => c.moneda !== 'USD').reduce((a, c) => a + c.saldo, 0);
  const evts = {};
  for (const c of lista(db, 'clientes')) for (const m of deudaVencida(db, 'cliente', c.id).pendientes) { const d = m.vence && m.vence > f ? m.vence : sumarDias(f, 7); if (d <= fin) evts[d] = (evts[d] || 0) + m.pendiente * 0.85; }
  for (const cp of lista(db, 'comprobantes_prov')) { const p = cp.total - cp.pagado; if (p > 0) { const d = cp.vence > f ? cp.vence : f; if (d <= fin) evts[d] = (evts[d] || 0) - p; } }
  for (const ch of lista(db, 'cheques')) if (ch.estado === 'en_cartera' || ch.estado === 'depositado') { const d = ch.vence > f ? ch.vence : f; if (d <= fin) evts[d] = (evts[d] || 0) + ch.monto; }
  const gastoFijoDiario = r2(lista(db, 'gastos').filter(g => g.estado === 'aprobado' && g.fecha >= sumarDias(f, -30)).reduce((a, g) => a + g.monto, 0) / 30);
  const serie = []; let minimo = { fecha: f, saldo };
  for (let i = 0; i <= dias; i++) {
    const d = sumarDias(f, i); saldo += (evts[d] || 0) - gastoFijoDiario;
    serie.push({ fecha: d, saldo: r2(saldo) }); if (saldo < minimo.saldo) minimo = { fecha: d, saldo: r2(saldo) };
  }
  return { serie, minimo, criticos: serie.filter(s => s.saldo < 0).map(s => s.fecha), gasto_fijo_diario: gastoFijoDiario };
}
function tablero(db) {
  const f = hoy();
  const ventasHoy = r2(lista(db, 'ventas').filter(v => v.fecha === f && v.estado === 'completada').reduce((a, v) => a + v.total, 0) + lista(db, 'facturas').filter(x => x.fecha === f && x.origen && x.origen.tipo === 'pedido').reduce((a, x) => a + x.total, 0));
  const clientesCC = lista(db, 'clientes').map(c => { const dv = deudaVencida(db, 'cliente', c.id); const s = saldoCC(db, 'cliente', c.id); return { id: c.id, nombre: c.nombre, saldo: s, vencido: dv.vencido, por_vencer_7: dv.porVencer7, dias_mora: dv.diasMora, limite: c.limite_credito, estado: s < 0 ? 'a_favor' : dv.vencido > 0 ? 'vencido' : dv.porVencer7 > 0 ? 'por_vencer' : 'al_dia' }; });
  const aging = { '0-30': 0, '31-60': 0, '61-90': 0, '90+': 0 };
  for (const c of lista(db, 'clientes')) for (const m of deudaVencida(db, 'cliente', c.id).pendientes) { if (!m.vence || m.vence >= f) continue; const d = difDias(f, m.vence); aging[d <= 30 ? '0-30' : d <= 60 ? '31-60' : d <= 90 ? '61-90' : '90+'] += m.pendiente; }
  const provCC = lista(db, 'proveedores').map(p => {
    const comps = lista(db, 'comprobantes_prov').filter(c => c.proveedor_id === p.id && c.total - c.pagado > 0.01);
    const pen = c => c.total - c.pagado;
    return { id: p.id, nombre: p.nombre, vencido: r2(comps.filter(c => c.vence < f).reduce((a, c) => a + pen(c), 0)), por_vencer_7: r2(comps.filter(c => c.vence >= f && difDias(c.vence, f) <= 7).reduce((a, c) => a + pen(c), 0)), vigente: r2(comps.filter(c => difDias(c.vence, f) > 7).reduce((a, c) => a + pen(c), 0)), comprobantes: comps.map(c => ({ id: c.id, numero: c.numero, pendiente: r2(pen(c)), vence: c.vence })) };
  });
  const valuacion = {};
  for (const p of lista(db, 'productos')) for (const [alm, q] of Object.entries(p.stock || {})) valuacion[alm] = r2((valuacion[alm] || 0) + q * p.costo);
  const libroIVA = {};
  for (const x of lista(db, 'facturas').filter(x => x.estado === 'autorizada')) {
    const mes = x.fecha.slice(0, 7), s = x.tipo.startsWith('NC') ? -1 : 1;
    libroIVA[mes] = libroIVA[mes] || { neto: 0, iva: {}, total: 0, comprobantes: 0 };
    libroIVA[mes].neto = r2(libroIVA[mes].neto + s * x.neto); libroIVA[mes].total = r2(libroIVA[mes].total + s * x.total); libroIVA[mes].comprobantes++;
    for (const [al, v] of Object.entries(x.iva || {})) libroIVA[mes].iva[al] = r2((libroIVA[mes].iva[al] || 0) + s * v);
  }
  const mes = f.slice(0, 7);
  const comisiones = lista(db, 'vendedores').map(v => {
    const peds = lista(db, 'pedidos').filter(p => p.vendedor_id === v.id && p.fecha.startsWith(mes) && !['cancelado', 'pendiente'].includes(p.estado) && !p.retenido);
    const vendido = r2(peds.reduce((a, p) => a + p.total, 0));
    return { id: v.id, nombre: v.nombre, zona: v.zona, pedidos: peds.length, vendido, meta: v.meta_mensual, avance_pct: v.meta_mensual ? r2(vendido / v.meta_mensual * 100) : null, comision: r2(vendido * v.comision_pct / 100) };
  }).sort((a, b) => b.vendido - a.vendido);
  const ventas7 = [];
  for (let i = 6; i >= 0; i--) { const d = sumarDias(f, -i); ventas7.push({ fecha: d, total: r2(lista(db, 'ventas').filter(v => v.fecha === d && v.estado === 'completada').reduce((a, v) => a + v.total, 0) + lista(db, 'pedidos').filter(p => p.fecha === d && !['cancelado'].includes(p.estado) && !p.retenido).reduce((a, p) => a + p.total, 0)) }); }
  return {
    fecha: f, ventas_hoy: ventasHoy, ventas_7_dias: ventas7,
    deuda_vencida: r2(clientesCC.reduce((a, c) => a + c.vencido, 0)), deuda_total: r2(clientesCC.reduce((a, c) => a + Math.max(c.saldo, 0), 0)),
    pedidos_pendientes: lista(db, 'pedidos').filter(p => !['entregado', 'cancelado'].includes(p.estado)).length,
    pedidos_retenidos: lista(db, 'pedidos').filter(p => p.retenido).length,
    aprobaciones_pendientes: lista(db, 'aprobaciones').filter(a => a.estado === 'pendiente').length,
    alertas_abiertas: lista(db, 'alertas').filter(a => a.estado === 'abierta').length,
    clientes_cc: clientesCC, aging: Object.fromEntries(Object.entries(aging).map(([k, v]) => [k, r2(v)])), proveedores_cc: provCC,
    valuacion_stock: valuacion, sugerencias_compra: sugerenciasCompra(db), libro_iva: libroIVA, comisiones,
    cashflow: { d30: cashflow(db, 30), d90: cashflow(db, 90) },
    caja: lista(db, 'cuentas').map(c => ({ id: c.id, nombre: c.nombre, moneda: c.moneda, saldo: c.saldo })),
  };
}

// ---------- IA: interpretación ----------
function parseJSON(t) { try { return JSON.parse(String(t).replace(/^```(json)?/m, '').replace(/```\s*$/m, '').trim()); } catch (e) { const m = String(t).match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) : {}; } catch (e2) { return {}; } } }
function limpiarTexto(t) { return String(t || '').replace(/```/g, '').trim(); }
function emparejarProducto(ctx, codigo, desc) {
  const prods = lista(ctx.db, 'productos');
  const c = norm(codigo);
  if (c) { const p = prods.find(x => norm(x.sku) === c || (x.codigos || []).map(norm).includes(c) || (x.cod_proveedor && norm(x.cod_proveedor) === c)); if (p) return p; }
  const raiz = w => (w.length > 4 ? w.replace(/(es|s)$/, '') : w);
  const pal = norm(desc).split(/[^a-z0-9]+/).filter(w => w.length > 2 && !['de', 'del', 'los', 'las', 'con', 'por', 'para', 'caja', 'cajas', 'bulto', 'bultos', 'pack', 'unidades'].includes(w)).map(raiz);
  let mejor = null, pts = 0;
  for (const p of prods) { const n = norm(p.nombre + ' ' + (p.marca || '') + ' ' + (p.alias || '')); const s = pal.filter(w => n.includes(w)).length; if (s > pts) { pts = s; mejor = p; } }
  return pts >= Math.max(1, Math.ceil(pal.length / 2)) ? mejor : null;
}
function emparejarCliente(ctx, texto, d) {
  if (d.cliente_id) return ctx.get('clientes', d.cliente_id);
  const cl = lista(ctx.db, 'clientes');
  if (d.telefono) { const c = cl.find(x => (x.telefono || '').replace(/\D/g, '').endsWith(String(d.telefono).replace(/\D/g, '').slice(-8))); if (c) return c; }
  const t = norm(texto);
  return cl.find(c => t.includes(norm(c.nombre))) || cl.find(c => norm(c.nombre).split(' ').filter(w => w.length > 3).some(w => t.includes(w))) || null;
}
function interpretarPedidoReglas(ctx, texto, d) {
  const cli = emparejarCliente(ctx, texto, d);
  const items = [];
  const nums = { un: 1, una: 1, uno: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9, diez: 10, doce: 12, quince: 15, veinte: 20, media: 0.5 };
  for (const lin of String(texto).split(/\n|,|;| y (?=\d|un|una|dos|tres|cuatro|cinco|seis|diez|doce)/i)) {
    const m = norm(lin).match(/(?:^|\s)(\d+(?:[.,]\d+)?|un|una|uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|doce|quince|veinte)\s+(cajas?|bultos?|packs?|unidades?|u\.?|x)?\s*(?:de\s+)?(.+)/);
    if (!m) continue;
    const p = emparejarProducto(ctx, '', m[3]); if (!p) continue;
    let cant = nums[m[1]] || parseFloat(m[1].replace(',', '.'));
    if (/caja|bulto|pack/.test(m[2] || '')) cant *= (p.unid_bulto || 1);
    items.push({ producto_id: p.id, nombre: p.nombre, cant, precio: p.precio, confianza: 'media' });
  }
  return { cliente_id: cli ? cli.id : null, cliente_nombre: cli ? cli.nombre : null, items, entrega: /retiro|paso a buscar|busco/i.test(texto) ? 'retiro' : 'envio', notas: '', motor: 'reglas' };
}
function interpretarPedidoLLM(ctx, llm, d) {
  const j = parseJSON(llm);
  if (!j || !Array.isArray(j.items)) return interpretarPedidoReglas(ctx, d.texto || '', d);
  const cli = (j.cliente_id && ctx.get('clientes', j.cliente_id)) || emparejarCliente(ctx, (j.cliente || '') + ' ' + (d.texto || ''), d);
  const items = j.items.map(i => { const p = (i.producto_id && ctx.get('productos', i.producto_id)) || emparejarProducto(ctx, '', i.descripcion || ''); return p ? { producto_id: p.id, nombre: p.nombre, cant: Number(i.cantidad || i.cant || 1), precio: p.precio, confianza: i.confianza || 'alta' } : null; }).filter(Boolean);
  return { cliente_id: cli ? cli.id : null, cliente_nombre: cli ? cli.nombre : null, items, entrega: j.entrega === 'retiro' ? 'retiro' : 'envio', notas: j.notas || '', motor: 'LLM' };
}
function interpretarComprobante(ctx, llm) {
  const j = parseJSON(llm);
  const provs = lista(ctx.db, 'proveedores');
  const cuit = String(j.cuit || '').replace(/\D/g, '');
  const prov = provs.find(p => cuit && String(p.cuit || '').replace(/\D/g, '') === cuit) || provs.find(p => norm(j.proveedor || '').includes(norm(p.nombre).split(' ')[0]));
  return {
    proveedor_id: prov ? prov.id : null, tipo: j.tipo || 'A', numero: j.numero || '', fecha: /^\d{4}-\d{2}-\d{2}$/.test(j.fecha || '') ? j.fecha : hoy(), total: Number(j.total) || null,
    items: (j.items || []).map(i => { const p = emparejarProducto(ctx, i.codigo || '', i.descripcion || ''); return { producto_id: p ? p.id : null, nombre: i.descripcion, cant: Number(i.cantidad || 1), costo: Number(i.precio_unitario || i.costo || 0) }; }),
  };
}
function parsearListaTexto(t) {
  return String(t).split(/\n/).map(l => l.split(/[;\t|]/).map(x => x.trim())).filter(c => c.length >= 2).map(c => ({ codigo: c.length > 2 ? c[0] : '', descripcion: c.length > 2 ? c[1] : c[0], costo: parseFloat(String(c[c.length - 1]).replace(/[^\d.,]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.')) })).filter(x => x.costo > 0);
}
function respuestaReglas(db, q) {
  const t = tablero(db), n = norm(q);
  if (/deud|debe|cobr|vencid/.test(n)) return `Deuda total de clientes ${fmt(t.deuda_total)}, vencida ${fmt(t.deuda_vencida)}. Mayores deudores: ` + t.clientes_cc.filter(c => c.vencido > 0).sort((a, b) => b.vencido - a.vencido).slice(0, 3).map(c => `${c.nombre} (${fmt(c.vencido)}, ${c.dias_mora} días)`).join(', ') + '.';
  if (/stock|falt|repon|compr/.test(n)) return 'Para reponer: ' + t.sugerencias_compra.map(s => `${s.proveedor_nombre}: ${s.items.map(i => `${i.nombre} (stock ${i.stock}, pedir ${i.sugerido})`).join(', ')}`).join(' · ') + '.';
  if (/caja|plata|banco|saldo/.test(n)) return 'Saldos: ' + t.caja.map(c => `${c.nombre} ${fmt(c.saldo)}`).join(', ') + `. Punto más bajo de los próximos 30 días: ${fmt(t.cashflow.d30.minimo.saldo)} el ${t.cashflow.d30.minimo.fecha}.`;
  if (/pedido/.test(n)) return `${t.pedidos_pendientes} pedidos abiertos, ${t.pedidos_retenidos} retenidos.`;
  return `Hoy se vendieron ${fmt(t.ventas_hoy)}. Hay ${t.pedidos_pendientes} pedidos abiertos, deuda vencida de ${fmt(t.deuda_vencida)} y ${t.alertas_abiertas} alertas abiertas.`;
}

// ---------- prompts para el LLM (los arma el nodo "Preparar") ----------
const ACCIONES_LLM = ['pedido_desde_mensaje', 'asistente', 'piloto', 'comprobante_prov_cargar', 'lista_precios_procesar'];
function contextoCompacto(db) {
  const t = tablero(db);
  return {
    fecha: t.fecha,
    productos: lista(db, 'productos').map(p => ({ id: p.id, sku: p.sku, nombre: p.nombre, marca: p.marca, precio: p.precio, costo: p.costo, stock: stockDe(p), minimo: p.minimo, unid_bulto: p.unid_bulto })),
    clientes: t.clientes_cc.map(c => ({ id: c.id, nombre: c.nombre, telefono: (db.clientes[c.id] || {}).telefono, saldo: c.saldo, vencido: c.vencido, dias_mora: c.dias_mora })),
    proveedores: lista(db, 'proveedores').map(p => ({ id: p.id, nombre: p.nombre, cuit: p.cuit })),
    pedidos_abiertos: lista(db, 'pedidos').filter(p => !['entregado', 'cancelado'].includes(p.estado)).map(p => ({ numero: p.numero, cliente: p.cliente_nombre, estado: p.estado, retenido: p.retenido, total: p.total })),
    ventas_hoy: t.ventas_hoy, ventas_7_dias: t.ventas_7_dias, deuda_vencida: t.deuda_vencida, aging: t.aging, caja: t.caja,
    cashflow_minimo_30d: t.cashflow.d30.minimo, sugerencias_compra: t.sugerencias_compra, comisiones: t.comisiones,
    alertas: lista(db, 'alertas').filter(a => a.estado === 'abierta').map(a => a.texto),
  };
}
function promptLLM(db, req) {
  const d = req.datos || {};
  const cx = contextoCompacto(db);
  if (req.accion === 'pedido_desde_mensaje') return {
    json: true,
    texto: `Sos el asistente de una distribuidora mayorista argentina. Convertí el mensaje de un cliente en un pedido.
Catálogo (id, nombre, marca, unid_bulto = unidades por caja): ${JSON.stringify(cx.productos.map(p => [p.id, p.nombre, p.marca, p.unid_bulto]))}
Clientes (id, nombre, teléfono): ${JSON.stringify(cx.clientes.map(c => [c.id, c.nombre, c.telefono]))}
Teléfono del remitente: ${d.telefono || 'desconocido'}
Mensaje: """${d.texto || ''}"""
Reglas: cantidades siempre en UNIDADES (si pide cajas/bultos multiplicá por unid_bulto). Usá solo ids del catálogo. Si un producto no está, ponelo en notas.
Devolvé SOLO JSON: {"cliente_id": "id o null", "cliente": "nombre detectado", "items": [{"producto_id": "id", "descripcion": "texto original", "cantidad": 0, "confianza": "alta|media|baja"}], "entrega": "envio|retiro", "notas": ""}`,
  };
  if (req.accion === 'asistente') return {
    json: false,
    texto: `Sos el asistente del sistema de gestión de una distribuidora argentina. Respondé en español rioplatense, breve (máx. 6 líneas), con números concretos en pesos. Usá solo estos datos; si algo no está, decilo. Sin saludos ni muletillas. Si la pregunta pide hacer un cambio, decí en qué pantalla se hace (Caja, Pedido por WhatsApp, Pedidos, Presupuestos y CRM, Facturación, Reparto, Productos y stock, Compras, Clientes y cobranza, Finanzas, Aprobaciones) y que el cambio lo confirma una persona.
Datos: ${JSON.stringify(cx)}
Pregunta: ${d.pregunta || ''}`,
  };
  if (req.accion === 'piloto') return {
    json: false,
    texto: `Sos el piloto automático de una distribuidora. Con estas alertas detectadas y los números del negocio, escribí un resumen ejecutivo de 3 a 5 líneas para el dueño: qué es lo más urgente hoy y qué acción conviene tomar primero. Español rioplatense neutro, sin saludos ni apodos, sin markdown, montos con formato $ 1.234.
Alertas: ${JSON.stringify(detectarAlertas(db).map(a => a.texto))}
Números: ${JSON.stringify({ ventas_7_dias: cx.ventas_7_dias, deuda_vencida: cx.deuda_vencida, caja: cx.caja, cashflow_minimo_30d: cx.cashflow_minimo_30d })}`,
  };
  if (req.accion === 'comprobante_prov_cargar' && (d.imagen_base64 || d.texto_comprobante)) return {
    json: true, imagen: d.imagen_base64 || null, mime: d.mime || 'image/jpeg',
    texto: `Leé esta factura de proveedor argentina${d.texto_comprobante ? ' (texto abajo)' : ' (imagen adjunta)'} y devolvé SOLO JSON:
{"proveedor": "razón social", "cuit": "", "tipo": "A|B|C", "numero": "0001-00000000", "fecha": "AAAA-MM-DD", "items": [{"codigo": "", "descripcion": "", "cantidad": 0, "precio_unitario": 0}], "total": 0}
precio_unitario sin IVA. ${d.texto_comprobante ? 'Texto: """' + d.texto_comprobante + '"""' : ''}`,
  };
  if (req.accion === 'lista_precios_procesar' && d.texto) return {
    json: true,
    texto: `Extraé los productos de esta lista de precios de un proveedor argentino. Devolvé SOLO JSON {"productos": [{"codigo": "", "descripcion": "", "costo": 0}]} con costo unitario sin IVA como número.
Lista: """${String(d.texto).slice(0, 12000)}"""`,
  };
  return null;
}

// ---------- punto de entrada ----------
function motor(db, req, llm) {
  for (const c of COLECCIONES) db[c] = db[c] || {};
  const ctx = crearCtx(db, req);
  const fn = A[req.accion];
  let res;
  try {
    if (!fn) fallar(`Acción desconocida: ${req.accion}`);
    if (!Object.keys(db.productos).length && req.accion !== 'reset_demo') A.reset_demo(ctx);
    res = fn(ctx, req.datos || {}, llm || null);
    if (req.accion !== 'db') ctx.auditar(req.accion, res && res.mensaje);
  } catch (e) {
    if (!(e instanceof ErrorNegocio)) throw e;
    return { respuesta: { ok: false, error: e.message }, cambios: [] };
  }
  const respuesta = { ...res };
  if (req.incluir_db !== false) {
    const ultimos = (c, n) => Object.fromEntries(Object.entries(db[c]).sort((a, b) => ((a[1].fecha || '') < (b[1].fecha || '') ? 1 : -1)).slice(0, n));
    respuesta.db = { ...db, auditoria: ultimos('auditoria', 80), stock_movs: ultimos('stock_movs', 120), mensajes: ultimos('mensajes', 80), tes_movs: ultimos('tes_movs', 150) };
    respuesta.tablero = tablero(db);
  }
  return { respuesta, cambios: ctx.cambios() };
}

// ---------- datos de demo ----------
function semilla() {
  const f = hoy(), d = n => sumarDias(f, n);
  const prod = (id, sku, nombre, marca, cat, costo, precio, st, minimo, prov, extra) => ({ id, sku, nombre, marca, categoria: cat, costo, precio, iva: cat === 'Alimentos secos' ? 10.5 : 21, stock: { central: st, sucursal: Math.floor(st / 5) }, minimo, proveedor_id: prov, codigos: ['779' + sku.replace(/\D/g, '').padStart(10, '0')], unid_bulto: (extra && extra.unid_bulto) || 12, lotes: [], activo: true, listas: { mayorista: r2(precio * 0.9) }, ...extra });
  const productos = [
    prod('PRD-0001', 'GAS-COLA-225', 'Gaseosa cola 2,25 L', 'Burbuja', 'Bebidas', 1150, 2100, 180, 60, 'PRV-0001', { unid_bulto: 6, escalas: [{ desde: 24, desc_pct: 5 }] }),
    prod('PRD-0002', 'GAS-LIMA-225', 'Gaseosa lima limón 2,25 L', 'Burbuja', 'Bebidas', 1100, 2000, 40, 60, 'PRV-0001', { unid_bulto: 6 }),
    prod('PRD-0003', 'AGU-MIN-2', 'Agua mineral 2 L', 'Manantial', 'Bebidas', 520, 950, 240, 80, 'PRV-0001', { unid_bulto: 6 }),
    prod('PRD-0004', 'CER-RUB-473', 'Cerveza rubia lata 473 cc', 'Patagónica', 'Bebidas', 980, 1650, 30, 96, 'PRV-0001', { unid_bulto: 24 }),
    prod('PRD-0005', 'YER-1KG', 'Yerba mate 1 kg', 'Monte Verde', 'Alimentos secos', 2900, 4900, 120, 40, 'PRV-0002', { unid_bulto: 10 }),
    prod('PRD-0006', 'FID-SPA-500', 'Fideos spaghetti 500 g', 'La Molienda', 'Alimentos secos', 780, 1350, 300, 100, 'PRV-0002', { unid_bulto: 20 }),
    prod('PRD-0007', 'ARR-LF-1KG', 'Arroz largo fino 1 kg', 'La Molienda', 'Alimentos secos', 1250, 2150, 25, 60, 'PRV-0002', { unid_bulto: 10 }),
    prod('PRD-0008', 'ACE-GIR-15', 'Aceite de girasol 1,5 L', 'Dorado', 'Alimentos secos', 2600, 3200, 90, 36, 'PRV-0002', { unid_bulto: 12 }),
    prod('PRD-0009', 'GAL-DUL-300', 'Galletitas dulces 300 g', 'Crocante', 'Alimentos secos', 900, 1600, 150, 48, 'PRV-0002', { unid_bulto: 24 }),
    prod('PRD-0010', 'LAV-750', 'Detergente lavavajillas 750 ml', 'Brillo', 'Limpieza', 1300, 2300, 70, 24, 'PRV-0003', { unid_bulto: 12 }),
    prod('PRD-0011', 'LAN-1L', 'Lavandina 1 L', 'Brillo', 'Limpieza', 600, 1100, 12, 48, 'PRV-0003', { unid_bulto: 12 }),
    prod('PRD-0012', 'QUE-CRE-KG', 'Queso cremoso x kg (horma)', 'Tambo Sur', 'Frescos', 5200, 8900, 18, 10, 'PRV-0003', { unid_bulto: 4, fraccionado: true, lotes: [{ lote: 'L-2311', vence: d(5), cant: 8, almacen: 'central' }, { lote: 'L-2298', vence: d(-2), cant: 2, almacen: 'central' }] }),
  ];
  const cli = (id, nombre, tipo, cond, cuit, tel, dir, cc, lim, plazo, vend, extra) => ({ id, nombre, tipo, cond_iva: cond, cuit, telefono: tel, email: '', direccion: dir, cc_habilitada: cc, limite_credito: lim, dias_plazo: plazo, lista: tipo === 'mayorista' ? 'mayorista' : 'general', vendedor_id: vend, puntos: 0, temperatura: 'tibio', ...extra });
  const clientes = [
    cli('CLI-0001', 'Almacén Don Tito', 'mayorista', 'MT', '20-28111222-3', '+54 9 11 5555-0101', 'Av. San Martín 1200, Morón', true, 600000, 15, 'VEN-0001', { temperatura: 'caliente' }),
    cli('CLI-0002', 'Supermercado La Esquina', 'mayorista', 'RI', '30-71234567-8', '+54 9 11 5555-0102', 'Belgrano 450, Haedo', true, 1500000, 30, 'VEN-0001'),
    cli('CLI-0003', 'Kiosco El Paso', 'minorista', 'MT', '27-30999888-1', '+54 9 11 5555-0103', 'Rivadavia 18000, Castelar', true, 150000, 15, 'VEN-0002'),
    cli('CLI-0004', 'Bar Los Amigos', 'mayorista', 'RI', '30-70888777-6', '+54 9 11 5555-0104', 'Mitre 77, Ituzaingó', true, 400000, 30, 'VEN-0002', { temperatura: 'frio' }),
    cli('CLI-0005', 'Despensa María', 'minorista', 'CF', '', '+54 9 11 5555-0105', 'Sarmiento 300, Morón', false, 0, 0, 'VEN-0001'),
    cli('CLI-0006', 'Autoservicio Norte', 'mayorista', 'RI', '30-71555444-2', '+54 9 11 5555-0106', 'Brown 2100, Merlo', true, 800000, 30, 'VEN-0002'),
  ];
  const proveedores = [
    { id: 'PRV-0001', nombre: 'Bebidas del Oeste SA', cuit: '30-70111222-5', cond_iva: 'RI', condicion: 'cc 30', dias_pago: 30, dias_entrega: 2, banco: 'CBU 0170000000000000000001', telefono: '+54 11 4000-1001' },
    { id: 'PRV-0002', nombre: 'Molinos y Almacén SRL', cuit: '30-70333444-9', cond_iva: 'RI', condicion: 'cc 15', dias_pago: 15, dias_entrega: 3, banco: 'CBU 0170000000000000000002', telefono: '+54 11 4000-1002' },
    { id: 'PRV-0003', nombre: 'Limpieza y Frescos Sur', cuit: '30-70555666-1', cond_iva: 'RI', condicion: 'contado', dias_pago: 7, dias_entrega: 1, banco: 'CBU 0170000000000000000003', telefono: '+54 11 4000-1003' },
  ];
  const vendedores = [
    { id: 'VEN-0001', nombre: 'Lucía Gómez', usuario: 'lucia', zona: 'Morón / Haedo', tope_descuento: 5, comision_pct: 3, listas: ['general', 'mayorista'], meta_mensual: 4000000 },
    { id: 'VEN-0002', nombre: 'Martín Ruiz', usuario: 'martin', zona: 'Castelar / Ituzaingó / Merlo', tope_descuento: 8, comision_pct: 3.5, listas: ['general', 'mayorista'], meta_mensual: 3500000 },
  ];
  const repartidores = [{ id: 'REP-0001', nombre: 'Carlos Peña', pin: '1234', telefono: '+54 9 11 5555-0201' }, { id: 'REP-0002', nombre: 'Sofía Díaz', pin: '5678', telefono: '+54 9 11 5555-0202' }];
  const cuentas = [
    { id: 'caja_fuerte', nombre: 'Caja fuerte (pesos)', tipo: 'caja_fuerte', moneda: 'ARS', saldo: 850000 },
    { id: 'caja_fuerte_usd', nombre: 'Caja fuerte (dólares)', tipo: 'caja_fuerte', moneda: 'USD', saldo: 1200 },
    { id: 'banco', nombre: 'Banco cuenta corriente', tipo: 'banco', moneda: 'ARS', saldo: 3200000 },
  ];
  const almacenes = [{ id: 'central', nombre: 'Depósito central' }, { id: 'sucursal', nombre: 'Sucursal Castelar' }];
  const it = (pid, cant) => { const p = productos.find(x => x.id === pid); return { producto_id: pid, nombre: p.nombre, cant, precio: p.listas.mayorista, iva: p.iva, desc_pct: 0 }; };
  const tot = items => r2(items.reduce((a, i) => a + i.cant * i.precio, 0));
  const ped = (id, cliId, dias, items, estado, extra) => { const c = clientes.find(x => x.id === cliId); return { id, numero: id, fecha: d(dias), cliente_id: cliId, cliente_nombre: c.nombre, items, desc_general: 0, total: tot(items), entrega: 'envio', direccion: c.direccion, condicion: 'cc', vendedor_id: c.vendedor_id, origen: 'oficina', almacen: 'central', estado, retenido: false, motivos_retencion: [], historial: [{ fecha: d(dias) + 'T12:00:00Z', estado, usuario: 'demo' }], ...extra }; };
  const pedidos = [
    ped('PED-0001', 'CLI-0002', -40, [it('PRD-0001', 48), it('PRD-0006', 100)], 'entregado', { factura_id: 'FC-0001', stock_descontado: true }),
    ped('PED-0002', 'CLI-0001', -35, [it('PRD-0005', 20), it('PRD-0009', 48)], 'entregado', { factura_id: 'FC-0002', stock_descontado: true }),
    ped('PED-0003', 'CLI-0004', -75, [it('PRD-0004', 96)], 'entregado', { factura_id: 'FC-0003', stock_descontado: true }),
    ped('PED-0004', 'CLI-0006', -3, [it('PRD-0003', 60), it('PRD-0008', 24)], 'entregado', { factura_id: 'FC-0004', stock_descontado: true }),
    ped('PED-0005', 'CLI-0002', -1, [it('PRD-0001', 24), it('PRD-0010', 12)], 'confirmado'),
    ped('PED-0006', 'CLI-0003', 0, [it('PRD-0009', 24), it('PRD-0002', 12)], 'pendiente', { retenido: true, motivos_retencion: ['Cliente con deuda vencida'], aprobacion_id: 'APR-0001' }),
    ped('PED-0007', 'CLI-0001', 0, [it('PRD-0005', 10), it('PRD-0006', 40)], 'en_preparacion'),
  ];
  const fac = (id, n, pedId, tipo) => { const p = pedidos.find(x => x.id === pedId); const neto = r2(p.items.reduce((a, i) => a + i.cant * i.precio / (1 + i.iva / 100), 0)); const iva = {}; for (const i of p.items) iva[i.iva] = r2((iva[i.iva] || 0) + i.cant * i.precio - i.cant * i.precio / (1 + i.iva / 100)); return { id, tipo, numero: '00001-' + String(n).padStart(8, '0'), fecha: p.fecha, cliente_id: p.cliente_id, cliente_nombre: p.cliente_nombre, items: p.items, neto, iva, total: p.total, estado: 'autorizada', modo: 'simulado', cae: '7' + String(4000000000000 + n), cae_vto: sumarDias(p.fecha, 10), origen: { tipo: 'pedido', id: pedId } }; };
  const facturas = [fac('FC-0001', 1, 'PED-0001', 'A'), fac('FC-0002', 1, 'PED-0002', 'B'), fac('FC-0003', 2, 'PED-0003', 'A'), fac('FC-0004', 3, 'PED-0004', 'A')];
  const cc = (id, cliId, dias, concepto, debe, haber, plazo, comp) => ({ id, fecha: d(dias), tercero_tipo: 'cliente', tercero_id: cliId, concepto, debe, haber, vence: plazo != null ? d(dias + plazo) : null, comprobante: comp });
  const cc_movs = [
    cc('CC-0001', 'CLI-0002', -40, 'Factura A 00001-00000001', facturas[0].total, 0, 30, 'FC-0001'),
    cc('CC-0002', 'CLI-0002', -15, 'Recibo transferencia', 0, r2(facturas[0].total * 0.6), null, null),
    cc('CC-0003', 'CLI-0001', -35, 'Factura B 00001-00000001', facturas[1].total, 0, 15, 'FC-0002'),
    cc('CC-0004', 'CLI-0004', -75, 'Factura A 00001-00000002', facturas[2].total, 0, 30, 'FC-0003'),
    cc('CC-0005', 'CLI-0006', -3, 'Factura A 00001-00000003', facturas[3].total, 0, 30, 'FC-0004'),
    cc('CC-0006', 'CLI-0003', -25, 'Venta mostrador', 42000, 0, 15, null),
    { id: 'CC-0007', fecha: d(-10), tercero_tipo: 'proveedor', tercero_id: 'PRV-0002', concepto: 'Comprobante A 0003-00012345', debe: 0, haber: 1380000, vence: d(5), comprobante: 'CP-0001' },
  ];
  const comprobantes_prov = [{ id: 'CP-0001', proveedor_id: 'PRV-0002', proveedor_nombre: 'Molinos y Almacén SRL', tipo: 'A', numero: '0003-00012345', fecha: d(-10), vence: d(5), items: [{ producto_id: 'PRD-0005', nombre: 'Yerba mate 1 kg', cant: 300, costo: 2900 }, { producto_id: 'PRD-0006', nombre: 'Fideos spaghetti 500 g', cant: 400, costo: 780 }], total: 1380000, remito_id: null, pagado: 0, estado: 'confirmado', diferencias: [], origen: 'manual' }];
  const ordenes_compra = [{ id: 'OC-0001', numero: 'OC-0001', fecha: d(-1), proveedor_id: 'PRV-0001', proveedor_nombre: 'Bebidas del Oeste SA', fecha_estimada: d(1), condicion: 'cc 30', items: [{ producto_id: 'PRD-0004', nombre: 'Cerveza rubia lata 473 cc', cant: 192, costo: 980, presentacion: 'unidad' }], total: 188160, estado: 'aprobada', origen: 'manual' }];
  const aprobaciones = [{ id: 'APR-0001', tipo: 'pedido_retenido', ref: { coleccion: 'pedidos', id: 'PED-0006' }, motivo: 'Cliente con deuda vencida', solicitante: 'Martín Ruiz', estado: 'pendiente', fecha: d(0) + 'T10:00:00Z' }];
  const stock_movs = [];
  for (let i = 1; i <= 4; i++) for (const [pid, q] of [['PRD-0001', 9], ['PRD-0002', 6], ['PRD-0004', 5], ['PRD-0007', 3], ['PRD-0011', 2], ['PRD-0006', 8]]) stock_movs.push({ id: `SM-H${i}-${pid}`, fecha: d(-i * 7 + 3) + 'T15:00:00Z', producto_id: pid, almacen: 'central', cant: -q * 7, tipo: 'venta_mostrador', ref: 'historico semanal' });
  const ventas = [];
  for (let i = 1; i <= 6; i++) ventas.push({ id: `VTA-H${i}`, fecha: d(-i), hora: d(-i) + 'T18:00:00Z', turno_id: null, cliente_id: null, items: [], desc_general: 0, total: 180000 + i * 23000, pagos: [{ medio: 'efectivo', monto: 180000 + i * 23000 }], vuelto: 0, estado: 'completada', canal: 'mostrador' });
  const gastos = [{ id: 'GAS-0001', fecha: d(-8), categoria: 'Alquiler', centro: 'Administración', descripcion: 'Alquiler depósito', monto: 900000, cuenta_id: 'banco', estado: 'aprobado' }, { id: 'GAS-0002', fecha: d(-2), categoria: 'Combustible', centro: 'Reparto', descripcion: 'Carga camioneta', monto: 65000, cuenta_id: 'caja_fuerte', estado: 'pendiente' }];
  const cheques = [{ id: 'CHQ-0001', tipo: 'terceros', numero: '00451234', banco: 'Banco Provincia', monto: 250000, vence: d(12), librador: 'Supermercado La Esquina', cliente_id: 'CLI-0002', estado: 'en_cartera', fecha: d(-5) }];
  const actividades = [{ id: 'ACT-0001', cliente_id: 'CLI-0004', tipo: 'llamada', nota: 'Pidió lista nueva de cervezas', fecha: d(-6), hecha: true, usuario: 'Martín Ruiz' }];
  const config = [{ id: 'general', empresa: 'Distribuidora Demo', cuit: '30-71999888-7', cond_iva_empresa: 'RI', punto_venta: 1, num_A: 3, num_B: 1, num_C: 0, almacen_defecto: 'central', tolerancia_descuento: 10, tope_retiro: 200000, monto_alto_pedido: 2500000, tope_oc_sin_aprobacion: 1500000, umbral_ajuste: 100000, margen_objetivo: 35, pesos_por_punto: 1000, arca_modo: 'simulado', contadores: { PED: 7, FC: 4, CC: 7, CP: 1, OC: 1, APR: 1, GAS: 2, CHQ: 1, ACT: 1 } }];
  return { config, almacenes, productos, clientes, proveedores, vendedores, repartidores, cuentas, pedidos, facturas, cc_movs, comprobantes_prov, ordenes_compra, aprobaciones, stock_movs, ventas, gastos, cheques, actividades };
}

if (typeof module !== 'undefined') module.exports = { motor, promptLLM, ACCIONES_LLM, semilla, tablero, detectarAlertas, COLECCIONES };
