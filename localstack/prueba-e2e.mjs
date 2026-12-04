// Archivo: localstack/prueba-e2e.mjs
// Prueba de integración de extremo a extremo contra LocalStack. A diferencia de
// la simulación en memoria, aquí corre el código REAL de las Lambdas (incluido
// lib/aws.mjs con el AWS SDK v3) dentro de contenedores Lambda, sobre DynamoDB,
// SQS, EventBridge, Secrets Manager y CloudWatch Logs emulados, desplegados con
// "terraform apply". Lo único simulado es API Gateway + Cognito: el evento que
// recibe la Lambda API se construye con el mismo formato (payload 2.0 + claims JWT).

import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { LambdaClient, InvokeCommand } from '@aws-sdk/client-lambda';
import { SQSClient, ReceiveMessageCommand, SendMessageCommand, PurgeQueueCommand } from '@aws-sdk/client-sqs';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, GetCommand } from '@aws-sdk/lib-dynamodb';
import { CloudWatchLogsClient, FilterLogEventsCommand } from '@aws-sdk/client-cloudwatch-logs';

const conf = { region: 'us-east-1', endpoint: 'http://localhost:4566', credentials: { accessKeyId: 'test', secretAccessKey: 'test' } };
const lambda = new LambdaClient(conf);
const sqs = new SQSClient(conf);
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient(conf));
const logs = new CloudWatchLogsClient(conf);

const out = JSON.parse(
  execSync('terraform output -json', { cwd: new URL('../infra/environments/localstack/', import.meta.url) }).toString(),
);
const v = (k) => out[k].value;
const salida = [];
const log = (...a) => {
  const l = a.join(' ');
  console.log(l);
  salida.push(l);
};
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const resumen = [];
const anotar = (n, escenario, esperado, obtenido) =>
  resumen.push({ n, escenario, esperado: String(esperado), obtenido: String(obtenido), ok: String(esperado) === String(obtenido) ? 'OK' : 'FALLA' });

async function invocarApi(evento) {
  const r = await lambda.send(new InvokeCommand({ FunctionName: v('lambda_api'), Qualifier: 'live', Payload: Buffer.from(JSON.stringify(evento)) }));
  return JSON.parse(Buffer.from(r.Payload).toString());
}
const post = (cuerpo, clave, sub = 'cliente-001') =>
  invocarApi({
    version: '2.0',
    routeKey: 'POST /v2/cotizaciones',
    headers: { 'idempotency-key': clave, 'content-type': 'application/json' },
    body: JSON.stringify(cuerpo),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: { sub }, scopes: ['https://api.nexoseguros.co/cotizaciones.escribir'] } } },
  });
const get = (radicado, sub = 'cliente-001') =>
  invocarApi({
    version: '2.0',
    routeKey: 'GET /v2/cotizaciones/{radicado}',
    pathParameters: { radicado },
    requestContext: { authorizer: { jwt: { claims: { sub } } } },
  });
async function estadoFinal(radicado, finales, maxSeg) {
  for (let i = 0; i < maxSeg; i += 2) {
    const { Item } = await ddb.send(new GetCommand({ TableName: v('tabla'), Key: { pk: `SOL#${radicado}` }, ConsistentRead: true }));
    if (Item && finales.includes(Item.estado)) return { item: Item, segundos: i };
    await esperar(2000);
  }
  const { Item } = await ddb.send(new GetCommand({ TableName: v('tabla'), Key: { pk: `SOL#${radicado}` } }));
  return { item: Item, segundos: maxSeg };
}

const EJECUCION = String(Date.now() % 1e9).padStart(9, '0'); // fijo por corrida: la clave se repite de verdad
const K = (n) => `5d1e8c2a-7b3f-4a6c-9e0d-${EJECUCION}${String(n).padStart(3, '0')}`;
const soat = {
  ramo: 'soat',
  tomador: { tipoDocumento: 'CC', numeroDocumento: '1012345678' },
  riesgo: { placa: `LOC${Date.now() % 1000}`, clase: 'automovil', modelo: 2022 },
  autorizacionDatos: true,
};

log('PRUEBA DE INTEGRACIÓN EN LOCALSTACK - NexoSeguros (Entrega 2)');
log(`Lambda API: ${v('lambda_api')} | Procesador: ${v('lambda_procesador')} | Tabla: ${v('tabla')}`);
// Estado limpio: se vacían las colas de salida para contar solo esta corrida
for (const q of ['cola_sincronizacion_core_url', 'dlq_url']) await sqs.send(new PurgeQueueCommand({ QueueUrl: v(q) }));
await esperar(2000);
const t0 = Date.now();

// 1-3. API: radicación, idempotencia y validación
const r1 = await post(soat, K(1));
const rad1 = JSON.parse(r1.body).radicado;
anotar(1, 'POST SOAT -> 202 (Lambda real en contenedor)', 202, r1.statusCode);
const r2 = await post(soat, K(1));
anotar(2, 'Reintento misma Idempotency-Key -> mismo radicado', rad1, JSON.parse(r2.body).radicado);
anotar(3, 'Misma clave, otro cuerpo -> 422', 422, (await post({ ...soat, ramo: 'hogar' }, K(1))).statusCode);
anotar(4, 'Sin autorización de datos -> 400', 400, (await post({ ...soat, autorizacionDatos: false }, K(4))).statusCode);

// 5-6. Arrendamiento (rechazo de CARIBE) y caída total (DLQ)
const rad6 = JSON.parse((await post({ ...soat, ramo: 'arrendamiento', riesgo: { canon: 2500000 } }, K(6), 'cliente-002')).body).radicado;
const rad7 = JSON.parse((await post({ ...soat, riesgo: { escenario: 'caida-total' } }, K(7), 'cliente-003')).body).radicado;
log(`Radicados: SOAT=${rad1} ARRENDAMIENTO=${rad6} CAIDA=${rad7}`);

// Procesamiento asíncrono real: SQS -> event source mapping -> Lambda procesador
const f1 = await estadoFinal(rad1, ['COTIZADA', 'COTIZADA_PARCIAL', 'SIN_OFERTAS'], 120);
anotar(5, 'SOAT procesado vía SQS (PACIFICO 503 x2) -> COTIZADA', 'COTIZADA', f1.item?.estado);
anotar(6, 'Ofertas guardadas en DynamoDB', 3, f1.item?.cotizaciones?.length);
const f6 = await estadoFinal(rad6, ['COTIZADA', 'COTIZADA_PARCIAL', 'SIN_OFERTAS'], 120);
anotar(7, 'Arrendamiento con 422 de CARIBE -> COTIZADA_PARCIAL', 'COTIZADA_PARCIAL', f6.item?.estado);

// 8. Evento de dominio entregado por EventBridge a la cola que consume ECS
const eventos = [];
// Se lee hasta encontrar los eventos de ESTA corrida (puede haber otros, p. ej. del tráfico sintético del canary)
const esPropio = (e) => e['detail-type'] === 'CotizacionCompletada' && [rad1, rad6].includes(e.detail?.radicado);
for (let i = 0; i < 15 && eventos.filter(esPropio).length < 2; i++) {
  const m = await sqs.send(new ReceiveMessageCommand({ QueueUrl: v('cola_sincronizacion_core_url'), MaxNumberOfMessages: 10, WaitTimeSeconds: 5 }));
  for (const x of m.Messages ?? []) eventos.push(JSON.parse(x.Body));
}
const propios = eventos.filter((e) => e['detail-type'] === 'CotizacionCompletada' && [rad1, rad6].includes(e.detail.radicado));
anotar(8, 'EventBridge -> cola sincronizacion-core: eventos de esta corrida', 2, propios.length);
if (propios[0]) log('Ejemplo de evento entregado:', JSON.stringify({ source: propios[0].source, 'detail-type': propios[0]['detail-type'], detail: propios[0].detail }));

// 9. Entrega duplicada: se reinyecta el mismo mensaje en la cola
await sqs.send(new SendMessageCommand({ QueueUrl: v('cola_cotizaciones_url'), MessageBody: JSON.stringify({ radicado: rad1, ramo: 'soat', solicitud: soat, version: 1 }) }));
await esperar(15000);

// 10. Caída total: 3 recepciones (visibility 30 s) y DLQ
const f7 = await estadoFinal(rad7, ['FALLIDA'], 180);
let dlq = 0;
// SQS mueve el mensaje a la DLQ en el intento de recepción que superaría maxReceiveCount
// (cuando vence el último visibility timeout de 30 s), por eso se espera hasta 2 min.
for (let i = 0; i < 24 && dlq === 0; i++) {
  const m = await sqs.send(new ReceiveMessageCommand({ QueueUrl: v('dlq_url'), MaxNumberOfMessages: 10, WaitTimeSeconds: 5, VisibilityTimeout: 1 }));
  dlq = (m.Messages ?? []).filter((x) => JSON.parse(x.Body).radicado === rad7).length;
}
anotar(10, 'Caída total -> estado FALLIDA', 'FALLIDA', f7.item?.estado);
anotar(11, 'Mensajes en la DLQ real de SQS', 1, dlq);

// 12-13. Consultas
const g1 = await get(rad1);
anotar(12, 'GET propio -> 200', 200, g1.statusCode);
anotar(13, 'GET de radicado ajeno -> 404', 404, (await get(rad6, 'cliente-001')).statusCode);

// Logs reales en CloudWatch Logs (LocalStack). El filterPattern del emulador no es
// exacto, así que se traen todos los eventos y se filtra por correlation_id en el cliente.
const grupo = `/aws/lambda/${v('lambda_procesador')}`;
const todos = [];
let token;
do {
  const r = await logs.send(new FilterLogEventsCommand({ logGroupName: grupo, nextToken: token }));
  todos.push(...(r.events ?? []));
  token = r.nextToken;
} while (token);
const lineas = todos
  .map((e) => e.message.trim())
  .filter((m) => m.startsWith('{"timestamp"'))
  .filter((m) => JSON.parse(m).correlation_id === rad1);
const eventosDe = (nombre) => lineas.filter((l) => JSON.parse(l).evento === nombre).length;
anotar(9, 'Mensaje duplicado -> duplicado_descartado (sin recotizar)', 'descartados=1 completadas=1', `descartados=${eventosDe('duplicado_descartado')} completadas=${eventosDe('cotizacion_completada')}`);
anotar(14, 'Logs JSON del radicado en CloudWatch Logs (reintentos visibles)', true, eventosDe('fallo_aseguradora') === 2 && lineas.length >= 5);

resumen.sort((a, b) => a.n - b.n);
log(`Duración total: ${Math.round((Date.now() - t0) / 1000)} s | SOAT cotizado en ~${f1.segundos} s`);
console.table(resumen);
salida.push(
  ...resumen.map((r) => `${String(r.n).padStart(2)} | ${r.escenario.padEnd(58)} | esperado=${r.esperado.padEnd(18)} | obtenido=${r.obtenido.padEnd(18)} | ${r.ok}`),
);
salida.push('', `Logs JSON del procesador para ${rad1} (CloudWatch Logs en LocalStack):`, ...lineas.slice(0, 12));
writeFileSync(new URL('../evidencias/06-localstack-e2e.txt', import.meta.url), salida.join('\n') + '\n');
writeFileSync(new URL('../evidencias/06-localstack-resumen.json', import.meta.url), JSON.stringify({ resumen, rad1, rad6, rad7 }, null, 2));
if (resumen.some((r) => r.ok !== 'OK')) process.exit(1);
