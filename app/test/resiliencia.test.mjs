// Archivo: app/test/resiliencia.test.mjs
// Casos de borde de resiliencia, concurrencia y contrato HTTP de las Lambdas.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearHandlerApi } from '../src/api-cotizaciones.mjs';
import { crearHandlerProcesador, ErrorTransitorio } from '../src/procesador-cotizaciones.mjs';
import { crearRepoMemoria, crearColaMemoria, crearBusMemoria } from '../src/lib/memoria.mjs';
import { huella, validarIdempotencyKey } from '../src/lib/validacion.mjs';
import { crearLogger } from '../src/lib/logger.mjs';

const silencio = () => {};
const CLAVE = '6f1c2a4e-8b7d-4c1e-9a2b-3c4d5e6f7a8b';
const soat = {
  ramo: 'soat',
  tomador: { tipoDocumento: 'CC', numeroDocumento: '1012345678' },
  riesgo: { placa: 'ABC123' },
  autorizacionDatos: true,
};
const post = (cuerpo, { clave = CLAVE, sub = 'u1', bruto, base64 = false } = {}) => ({
  routeKey: 'POST /v2/cotizaciones',
  headers: { 'Idempotency-Key': clave },
  body: base64 ? Buffer.from(JSON.stringify(cuerpo)).toString('base64') : (bruto ?? JSON.stringify(cuerpo)),
  isBase64Encoded: base64,
  requestContext: { authorizer: { jwt: { claims: { sub } } } },
});
const ok = async () => ({ prima: 100 });

function montar({ aseguradoras = [{ codigo: 'A', cotizar: ok }], eventos, opciones, reloj, esperar } = {}) {
  const repo = crearRepoMemoria();
  const cola = crearColaMemoria();
  const bus = eventos ?? crearBusMemoria();
  const api = crearHandlerApi({ repo, cola, salidaLog: silencio });
  const proc = crearHandlerProcesador({
    repo, aseguradoras, eventos: bus, salidaLog: silencio, opciones, reloj,
    esperar: esperar ?? (async () => {}),
  });
  return { repo, cola, bus, api, proc };
}

// ---------- Contrato HTTP de la API ----------
test('API: cuerpo mayor a 10 KB responde 413 (protección ante abuso)', async () => {
  const { api } = montar();
  const r = await api(post(null, { bruto: JSON.stringify({ ...soat, relleno: 'x'.repeat(11_000) }) }));
  assert.equal(r.statusCode, 413);
});

test('API: acepta cuerpo en base64 (API Gateway lo envía así para binarios)', async () => {
  const { api } = montar();
  assert.equal((await api(post(soat, { base64: true }))).statusCode, 202);
});

test('API: la cabecera Idempotency-Key se lee sin importar mayúsculas', async () => {
  const { api } = montar();
  const r = await api(post(soat));
  assert.equal(r.statusCode, 202);
});

test('API: la misma Idempotency-Key de dos usuarios distintos genera dos radicados', async () => {
  const { api, cola } = montar();
  const a = JSON.parse((await api(post(soat, { sub: 'u1' }))).body).radicado;
  const b = JSON.parse((await api(post(soat, { sub: 'u2' }))).body).radicado;
  assert.notEqual(a, b);
  assert.equal(cola.visibles.length, 2);
});

test('API: radicado con formato inválido en GET responde 400 y ruta desconocida 404', async () => {
  const { api } = montar();
  const claims = { requestContext: { authorizer: { jwt: { claims: { sub: 'u1' } } } } };
  assert.equal((await api({ ...claims, routeKey: 'GET /v2/cotizaciones/{radicado}', pathParameters: { radicado: '../../etc' } })).statusCode, 400);
  assert.equal((await api({ ...claims, routeKey: 'DELETE /v2/cotizaciones' })).statusCode, 404);
});

test('API: las respuestas no se cachean (cache-control: no-store)', async () => {
  const { api } = montar();
  assert.equal((await api(post(soat))).headers['cache-control'], 'no-store');
});

test('API: un error interno no filtra detalles al cliente', async () => {
  const repo = crearRepoMemoria();
  repo.registrarSolicitud = async () => {
    throw new Error('ProvisionedThroughputExceeded tabla nexoseguros-dev-cotizaciones');
  };
  const api = crearHandlerApi({ repo, cola: crearColaMemoria(), salidaLog: silencio });
  const r = await api(post(soat));
  assert.equal(r.statusCode, 500);
  assert.ok(!r.body.includes('nexoseguros-dev'));
});

// ---------- Idempotencia y concurrencia del procesador ----------
test('Concurrencia: dos ejecuciones simultáneas del mismo radicado -> solo una cotiza', async () => {
  let llamadas = 0;
  const lenta = { codigo: 'A', cotizar: async () => { llamadas++; await new Promise((r) => setTimeout(r, 20)); return { prima: 1 }; } };
  const { api, cola, proc } = montar({ aseguradoras: [lenta] });
  await api(post(soat));
  const [m] = cola.recibirLote(1);
  const [r1, r2] = await Promise.all([proc({ Records: [m] }), proc({ Records: [{ ...m, messageId: 'copia' }] })]);
  assert.equal(llamadas, 1);
  // la ejecución que encontró el bloqueo devuelve su mensaje a la cola
  assert.equal(r1.batchItemFailures.length + r2.batchItemFailures.length, 1);
});

test('Lease vencido: si una ejecución murió, otra retoma el radicado', async () => {
  let ahora = new Date('2026-12-01T10:00:00Z');
  const { api, cola, proc, repo } = montar({ reloj: () => ahora });
  const { radicado } = JSON.parse((await api(post(soat))).body);
  // Simula una ejecución que tomó el radicado y se cayó sin terminar
  await repo.tomarSolicitud(radicado, { ahora, leaseMs: 60_000, ejecucion: 'muerta' });
  ahora = new Date('2026-12-01T10:02:00Z'); // 2 minutos después: lease vencido
  const lote = cola.recibirLote(1);
  const r = await proc({ Records: lote });
  assert.deepEqual(r.batchItemFailures, []);
  assert.equal((await repo.obtenerSolicitud(radicado)).estado, 'COTIZADA');
});

test('Lease vigente: con la toma activa de otra ejecución el mensaje se reintenta luego', async () => {
  const ahora = new Date('2026-12-01T10:00:00Z');
  const { api, cola, proc, repo } = montar({ reloj: () => ahora });
  const { radicado } = JSON.parse((await api(post(soat))).body);
  await repo.tomarSolicitud(radicado, { ahora, leaseMs: 60_000, ejecucion: 'otra' });
  const r = await proc({ Records: cola.recibirLote(1) });
  assert.equal(r.batchItemFailures.length, 1);
});

test('Evento: si PutEvents falla, el reintento republica sin volver a cotizar', async () => {
  let fallar = true;
  let cotizaciones = 0;
  const publicados = [];
  const eventos = { publicar: async (e) => { if (fallar) { fallar = false; throw new ErrorTransitorio('PutEvents 500'); } publicados.push(e); } };
  const { api, cola, proc, repo } = montar({ eventos, aseguradoras: [{ codigo: 'A', cotizar: async () => (cotizaciones++, { prima: 1 }) }] });
  const { radicado } = JSON.parse((await api(post(soat))).body);
  let lote = cola.recibirLote(1);
  cola.confirmar(lote, await proc({ Records: lote }));
  assert.equal(cola.visibles.length, 1); // volvió a la cola
  lote = cola.recibirLote(1);
  cola.confirmar(lote, await proc({ Records: lote }));
  assert.equal(cotizaciones, 1);
  assert.equal(publicados.length, 1);
  assert.equal((await repo.obtenerSolicitud(radicado)).eventoPublicado, true);
});

// ---------- Reintentos, backoff y timeouts ----------
test('Backoff: esperas de 200 ms y 600 ms (jitter centrado) antes de rendirse', async () => {
  const esperas = [];
  const caida = { codigo: 'A', cotizar: async () => { throw new ErrorTransitorio('503'); } };
  const repo = crearRepoMemoria();
  const cola = crearColaMemoria();
  const api = crearHandlerApi({ repo, cola, salidaLog: silencio });
  const proc = crearHandlerProcesador({ repo, aseguradoras: [caida], eventos: crearBusMemoria(), salidaLog: silencio, aleatorio: () => 0.5, esperar: async (ms) => esperas.push(ms) });
  await api(post(soat));
  await proc({ Records: cola.recibirLote(1) });
  assert.deepEqual(esperas, [200, 600]);
});

test('Timeout: una aseguradora que no responde se aborta y cuenta como transitoria', async () => {
  let intentos = 0;
  const colgada = {
    codigo: 'LENTA',
    cotizar: (_s, { signal }) =>
      new Promise((_r, rechazar) => {
        intentos++;
        signal.addEventListener('abort', () => rechazar(Object.assign(new Error('abortada'), { name: 'AbortError' })));
      }),
  };
  const { api, cola, proc, repo } = montar({ aseguradoras: [colgada, { codigo: 'B', cotizar: ok }], opciones: { timeoutAseguradoraMs: 30 } });
  const { radicado } = JSON.parse((await api(post(soat))).body);
  await proc({ Records: cola.recibirLote(1) });
  const item = await repo.obtenerSolicitud(radicado);
  assert.equal(intentos, 3); // 1 + 2 reintentos
  assert.equal(item.estado, 'COTIZADA_PARCIAL');
  assert.equal(item.errores[0].transitorio, true);
});

test('Errores 4xx de negocio no se reintentan (una sola llamada)', async () => {
  let n = 0;
  const rechazo = { codigo: 'A', cotizar: async () => { n++; throw new Error('HTTP 422'); } };
  const { api, cola, proc, repo } = montar({ aseguradoras: [rechazo] });
  const { radicado } = JSON.parse((await api(post(soat))).body);
  await proc({ Records: cola.recibirLote(1) });
  assert.equal(n, 1);
  assert.equal((await repo.obtenerSolicitud(radicado)).estado, 'SIN_OFERTAS');
});

test('Lote: un mensaje con falla no impide confirmar los demás del mismo lote', async () => {
  const aseguradoras = [{ codigo: 'A', cotizar: async (s) => { if (s.riesgo.placa === 'MAL') throw new ErrorTransitorio('503'); return { prima: 1 }; } }];
  const { api, cola, proc } = montar({ aseguradoras });
  for (const [i, placa] of ['OK1', 'MAL', 'OK2'].entries()) {
    await api(post({ ...soat, riesgo: { placa } }, { clave: CLAVE.replace(/.$/, String(i)) }));
  }
  const lote = cola.recibirLote(5);
  const r = await proc({ Records: lote });
  assert.equal(lote.length, 3);
  assert.equal(r.batchItemFailures.length, 1);
});

// ---------- Utilidades ----------
test('Huella: el orden de las propiedades del JSON no cambia la huella', () => {
  assert.equal(huella({ a: 1, b: { c: 2, d: 3 } }), huella({ b: { d: 3, c: 2 }, a: 1 }));
  assert.notEqual(huella({ a: 1 }), huella({ a: 2 }));
});

test('Idempotency-Key: solo se aceptan UUID', () => {
  assert.ok(validarIdempotencyKey(CLAVE));
  for (const malo of ['', '123', 'drop table', undefined, `${CLAVE}x`]) assert.ok(!validarIdempotencyKey(malo));
});

test('EMF: la métrica cumple el formato que CloudWatch convierte en métrica', () => {
  const lineas = [];
  crearLogger({ ambiente: 'dev' }, (l) => lineas.push(l)).metrica('CotizacionesRecibidas', 1, 'Count', { Ramo: 'soat' });
  const m = JSON.parse(lineas[0]);
  const def = m._aws.CloudWatchMetrics[0];
  assert.equal(def.Namespace, 'NexoSeguros/Cotizaciones');
  assert.deepEqual(def.Dimensions, [['Ambiente', 'Ramo']]);
  assert.equal(m[def.Metrics[0].Name], 1);
  assert.equal(m.Ambiente, 'dev');
});

test('Logs: no se registra el documento del tomador (datos personales)', async () => {
  const lineas = [];
  const repo = crearRepoMemoria();
  const cola = crearColaMemoria();
  const api = crearHandlerApi({ repo, cola, salidaLog: (l) => lineas.push(l) });
  await api(post(soat));
  const proc = crearHandlerProcesador({ repo, aseguradoras: [{ codigo: 'A', cotizar: ok }], eventos: crearBusMemoria(), salidaLog: (l) => lineas.push(l), esperar: async () => {} });
  await proc({ Records: cola.recibirLote(1) });
  assert.ok(lineas.length > 5);
  assert.ok(lineas.every((l) => !l.includes('1012345678')));
});
