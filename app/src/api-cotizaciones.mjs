// Archivo: app/src/api-cotizaciones.mjs
// Lambda detrás de Amazon API Gateway (HTTP API, payload 2.0).
//   POST /v2/cotizaciones            -> valida, registra (idempotente) y encola. Responde 202.
//   GET  /v2/cotizaciones/{radicado} -> consulta el estado del trámite del propio usuario.
// Las dependencias (repositorio, cola, reloj) se inyectan: en AWS se usan los
// adaptadores de aws.mjs y en pruebas locales los de memoria.mjs.

import { randomBytes } from 'node:crypto';
import { crearLogger } from './lib/logger.mjs';
import {
  validarSolicitud,
  validarIdempotencyKey,
  huella,
  TAMANO_MAXIMO_BYTES,
} from './lib/validacion.mjs';
import { continuar } from './lib/trazabilidad.mjs';

const GRUPO_ASESORES = 'asesores';

export function generarRadicado(fecha = new Date()) {
  const dia = fecha.toISOString().slice(0, 10).replaceAll('-', '');
  return `COT-${dia}-${randomBytes(4).toString('hex').toUpperCase()}`;
}

export function crearHandlerApi({
  repo,
  cola,
  ambiente = 'local',
  reloj = () => new Date(),
  nuevoRadicado = generarRadicado,
  salidaLog,
  version = '$LATEST',
  // Solo para pruebas de despliegue: fracción de peticiones que fallan a propósito
  // para demostrar que el canary detecta la regresión y hace rollback. En prod es 0
  // (Terraform lo valida).
  tasaFalloInyectada = 0,
  aleatorio = Math.random,
}) {
  return async function handler(event, context = {}) {
    const traza = continuar(header(event, 'traceparent'));
    const log = crearLogger(
      { ambiente, funcion: 'api-cotizaciones', version, request_id: context.awsRequestId, trace_id: traza.traceId, span_id: traza.spanId },
      salidaLog,
    );
    const inicio = Date.now();
    try {
      if (tasaFalloInyectada > 0 && aleatorio() < tasaFalloInyectada) {
        throw new Error('Falla inyectada (prueba de despliegue canary)');
      }
      // Defensa en profundidad: API Gateway ya validó el JWT (Cognito), pero la
      // función vuelve a exigir la identidad antes de tocar datos.
      const claims = event.requestContext?.authorizer?.jwt?.claims;
      if (!claims?.sub) return responder(401, { error: 'No autenticado' });

      const ruta = event.routeKey;
      let resp;
      if (ruta === 'POST /v2/cotizaciones') resp = await crear(event, claims, log, traza);
      else if (ruta === 'GET /v2/cotizaciones/{radicado}') resp = await consultar(event, claims, log);
      else resp = responder(404, { error: 'Ruta no encontrada' });

      log.info('peticion_atendida', { ruta, status: resp.statusCode, duracion_ms: Date.now() - inicio });
      resp.headers.traceparent = traza.traceparent; // el cliente puede citar la traza en soporte
      return resp;
    } catch (err) {
      // Error inesperado: se registra con detalle, pero al cliente solo se le
      // entrega un mensaje genérico (no se filtran trazas ni nombres internos).
      log.error('error_no_controlado', { mensaje: err.message, tipo: err.name });
      log.metrica('ErroresApi');
      return responder(500, { error: 'Error interno. Reintente con la misma Idempotency-Key.' });
    }
  };

  async function crear(event, claims, log, traza) {
    const clave = header(event, 'idempotency-key');
    if (!validarIdempotencyKey(clave)) {
      return responder(400, { error: 'Encabezado Idempotency-Key (UUID) obligatorio' });
    }
    const bruto = event.isBase64Encoded
      ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
      : (event.body ?? '');
    if (Buffer.byteLength(bruto) > TAMANO_MAXIMO_BYTES) {
      return responder(413, { error: 'Solicitud demasiado grande' });
    }
    let cuerpo;
    try {
      cuerpo = JSON.parse(bruto);
    } catch {
      return responder(400, { error: 'JSON inválido' });
    }
    const errores = validarSolicitud(cuerpo);
    if (errores.length) {
      log.warn('solicitud_rechazada', { motivo: 'validacion', errores });
      return responder(400, { error: 'Solicitud inválida', detalles: errores });
    }

    const ahora = reloj();
    const radicado = nuevoRadicado(ahora);
    const hash = huella(cuerpo);
    const registro = await repo.registrarSolicitud({
      claveIdem: `IDEM#${claims.sub}#${clave}`,
      huella: hash,
      radicado,
      propietario: claims.sub,
      solicitud: cuerpo,
      ahora,
    });

    if (!registro.creada) {
      const previa = registro.existente;
      if (previa.huella !== hash) {
        // Misma clave con otro contenido: no se procesa (evita mezclar trámites)
        log.warn('idempotency_key_reutilizada', { radicado_previo: previa.radicado });
        return responder(422, { error: 'Idempotency-Key ya usada con otro contenido' });
      }
      const rlog = log.hijo({ correlation_id: previa.radicado });
      // Reintento legítimo. Si el primer intento guardó la solicitud pero falló
      // al encolar, se vuelve a encolar (el procesador es idempotente).
      if (!previa.encolado) await encolar(previa.radicado, previa.solicitud ?? cuerpo, rlog, traza);
      rlog.info('respuesta_idempotente', { reencolada: !previa.encolado });
      return responder(202, cuerpoAceptado(previa.radicado), { 'Idempotent-Replayed': 'true' });
    }

    const rlog = log.hijo({ correlation_id: radicado });
    await encolar(radicado, cuerpo, rlog, traza);
    rlog.info('cotizacion_recibida', { ramo: cuerpo.ramo });
    rlog.metrica('CotizacionesRecibidas', 1, 'Count', { Ramo: cuerpo.ramo });
    return responder(202, cuerpoAceptado(radicado));
  }

  async function encolar(radicado, solicitud, log, traza) {
    await cola.enviar({ radicado, ramo: solicitud.ramo, solicitud, version: 1, traceparent: traza.traceparent });
    await repo.marcarEncolado(radicado);
    log.info('mensaje_encolado', { cola: 'cotizaciones' });
  }

  async function consultar(event, claims, log) {
    const radicado = event.pathParameters?.radicado ?? '';
    if (!/^COT-\d{8}-[0-9A-F]{8}$/.test(radicado)) return responder(400, { error: 'Radicado inválido' });
    const item = await repo.obtenerSolicitud(radicado);
    const grupos = String(claims['cognito:groups'] ?? '');
    const esAsesor = grupos.split(/[\s,\[\]]+/).includes(GRUPO_ASESORES);
    // Un cliente solo ve sus radicados. Se responde 404 (no 403) para no
    // revelar qué radicados existen (evita enumeración).
    if (!item || (item.propietario !== claims.sub && !esAsesor)) {
      log.info('consulta_sin_resultado', { radicado });
      return responder(404, { error: 'Radicado no encontrado' });
    }
    return responder(200, {
      radicado,
      estado: item.estado,
      ramo: item.ramo,
      cotizaciones: item.cotizaciones ?? [],
      aseguradorasSinRespuesta: item.errores ?? [],
      actualizado: item.actualizado,
    });
  }
}

function cuerpoAceptado(radicado) {
  return {
    radicado,
    estado: 'RECIBIDA',
    mensaje: 'Solicitud radicada. La cotización se procesa en segundo plano.',
    consulta: `/v2/cotizaciones/${radicado}`,
  };
}

function header(event, nombre) {
  const h = event.headers ?? {};
  return h[nombre] ?? h[nombre.toLowerCase()] ?? Object.entries(h).find(([k]) => k.toLowerCase() === nombre)?.[1];
}

function responder(statusCode, cuerpo, extra = {}) {
  return {
    statusCode,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra },
    body: JSON.stringify(cuerpo),
  };
}

// Punto de entrada en AWS Lambda: crea los adaptadores reales una sola vez por
// entorno de ejecución (fuera del handler) para reutilizar conexiones.
let handlerAws;
export const handler = async (event, context) => {
  if (!handlerAws) {
    const { crearAdaptadoresApi } = await import('./lib/aws.mjs');
    handlerAws = crearHandlerApi({
      ...(await crearAdaptadoresApi()),
      ambiente: process.env.AMBIENTE,
      version: process.env.AWS_LAMBDA_FUNCTION_VERSION,
      tasaFalloInyectada: Number(process.env.INYECCION_FALLOS_TASA ?? 0),
    });
  }
  return handlerAws(event, context);
};
