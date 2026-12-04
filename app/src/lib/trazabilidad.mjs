// Archivo: app/src/lib/trazabilidad.mjs
// Propagación de contexto de traza con el estándar W3C Trace Context
// (cabecera "traceparent": versión-traceId-spanId-flags). El mismo trace_id viaja
// del portal a la API, de la API a SQS, del procesador a EventBridge y de ahí al
// backend ECS, de modo que una sola consulta reconstruye toda la transacción
// (complementa a AWS X-Ray, que no cruza SQS -> EventBridge -> ECS de forma nativa).

import { randomBytes } from 'node:crypto';

const FORMATO = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;
const hex = (n) => randomBytes(n).toString('hex');

export function parsear(traceparent) {
  const m = FORMATO.exec(String(traceparent ?? '').trim().toLowerCase());
  if (!m || /^0+$/.test(m[1]) || /^0+$/.test(m[2])) return null;
  return { traceId: m[1], spanPadre: m[2], flags: m[3] };
}

// Continúa la traza recibida (nuevo span hijo) o inicia una nueva.
export function continuar(traceparent) {
  const padre = parsear(traceparent);
  const traceId = padre?.traceId ?? hex(16);
  const spanId = hex(8);
  return {
    traceId,
    spanId,
    spanPadre: padre?.spanPadre ?? null,
    traceparent: `00-${traceId}-${spanId}-${padre?.flags ?? '01'}`,
  };
}
