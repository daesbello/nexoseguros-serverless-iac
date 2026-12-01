// Archivo: app/src/lib/memoria.mjs
// Adaptadores en memoria para pruebas locales y la simulación del flujo.
// Reproducen la semántica que importa de AWS: escrituras condicionales de
// DynamoDB, entrega "al menos una vez" de SQS, visibility timeout y DLQ.

export function crearRepoMemoria() {
  const tabla = new Map(); // pk -> item
  const copia = (x) => (x ? structuredClone(x) : x);

  return {
    tabla,
    // Equivale a TransactWriteItems con attribute_not_exists(pk) en ambos ítems
    async registrarSolicitud({ claveIdem, huella, radicado, propietario, solicitud, ahora }) {
      const previo = tabla.get(claveIdem);
      if (previo) {
        const sol = tabla.get(`SOL#${previo.radicado}`);
        return { creada: false, existente: { ...copia(previo), encolado: sol?.encolado, solicitud: sol?.solicitud } };
      }
      tabla.set(claveIdem, { pk: claveIdem, radicado, huella, creado: ahora.toISOString() });
      tabla.set(`SOL#${radicado}`, {
        pk: `SOL#${radicado}`,
        radicado,
        propietario,
        ramo: solicitud.ramo,
        solicitud,
        estado: 'RECIBIDA',
        encolado: false,
        eventoPublicado: false,
        version: 1,
        actualizado: ahora.toISOString(),
      });
      return { creada: true };
    },
    async marcarEncolado(radicado) {
      tabla.get(`SOL#${radicado}`).encolado = true;
    },
    async obtenerSolicitud(radicado) {
      return copia(tabla.get(`SOL#${radicado}`));
    },
    // UpdateItem condicional: RECIBIDA/REINTENTANDO -> EN_PROCESO, o lease vencido
    async tomarSolicitud(radicado, { ahora, leaseMs, ejecucion }) {
      const it = tabla.get(`SOL#${radicado}`);
      if (!it) return { resultado: 'NO_EXISTE' };
      if (['COTIZADA', 'COTIZADA_PARCIAL', 'SIN_OFERTAS'].includes(it.estado)) {
        return { resultado: 'YA_PROCESADA', item: copia(it) };
      }
      const leaseVencido = it.estado === 'EN_PROCESO' && Date.parse(it.bloqueoHasta) < ahora.getTime();
      if (['RECIBIDA', 'REINTENTANDO', 'FALLIDA'].includes(it.estado) || leaseVencido) {
        Object.assign(it, {
          estado: 'EN_PROCESO',
          bloqueadoPor: ejecucion,
          bloqueoHasta: new Date(ahora.getTime() + leaseMs).toISOString(),
          version: it.version + 1,
        });
        return { resultado: 'TOMADA', item: copia(it) };
      }
      return { resultado: 'EN_CURSO' };
    },
    async completarSolicitud(radicado, { estado, cotizaciones, errores, ejecucion, ahora }) {
      const it = tabla.get(`SOL#${radicado}`);
      if (it.estado !== 'EN_PROCESO' || it.bloqueadoPor !== ejecucion) {
        throw new Error('ConditionalCheckFailed: la solicitud ya no pertenece a esta ejecución');
      }
      Object.assign(it, { estado, cotizaciones, errores, version: it.version + 1, actualizado: ahora.toISOString() });
      delete it.bloqueadoPor;
      delete it.bloqueoHasta;
      return copia(it);
    },
    async registrarFallo(radicado, { estado, errores, ejecucion, ahora }) {
      const it = tabla.get(`SOL#${radicado}`);
      if (it.bloqueadoPor !== ejecucion) return;
      Object.assign(it, { estado, errores, version: it.version + 1, actualizado: ahora.toISOString() });
      delete it.bloqueadoPor;
      delete it.bloqueoHasta;
    },
    async marcarEventoPublicado(radicado) {
      tabla.get(`SOL#${radicado}`).eventoPublicado = true;
    },
  };
}

// Cola SQS estándar simulada con visibility timeout, maxReceiveCount y DLQ.
export function crearColaMemoria({ maxReceiveCount = 3 } = {}) {
  const visibles = [];
  const enVuelo = new Map();
  const dlq = [];
  let secuencia = 0;
  let recibo = 0; // receipt handle: cada recepción es distinta aunque el messageId se repita
  return {
    visibles,
    dlq,
    async enviar(mensaje) {
      const id = `msg-${String(++secuencia).padStart(4, '0')}`;
      visibles.push({ messageId: id, body: JSON.stringify(mensaje), recepciones: 0 });
      return id;
    },
    // Entrega duplicada deliberada (SQS estándar puede hacerlo)
    duplicar(messageId) {
      const m = visibles.find((x) => x.messageId === messageId);
      visibles.push({ ...m, recepciones: 0 });
    },
    recibirLote(max = 5) {
      const lote = visibles.splice(0, max);
      return lote.map((m) => {
        m.recepciones += 1;
        const receiptHandle = `rh-${++recibo}`;
        enVuelo.set(receiptHandle, m);
        return {
          messageId: m.messageId,
          receiptHandle,
          body: m.body,
          attributes: { ApproximateReceiveCount: String(m.recepciones) },
        };
      });
    },
    // Aplica la respuesta del Lambda: confirma los exitosos, devuelve los fallidos
    confirmar(lote, { batchItemFailures }) {
      const fallidos = new Set(batchItemFailures.map((f) => f.itemIdentifier));
      for (const r of lote) {
        const m = enVuelo.get(r.receiptHandle);
        enVuelo.delete(r.receiptHandle);
        if (!fallidos.has(r.messageId)) continue; // DeleteMessage
        if (m.recepciones >= maxReceiveCount) dlq.push(m); // redrive policy
        else visibles.push(m); // vence el visibility timeout y vuelve a la cola
      }
    },
  };
}

export function crearBusMemoria() {
  const publicados = [];
  return {
    publicados,
    async publicar(evento) {
      publicados.push(structuredClone(evento));
    },
  };
}
