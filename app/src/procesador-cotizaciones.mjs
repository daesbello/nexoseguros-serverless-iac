// Archivo: app/src/procesador-cotizaciones.mjs
// Lambda disparada por Amazon SQS (event source mapping, lotes de hasta 5).
// Por cada mensaje: toma la solicitud de forma idempotente, consulta en paralelo
// a las aseguradoras aliadas (con timeout y reintentos acotados), guarda el
// resultado y publica el evento "CotizacionCompletada" en Amazon EventBridge.
// Devuelve "batchItemFailures" para que SQS reintente solo los mensajes fallidos.

import { crearLogger } from './lib/logger.mjs';
import { continuar } from './lib/trazabilidad.mjs';

import { ErrorTransitorio } from './lib/errores.mjs';
export { ErrorTransitorio };

const OPCIONES_POR_DEFECTO = {
  maxIntentosSqs: 3, // debe coincidir con maxReceiveCount de la redrive policy
  reintentosPorAseguradora: 2, // reintentos dentro de la misma invocación
  backoffBaseMs: 200, // 200 ms, 600 ms (+ jitter)
  timeoutAseguradoraMs: 5000, // timeout estricto (Entrega 1, matriz de riesgos)
  leaseMs: 60_000, // bloqueo optimista mientras se procesa
};

export function crearHandlerProcesador({
  repo,
  aseguradoras, // [{ codigo, cotizar(solicitud, { signal }) }]
  eventos,
  ambiente = 'local',
  version = '$LATEST',
  reloj = () => new Date(),
  esperar = (ms) => new Promise((r) => setTimeout(r, ms)),
  aleatorio = Math.random,
  opciones = {},
  salidaLog,
}) {
  const op = { ...OPCIONES_POR_DEFECTO, ...opciones };

  return async function handler(event, context = {}) {
    const base = crearLogger(
      { ambiente, funcion: 'procesador-cotizaciones', version, request_id: context.awsRequestId },
      salidaLog,
    );
    const fallos = [];
    // Los mensajes del lote se procesan en paralelo; un fallo no bloquea a los demás.
    await Promise.all(
      (event.Records ?? []).map(async (registro) => {
        try {
          await procesarMensaje(registro, base, context);
        } catch (err) {
          fallos.push({ itemIdentifier: registro.messageId });
          base.warn('mensaje_devuelto_a_cola', { message_id: registro.messageId, motivo: err.message });
        }
      }),
    );
    return { batchItemFailures: fallos };
  };

  async function procesarMensaje(registro, base, context) {
    const intento = Number(registro.attributes?.ApproximateReceiveCount ?? 1);
    let msg;
    try {
      msg = JSON.parse(registro.body);
    } catch {
      // Mensaje envenenado: reintentar no lo arregla. Se registra y se confirma
      // (ack) para no gastar reintentos; queda trazado en logs y métricas.
      base.error('mensaje_malformado', { message_id: registro.messageId });
      base.metrica('MensajesMalformados');
      return;
    }
    const traza = continuar(msg.traceparent); // span hijo del que creó la API
    const log = base.hijo({ correlation_id: msg.radicado, message_id: registro.messageId, intento, trace_id: traza.traceId, span_id: traza.spanId });
    const ejecucion = `${context.awsRequestId ?? 'local'}:${registro.messageId}`;
    const ahora = reloj();

    // 1) Idempotencia: solo una ejecución puede pasar la solicitud a EN_PROCESO.
    const toma = await repo.tomarSolicitud(msg.radicado, { ahora, leaseMs: op.leaseMs, ejecucion });
    if (toma.resultado === 'NO_EXISTE') {
      log.error('radicado_inexistente');
      return; // ack: no hay nada que procesar
    }
    if (toma.resultado === 'YA_PROCESADA') {
      // Entrega duplicada de SQS (at-least-once). Si el evento no alcanzó a
      // publicarse en el intento anterior, se publica ahora.
      if (!toma.item.eventoPublicado) await publicar(toma.item, log, traza);
      log.info('duplicado_descartado', { estado: toma.item.estado });
      log.metrica('DuplicadosDescartados');
      return;
    }
    if (toma.resultado === 'EN_CURSO') {
      throw new ErrorTransitorio('Otra ejecución tiene el bloqueo; se reintenta luego');
    }

    // 2) Consulta paralela a las aseguradoras aliadas.
    log.info('procesamiento_iniciado', { ramo: msg.ramo, aseguradoras: aseguradoras.length });
    const t0 = Date.now();
    const resultados = await Promise.allSettled(
      aseguradoras.map((a) => cotizarConReintentos(a, msg.solicitud, log)),
    );
    const cotizaciones = [];
    const errores = [];
    resultados.forEach((r, i) => {
      const codigo = aseguradoras[i].codigo;
      if (r.status === 'fulfilled') cotizaciones.push({ aseguradora: codigo, ...r.value });
      else errores.push({ aseguradora: codigo, transitorio: r.reason instanceof ErrorTransitorio, detalle: r.reason.message });
    });

    // 3) Ninguna respuesta y al menos un fallo transitorio: se devuelve a SQS.
    if (cotizaciones.length === 0 && errores.some((e) => e.transitorio)) {
      const ultimo = intento >= op.maxIntentosSqs;
      await repo.registrarFallo(msg.radicado, {
        estado: ultimo ? 'FALLIDA' : 'REINTENTANDO',
        errores,
        ejecucion,
        ahora: reloj(),
      });
      log.warn(ultimo ? 'enviado_a_dlq' : 'reintento_programado', { errores, intento });
      log.metrica(ultimo ? 'CotizacionesFallidas' : 'ReintentosSqs');
      throw new ErrorTransitorio('Sin respuesta de aseguradoras');
    }

    // 4) Resultado completo o parcial (algunas aseguradoras rechazaron).
    const estado = errores.length === 0 ? 'COTIZADA' : cotizaciones.length ? 'COTIZADA_PARCIAL' : 'SIN_OFERTAS';
    const item = await repo.completarSolicitud(msg.radicado, {
      estado,
      cotizaciones,
      errores,
      ejecucion,
      ahora: reloj(),
    });
    const duracion = Date.now() - t0;
    log.info('cotizacion_completada', { estado, ofertas: cotizaciones.length, duracion_ms: duracion });
    log.metrica('CotizacionesCompletadas', 1, 'Count', { Estado: estado });
    log.metrica('DuracionProcesamiento', duracion, 'Milliseconds');

    // 5) Evento de dominio para el backend ECS (sincroniza RDS) y notificaciones.
    await publicar(item, log, traza);
  }

  async function publicar(item, log, traza) {
    await eventos.publicar({
      tipo: 'CotizacionCompletada',
      id: item.radicado, // id estable: los consumidores deduplican por radicado
      detalle: {
        radicado: item.radicado,
        estado: item.estado,
        ramo: item.ramo,
        ofertas: item.cotizaciones?.length ?? 0,
        propietario: item.propietario,
        traceparent: traza?.traceparent, // ECS continúa la misma traza
      },
    });
    await repo.marcarEventoPublicado(item.radicado);
    log.info('evento_publicado', { tipo: 'CotizacionCompletada', bus: 'nexoseguros-cotizaciones' });
  }

  // Reintentos con backoff exponencial y jitter. Solo errores transitorios
  // (timeout, 429, 5xx); un 4xx de negocio no se reintenta.
  async function cotizarConReintentos(aseguradora, solicitud, log) {
    for (let n = 0; ; n++) {
      const t0 = Date.now();
      const control = new AbortController();
      const temporizador = setTimeout(() => control.abort(), op.timeoutAseguradoraMs);
      try {
        const oferta = await aseguradora.cotizar(solicitud, { signal: control.signal });
        log.metrica('LatenciaAseguradora', Date.now() - t0, 'Milliseconds', { Aseguradora: aseguradora.codigo });
        return oferta;
      } catch (err) {
        const transitorio = err instanceof ErrorTransitorio || err.name === 'AbortError';
        log.warn('fallo_aseguradora', {
          aseguradora: aseguradora.codigo,
          intento_llamada: n + 1,
          transitorio,
          detalle: err.message,
        });
        log.metrica('ErroresAseguradora', 1, 'Count', { Aseguradora: aseguradora.codigo });
        if (!transitorio) throw err;
        if (n >= op.reintentosPorAseguradora) throw new ErrorTransitorio(`${aseguradora.codigo}: agotó reintentos`, err);
        const espera = op.backoffBaseMs * 3 ** n * (0.5 + aleatorio()); // full jitter acotado
        await esperar(espera);
      } finally {
        clearTimeout(temporizador);
      }
    }
  }
}

let handlerAws;
export const handler = async (event, context) => {
  if (!handlerAws) {
    const { crearAdaptadoresProcesador } = await import('./lib/aws.mjs');
    handlerAws = crearHandlerProcesador({
      ...(await crearAdaptadoresProcesador()),
      ambiente: process.env.AMBIENTE,
      version: process.env.AWS_LAMBDA_FUNCTION_VERSION,
    });
  }
  return handlerAws(event, context);
};
