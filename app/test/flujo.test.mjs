// Archivo: app/test/flujo.test.mjs
// Pruebas unitarias e de integración local con el runner nativo de Node.js
// (node --test). No requieren cuenta AWS: usan los adaptadores en memoria.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crearHandlerApi } from '../src/api-cotizaciones.mjs';
import { crearHandlerProcesador, ErrorTransitorio } from '../src/procesador-cotizaciones.mjs';
import { crearRepoMemoria, crearColaMemoria, crearBusMemoria } from '../src/lib/memoria.mjs';
import { validarSolicitud } from '../src/lib/validacion.mjs';

const silencio = () => {};
const CLAVE = '6f1c2a4e-8b7d-4c1e-9a2b-3c4d5e6f7a8b';
const solicitud = {
  ramo: 'soat',
  tomador: { tipoDocumento: 'CC', numeroDocumento: '1012345678' },
  riesgo: { placa: 'ABC123', clase: 'automovil', modelo: 2022 },
  autorizacionDatos: true,
};
const evento = (cuerpo, clave = CLAVE, sub = 'usuario-1') => ({
  routeKey: 'POST /v2/cotizaciones',
  headers: { 'idempotency-key': clave },
  body: JSON.stringify(cuerpo),
  requestContext: { authorizer: { jwt: { claims: { sub } } } },
});
const aseguradora = (codigo, comportamiento) => ({ codigo, cotizar: comportamiento });
const ok = (prima) => async () => ({ prima, deducible: 0, moneda: 'COP', vigenciaDias: 365 });

function entorno({ aseguradoras = [aseguradora('andina', ok(100)), aseguradora('pacifico', ok(120))] } = {}) {
  const repo = crearRepoMemoria();
  const cola = crearColaMemoria({ maxReceiveCount: 3 });
  const bus = crearBusMemoria();
  const api = crearHandlerApi({ repo, cola, salidaLog: silencio });
  const proc = crearHandlerProcesador({ repo, aseguradoras, eventos: bus, esperar: async () => {}, salidaLog: silencio });
  const drenar = async () => {
    while (cola.visibles.length) {
      const lote = cola.recibirLote(5);
      cola.confirmar(lote, await proc({ Records: lote }));
    }
  };
  return { repo, cola, bus, api, proc, drenar };
}

test('validación: rechaza solicitud sin autorización de datos (Ley 1581)', () => {
  const errores = validarSolicitud({ ...solicitud, autorizacionDatos: false });
  assert.ok(errores.some((e) => e.includes('Ley 1581')));
});

test('API: sin claims JWT responde 401', async () => {
  const { api } = entorno();
  const r = await api({ ...evento(solicitud), requestContext: {} });
  assert.equal(r.statusCode, 401);
});

test('API: sin Idempotency-Key responde 400', async () => {
  const { api } = entorno();
  const r = await api({ ...evento(solicitud), headers: {} });
  assert.equal(r.statusCode, 400);
});

test('API: POST válido responde 202 y encola un único mensaje', async () => {
  const { api, cola } = entorno();
  const r = await api(evento(solicitud));
  assert.equal(r.statusCode, 202);
  assert.match(JSON.parse(r.body).radicado, /^COT-\d{8}-[0-9A-F]{8}$/);
  assert.equal(cola.visibles.length, 1);
});

test('Idempotencia API: mismo cuerpo y misma clave devuelve el mismo radicado sin reencolar', async () => {
  const { api, cola } = entorno();
  const a = JSON.parse((await api(evento(solicitud))).body);
  const r2 = await api(evento(solicitud));
  assert.equal(r2.headers['Idempotent-Replayed'], 'true');
  assert.equal(JSON.parse(r2.body).radicado, a.radicado);
  assert.equal(cola.visibles.length, 1);
});

test('Idempotencia API: misma clave con otro cuerpo responde 422', async () => {
  const { api } = entorno();
  await api(evento(solicitud));
  const r = await api(evento({ ...solicitud, ramo: 'hogar' }));
  assert.equal(r.statusCode, 422);
});

test('Idempotencia API: si falló el encolado, el reintento del cliente lo reencola', async () => {
  const { repo, cola } = entorno();
  let fallar = true;
  const colaInestable = {
    enviar: async (m) => {
      if (fallar) throw new Error('SQS no disponible');
      return cola.enviar(m);
    },
  };
  const api = crearHandlerApi({ repo, cola: colaInestable, salidaLog: silencio });
  assert.equal((await api(evento(solicitud))).statusCode, 500);
  fallar = false;
  const r = await api(evento(solicitud));
  assert.equal(r.statusCode, 202);
  assert.equal(cola.visibles.length, 1);
});

test('Procesador: flujo completo deja la solicitud COTIZADA y publica un evento', async () => {
  const { api, bus, drenar, repo } = entorno();
  const { radicado } = JSON.parse((await api(evento(solicitud))).body);
  await drenar();
  const item = await repo.obtenerSolicitud(radicado);
  assert.equal(item.estado, 'COTIZADA');
  assert.equal(item.cotizaciones.length, 2);
  assert.equal(bus.publicados.length, 1);
});

test('Idempotencia procesador: una entrega duplicada de SQS no repite el trabajo', async () => {
  let llamadas = 0;
  const contar = aseguradora('andina', async () => (llamadas++, { prima: 1 }));
  const { api, cola, bus, drenar } = entorno({ aseguradoras: [contar] });
  await api(evento(solicitud));
  cola.duplicar(cola.visibles[0].messageId);
  await drenar();
  assert.equal(llamadas, 1);
  assert.equal(bus.publicados.length, 1);
});

test('Reintentos: falla transitoria se recupera dentro de la misma invocación', async () => {
  let n = 0;
  const inestable = aseguradora('pacifico', async () => {
    if (++n <= 2) throw new ErrorTransitorio('HTTP 503');
    return { prima: 99 };
  });
  const { api, drenar, repo } = entorno({ aseguradoras: [inestable] });
  const { radicado } = JSON.parse((await api(evento(solicitud))).body);
  await drenar();
  assert.equal(n, 3);
  assert.equal((await repo.obtenerSolicitud(radicado)).estado, 'COTIZADA');
});

test('Errores: tras 3 recepciones fallidas el mensaje va a la DLQ y el estado queda FALLIDA', async () => {
  const caida = aseguradora('caribe', async () => {
    throw new ErrorTransitorio('timeout');
  });
  const { api, cola, drenar, repo } = entorno({ aseguradoras: [caida] });
  const { radicado } = JSON.parse((await api(evento(solicitud))).body);
  await drenar();
  assert.equal(cola.dlq.length, 1);
  assert.equal(cola.dlq[0].recepciones, 3);
  assert.equal((await repo.obtenerSolicitud(radicado)).estado, 'FALLIDA');
});

test('Errores: rechazo de negocio de una aseguradora deja COTIZADA_PARCIAL sin reintentar', async () => {
  const rechazo = aseguradora('caribe', async () => {
    throw new Error('HTTP 422 riesgo no asegurable');
  });
  const { api, cola, drenar, repo } = entorno({ aseguradoras: [aseguradora('andina', ok(100)), rechazo] });
  const { radicado } = JSON.parse((await api(evento(solicitud))).body);
  await drenar();
  assert.equal((await repo.obtenerSolicitud(radicado)).estado, 'COTIZADA_PARCIAL');
  assert.equal(cola.dlq.length, 0);
});

test('Lote parcial: solo el mensaje fallido se reporta en batchItemFailures', async () => {
  const { proc } = entorno();
  const r = await proc({
    Records: [
      { messageId: 'm1', body: JSON.stringify({ radicado: 'COT-20261201-00000000' }), attributes: {} },
      { messageId: 'm2', body: '{json roto', attributes: {} },
    ],
  });
  // m1 no existe (ack), m2 malformado (ack): ninguno se reintenta inútilmente
  assert.deepEqual(r.batchItemFailures, []);
});

test('Seguridad: un usuario no puede consultar el radicado de otro (404)', async () => {
  const { api } = entorno();
  const { radicado } = JSON.parse((await api(evento(solicitud))).body);
  const r = await api({
    routeKey: 'GET /v2/cotizaciones/{radicado}',
    pathParameters: { radicado },
    requestContext: { authorizer: { jwt: { claims: { sub: 'otro-usuario' } } } },
  });
  assert.equal(r.statusCode, 404);
});

test('Logs: cada línea es JSON con correlation_id', async () => {
  const lineas = [];
  const repo = crearRepoMemoria();
  const api = crearHandlerApi({ repo, cola: crearColaMemoria(), salidaLog: (l) => lineas.push(l) });
  await api(evento(solicitud));
  const objetos = lineas.map((l) => JSON.parse(l));
  assert.ok(objetos.some((o) => o.evento === 'cotizacion_recibida' && o.correlation_id?.startsWith('COT-')));
});
