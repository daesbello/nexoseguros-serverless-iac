// Archivo: app/simulacion/simular-flujo.mjs
// Simulación local de extremo a extremo del flujo serverless (sin cuenta AWS):
// API Gateway -> Lambda API -> DynamoDB + SQS -> Lambda procesador -> EventBridge.
// Ejecuta escenarios de éxito, idempotencia, reintentos, DLQ y control de acceso,
// y escribe los logs JSON reales en evidencias/logs-simulacion.jsonl.

import { writeFileSync, mkdirSync } from 'node:fs';
import { crearHandlerApi } from '../src/api-cotizaciones.mjs';
import { crearHandlerProcesador, ErrorTransitorio } from '../src/procesador-cotizaciones.mjs';
import { crearRepoMemoria, crearColaMemoria, crearBusMemoria } from '../src/lib/memoria.mjs';

const lineas = [];
const salidaLog = (l) => lineas.push(l);
const repo = crearRepoMemoria();
const cola = crearColaMemoria({ maxReceiveCount: 3 });
const bus = crearBusMemoria();

// Aseguradoras aliadas simuladas (en AWS: API REST externas vía NAT Gateway)
let fallasPacifico = 2; // devuelve 503 dos veces y luego responde
const aseguradoras = [
  {
    codigo: 'ANDINA',
    async cotizar(s) {
      if (s.riesgo?.escenario === 'caida-total') throw new ErrorTransitorio('HTTP 503');
      return { prima: 412_300, deducible: 0, moneda: 'COP', vigenciaDias: 365 };
    },
  },
  {
    codigo: 'PACIFICO',
    async cotizar(s) {
      if (s.riesgo?.escenario === 'caida-total') throw new ErrorTransitorio('timeout 5000 ms');
      if (fallasPacifico-- > 0) throw new ErrorTransitorio('HTTP 503');
      return { prima: 398_900, deducible: 0, moneda: 'COP', vigenciaDias: 365 };
    },
  },
  {
    codigo: 'CARIBE',
    async cotizar(s) {
      if (s.riesgo?.escenario === 'caida-total') throw new ErrorTransitorio('HTTP 502');
      if (s.ramo === 'arrendamiento') throw new Error('HTTP 422 ramo no habilitado en convenio');
      return { prima: 405_000, deducible: 0, moneda: 'COP', vigenciaDias: 365 };
    },
  },
];

let req = 0;
const ctx = () => ({ awsRequestId: `sim-${String(++req).padStart(3, '0')}` });
const api = crearHandlerApi({ repo, cola, ambiente: 'dev', salidaLog });
const procesador = crearHandlerProcesador({
  repo,
  aseguradoras,
  eventos: bus,
  ambiente: 'dev',
  esperar: async () => {}, // backoff instantáneo en simulación
  salidaLog,
});

const post = (cuerpo, clave, sub = 'cliente-001') =>
  api(
    {
      routeKey: 'POST /v2/cotizaciones',
      headers: { 'idempotency-key': clave },
      body: JSON.stringify(cuerpo),
      requestContext: { authorizer: { jwt: { claims: sub ? { sub } : undefined } } },
    },
    ctx(),
  );
const get = (radicado, sub = 'cliente-001', grupos) =>
  api(
    {
      routeKey: 'GET /v2/cotizaciones/{radicado}',
      pathParameters: { radicado },
      requestContext: { authorizer: { jwt: { claims: { sub, ...(grupos ? { 'cognito:groups': grupos } : {}) } } } },
    },
    ctx(),
  );
// Simula el event source mapping de Lambda sobre SQS (lotes de 5)
async function drenarCola() {
  let lotes = 0;
  while (cola.visibles.length) {
    const lote = cola.recibirLote(5);
    cola.confirmar(lote, await procesador({ Records: lote }, ctx()));
    lotes++;
  }
  return lotes;
}

const soat = {
  ramo: 'soat',
  tomador: { tipoDocumento: 'CC', numeroDocumento: '1012345678' },
  riesgo: { placa: 'ABC123', clase: 'automovil', modelo: 2022 },
  autorizacionDatos: true,
};
const K = (n) => `0b7c9d2e-1a3f-4b5c-8d6e-${String(n).padStart(12, '0')}`;
const resumen = [];
const anotar = (n, escenario, esperado, obtenido) =>
  resumen.push({ n, escenario, esperado, obtenido, ok: String(esperado) === String(obtenido) ? 'OK' : 'FALLA' });

// 1. Flujo feliz con una aseguradora que falla 2 veces (reintento interno)
const r1 = await post(soat, K(1));
const rad1 = JSON.parse(r1.body).radicado;
anotar(1, 'POST válido (SOAT) -> 202 Accepted', 202, r1.statusCode);

// 2. Reintento del cliente con la misma Idempotency-Key
const r2 = await post(soat, K(1));
anotar(2, 'Reintento con misma Idempotency-Key -> mismo radicado', rad1, JSON.parse(r2.body).radicado);

// 3. Misma clave, otro contenido
const r3 = await post({ ...soat, ramo: 'hogar' }, K(1));
anotar(3, 'Misma clave con otro cuerpo -> 422', 422, r3.statusCode);

// 4. Validación (sin autorización Ley 1581)
const r4 = await post({ ...soat, autorizacionDatos: false }, K(4));
anotar(4, 'Sin autorización de datos -> 400', 400, r4.statusCode);

// 5. Sin identidad (defensa en profundidad tras el JWT authorizer)
const r5 = await post(soat, K(5), null);
anotar(5, 'Sin claims JWT -> 401', 401, r5.statusCode);

// 6. Arrendamiento: una aseguradora rechaza por negocio (no se reintenta)
const r6 = await post({ ...soat, ramo: 'arrendamiento', riesgo: { canon: 2_500_000 } }, K(6), 'cliente-002');
const rad6 = JSON.parse(r6.body).radicado;

// 7. Caída total de aseguradoras -> reintentos SQS -> DLQ
const r7 = await post({ ...soat, riesgo: { escenario: 'caida-total' } }, K(7), 'cliente-003');
const rad7 = JSON.parse(r7.body).radicado;

// 8. Entrega duplicada de SQS del primer mensaje
cola.duplicar(cola.visibles[0].messageId);

const lotes = await drenarCola();

const e1 = JSON.parse((await get(rad1)).body);
anotar(6, 'Procesamiento SOAT con 2 fallas 503 de PACIFICO -> COTIZADA', 'COTIZADA', e1.estado);
anotar(7, 'Entrega duplicada de SQS -> eventos publicados para rad1', 1, bus.publicados.filter((e) => e.id === rad1).length);
const e6 = JSON.parse((await get(rad6, 'cliente-002')).body);
anotar(8, 'Arrendamiento con rechazo 422 de CARIBE -> COTIZADA_PARCIAL', 'COTIZADA_PARCIAL', e6.estado);
const e7 = (await repo.obtenerSolicitud(rad7)).estado;
anotar(9, 'Caída total -> 3 recepciones y DLQ, estado FALLIDA', 'FALLIDA', e7);
anotar(10, 'Mensajes en DLQ', 1, cola.dlq.length);
anotar(11, 'Cliente consulta radicado ajeno -> 404', 404, (await get(rad6, 'cliente-001')).statusCode);
anotar(12, 'Asesor (grupo asesores) consulta radicado ajeno -> 200', 200, (await get(rad6, 'asesor-01', '[asesores]')).statusCode);

// Salidas de evidencia
mkdirSync(new URL('../../evidencias/', import.meta.url), { recursive: true });
writeFileSync(new URL('../../evidencias/logs-simulacion.jsonl', import.meta.url), lineas.join('\n') + '\n');

console.log('SIMULACIÓN LOCAL DEL FLUJO SERVERLESS - NexoSeguros (Entrega 2)');
console.log(`Lotes procesados por el procesador: ${lotes} | eventos EventBridge: ${bus.publicados.length} | DLQ: ${cola.dlq.length}`);
console.table(resumen);
console.log('Respuesta GET del radicado SOAT:');
console.log(JSON.stringify(e1, null, 2));
console.log(`Líneas de log JSON generadas: ${lineas.length} (evidencias/logs-simulacion.jsonl)`);
if (resumen.some((r) => r.ok !== 'OK')) process.exit(1);
