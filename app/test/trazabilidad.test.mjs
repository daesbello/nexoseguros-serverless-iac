// Archivo: app/test/trazabilidad.test.mjs
// Trazabilidad W3C de extremo a extremo e inyección de fallos para el canary.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearHandlerApi } from '../src/api-cotizaciones.mjs';
import { crearHandlerProcesador } from '../src/procesador-cotizaciones.mjs';
import { crearRepoMemoria, crearColaMemoria, crearBusMemoria } from '../src/lib/memoria.mjs';
import { continuar, parsear } from '../src/lib/trazabilidad.mjs';

const soat = { ramo: 'soat', tomador: { tipoDocumento: 'CC', numeroDocumento: '1012345678' }, riesgo: { placa: 'ABC123' }, autorizacionDatos: true };
const PADRE = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const post = (headers = {}) => ({
  routeKey: 'POST /v2/cotizaciones',
  headers: { 'idempotency-key': '6f1c2a4e-8b7d-4c1e-9a2b-3c4d5e6f7a8b', ...headers },
  body: JSON.stringify(soat),
  requestContext: { authorizer: { jwt: { claims: { sub: 'u1' } } } },
});

test('traceparent: formato W3C válido y rechazo de valores inválidos', () => {
  assert.equal(parsear(PADRE).traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  for (const malo of ['', 'basura', '00-' + '0'.repeat(32) + '-00f067aa0ba902b7-01', undefined]) assert.equal(parsear(malo), null);
  const nueva = continuar(undefined);
  assert.match(nueva.traceparent, /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/);
});

test('traceparent: la API continúa la traza del portal con un span nuevo', () => {
  const hijo = continuar(PADRE);
  assert.equal(hijo.traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  assert.notEqual(hijo.spanId, '00f067aa0ba902b7');
  assert.equal(hijo.spanPadre, '00f067aa0ba902b7');
});

test('Trazabilidad e2e: el mismo trace_id aparece en API, mensaje SQS, procesador y evento', async () => {
  const lineas = [];
  const salidaLog = (l) => lineas.push(JSON.parse(l));
  const repo = crearRepoMemoria();
  const cola = crearColaMemoria();
  const bus = crearBusMemoria();
  const api = crearHandlerApi({ repo, cola, salidaLog });
  const resp = await api(post({ traceparent: PADRE }));
  assert.equal(parsear(resp.headers.traceparent).traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  assert.equal(parsear(JSON.parse(cola.visibles[0].body).traceparent).traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  const proc = crearHandlerProcesador({ repo, aseguradoras: [{ codigo: 'A', cotizar: async () => ({ prima: 1 }) }], eventos: bus, salidaLog, esperar: async () => {} });
  await proc({ Records: cola.recibirLote(1) });
  assert.equal(parsear(bus.publicados[0].detalle.traceparent).traceId, '4bf92f3577b34da6a3ce929d0e0e4736');
  const conTraza = lineas.filter((l) => l.trace_id === '4bf92f3577b34da6a3ce929d0e0e4736');
  assert.ok(conTraza.some((l) => l.funcion === 'api-cotizaciones'));
  assert.ok(conTraza.some((l) => l.funcion === 'procesador-cotizaciones' && l.evento === 'cotizacion_completada'));
});

test('Inyección de fallos: con tasa 1 la API responde 500 y lo registra; con tasa 0 nunca', async () => {
  const lineas = [];
  const conFalla = crearHandlerApi({ repo: crearRepoMemoria(), cola: crearColaMemoria(), salidaLog: (l) => lineas.push(l), tasaFalloInyectada: 1, version: '7' });
  assert.equal((await conFalla(post())).statusCode, 500);
  assert.ok(lineas.some((l) => l.includes('Falla inyectada') && l.includes('"version":"7"')));
  const sana = crearHandlerApi({ repo: crearRepoMemoria(), cola: crearColaMemoria(), salidaLog: () => {}, tasaFalloInyectada: 0 });
  assert.equal((await sana(post())).statusCode, 202);
});

test('Inyección de fallos: respeta la fracción configurada (30 %)', async () => {
  let n = 0;
  const secuencia = () => [0.1, 0.5, 0.9, 0.2, 0.8, 0.95, 0.4, 0.6, 0.25, 0.7][n++ % 10];
  const api = crearHandlerApi({ repo: crearRepoMemoria(), cola: crearColaMemoria(), salidaLog: () => {}, tasaFalloInyectada: 0.3, aleatorio: secuencia });
  let fallas = 0;
  for (let i = 0; i < 10; i++) if ((await api({ ...post(), headers: { 'idempotency-key': `6f1c2a4e-8b7d-4c1e-9a2b-3c4d5e6f7a${String(i).padStart(2, '0')}` } })).statusCode === 500) fallas++;
  assert.equal(fallas, 3);
});
