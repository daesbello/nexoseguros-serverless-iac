// Archivo: localstack/prueba-carga.mjs
// Prueba de carga contra el alias "live" desplegado en LocalStack. Mide los SLI
// definidos en la Entrega 3 con percentiles reales (p50/p95/p99):
//   SLI-1 Disponibilidad de la API  = peticiones sin 5xx / total
//   SLI-2 Latencia de radicación     = p95/p99 de POST (cliente -> Lambda -> respuesta)
//   SLI-3 Tiempo de cotización       = radicación -> estado final en DynamoDB (asíncrono)
// y los compara con los SLO. Los valores absolutos de un emulador en un portátil
// NO representan a AWS (cold starts de contenedores, Docker en WSL); lo que se
// valida es el método de medición y el cálculo del presupuesto de error.

import { writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';

const conf = { region: 'us-east-1', endpoint: 'http://localhost:4566', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } };
const lambda = new LambdaClient(conf);
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient(conf));
const out = JSON.parse(execSync('terraform output -json', { cwd: new URL('../infra/environments/localstack/', import.meta.url) }).toString());
const FUNCION = out.lambda_api.value;
const TABLA = out.tabla.value;
const TOTAL = Number(process.argv[2] ?? 300);
const CONCURRENCIA = Number(process.argv[3] ?? 4);
const ESCENARIO = process.argv[4] ?? 'nominal';
const SLO = { disponibilidad: 0.999, latenciaP95: 300, latenciaP99: 1000, cotizacionP95: 60_000 };

const pct = (xs, p) => {
  const o = [...xs].sort((a, b) => a - b);
  return o.length ? o[Math.min(o.length - 1, Math.ceil((p / 100) * o.length) - 1)] : NaN;
};
const lineas = [];
const log = (l = '') => {
  console.log(l);
  lineas.push(l);
};

const resultados = [];
const radicados = [];
async function peticion(i) {
  const esPost = i % 4 !== 3 || radicados.length === 0;
  const evento = esPost
    ? {
        version: '2.0',
        routeKey: 'POST /v2/cotizaciones',
        headers: { 'idempotency-key': randomUUID() },
        body: JSON.stringify({ ramo: i % 2 ? 'soat' : 'hogar', tomador: { tipoDocumento: 'CC', numeroDocumento: '1000000002' }, riesgo: { placa: `CRG${i}` }, autorizacionDatos: true }),
        requestContext: { authorizer: { jwt: { claims: { sub: 'carga-sintetica' } } } },
      }
    : { version: '2.0', routeKey: 'GET /v2/cotizaciones/{radicado}', pathParameters: { radicado: radicados[i % radicados.length].radicado }, requestContext: { authorizer: { jwt: { claims: { sub: 'carga-sintetica' } } } } };
  const t0 = performance.now();
  let status = 500;
  try {
    const r = await lambda.send(new InvokeCommand({ FunctionName: FUNCION, Qualifier: 'live', Payload: Buffer.from(JSON.stringify(evento)) }));
    const cuerpo = JSON.parse(Buffer.from(r.Payload).toString());
    status = r.FunctionError ? 500 : cuerpo.statusCode;
    if (status === 202) radicados.push({ radicado: JSON.parse(cuerpo.body).radicado, t: Date.now() });
  } catch (e) {
    // TooManyRequestsException = rechazo por concurrencia reservada (protección
    // ante abuso, se ve como 429). No es una falla del servicio, se reporta aparte.
    status = e.name === 'TooManyRequestsException' ? 429 : 500;
  }
  resultados.push({ tipo: esPost ? 'POST' : 'GET', ms: performance.now() - t0, status });
}

log(`PRUEBA DE CARGA EN LOCALSTACK (${ESCENARIO}) | ${FUNCION}:live | ${TOTAL} peticiones, concurrencia ${CONCURRENCIA} (concurrencia reservada de la Lambda: 5)`);
const t0 = Date.now();
// Calentamiento: no se mide (equivale a la concurrencia aprovisionada en prod)
await Promise.all(Array.from({ length: CONCURRENCIA }, (_, k) => peticion(-1 - k)));
resultados.length = 0;
let siguiente = 0;
await Promise.all(
  Array.from({ length: CONCURRENCIA }, async () => {
    while (siguiente < TOTAL) await peticion(siguiente++);
  }),
);
const duracion = (Date.now() - t0) / 1000;

// SLI-3: tiempo hasta estado final para una muestra de radicados de la carga
const finales = ['COTIZADA', 'COTIZADA_PARCIAL', 'SIN_OFERTAS', 'FALLIDA'];
const muestra = radicados.slice(-40);
const tiempos = [];
const limite = Date.now() + 240_000;
const pendientes = new Set(muestra.map((m) => m.radicado));
while (pendientes.size && Date.now() < limite) {
  for (const m of muestra) {
    if (!pendientes.has(m.radicado)) continue;
    const { Item } = await ddb.send(new GetCommand({ TableName: TABLA, Key: { pk: `SOL#${m.radicado}` } }));
    if (Item && finales.includes(Item.estado)) {
      tiempos.push(Date.parse(Item.actualizado) - m.t);
      pendientes.delete(m.radicado);
    }
  }
  await new Promise((r) => setTimeout(r, 1000));
}

const atendidas = resultados.filter((r) => r.status !== 429);
const posts = atendidas.filter((r) => r.tipo === 'POST').map((r) => r.ms);
const todos = atendidas.map((r) => r.ms);
const errores = resultados.filter((r) => r.status >= 500).length;
const limitadas = resultados.filter((r) => r.status === 429).length;
const disponibilidad = 1 - errores / resultados.length;
const presupuesto = 1 - SLO.disponibilidad;
const consumo = errores / resultados.length / presupuesto;

log(`Duración: ${duracion.toFixed(1)} s | rendimiento ${(resultados.length / duracion).toFixed(1)} peticiones/s`);
log('');
log('Métrica                                   p50 ms   p95 ms   p99 ms   máx ms      n');
const fila = (n, xs) => log(`${n.padEnd(40)} ${[50, 95, 99].map((p) => pct(xs, p).toFixed(0).padStart(7)).join('  ')}  ${Math.max(...xs).toFixed(0).padStart(7)}  ${String(xs.length).padStart(5)}`);
fila('Latencia API (todas)', todos);
fila('Latencia de radicación (POST)', posts);
fila('Latencia de consulta (GET)', atendidas.filter((r) => r.tipo === 'GET').map((r) => r.ms));
fila('Tiempo de cotización (asíncrono)', tiempos);
log('');
log('SLI                                  Medido        SLO           Resultado');
const verif = (n, med, slo, ok) => log(`${n.padEnd(36)} ${med.padEnd(13)} ${slo.padEnd(13)} ${ok ? 'CUMPLE' : 'NO CUMPLE'}`);
verif('Disponibilidad de la API', `${(disponibilidad * 100).toFixed(2)} %`, '>= 99,9 %', disponibilidad >= SLO.disponibilidad);
verif('Latencia de radicación p95', `${pct(posts, 95).toFixed(0)} ms`, `< ${SLO.latenciaP95} ms`, pct(posts, 95) < SLO.latenciaP95);
verif('Latencia de radicación p99', `${pct(posts, 99).toFixed(0)} ms`, `< ${SLO.latenciaP99} ms`, pct(posts, 99) < SLO.latenciaP99);
verif('Tiempo de cotización p95', `${(pct(tiempos, 95) / 1000).toFixed(1)} s`, '< 60 s', pct(tiempos, 95) < SLO.cotizacionP95);
log(`Peticiones rechazadas por concurrencia reservada (429): ${limitadas} (${((limitadas / resultados.length) * 100).toFixed(1)} %)`);
log(`Presupuesto de error consumido en la prueba: ${(consumo * 100).toFixed(0)} % (errores ${errores} de ${resultados.length})`);
log(`Cotizaciones de la muestra sin estado final: ${pendientes.size}`);

writeFileSync(new URL(`../evidencias/12-prueba-carga-${ESCENARIO}.txt`, import.meta.url), lineas.join('\n') + '\n');
writeFileSync(
  new URL(`../evidencias/12-prueba-carga-${ESCENARIO}.json`, import.meta.url),
  JSON.stringify({ escenario: ESCENARIO, concurrencia: CONCURRENCIA, total: resultados.length, errores, limitadas, disponibilidad, duracion, latencias: { todos: [50, 95, 99].map((p) => pct(todos, p)), post: [50, 95, 99].map((p) => pct(posts, p)), cotizacion: [50, 95, 99].map((p) => pct(tiempos, p)) } }, null, 2),
);
