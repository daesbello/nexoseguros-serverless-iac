// Archivo: localstack/despliegue-canary.mjs
// Despliegue CANARY de una Lambda moviendo pesos del alias "live":
//   10 % -> 50 % -> 100 % del tráfico hacia la versión nueva.
// En cada paso envía tráfico sintético al alias, separa los resultados por
// versión ejecutada (ExecutedVersion) y compara la versión nueva (canary) con
// la estable (baseline) que atiende el resto del tráfico en el mismo momento.
//
// Criterios de rollback (cualquiera revierte al 100 % la versión estable):
//   1. Tasa de error del canary > umbral (por defecto 2 %): status >= 500 o FunctionError.
//   2. p95 de latencia del canary > max(1,5 x p95 estable, p95 estable + 150 ms).
//   3. Menos de N muestras del canary tras 3 rondas (no hay evidencia suficiente).
//
// En AWS real este papel lo cumple CodeDeploy (LambdaCanary10Percent5Minutes +
// alarmas, ver infra/modules/serverless/despliegue.tf); este script reproduce la
// misma lógica para el ambiente de staging en LocalStack y deja un reporte.
//
// Uso: node despliegue-canary.mjs --funcion nexoseguros-dev-api-cotizaciones --etiqueta v2
// Código de salida: 0 promovido | 2 rollback | 1 error de ejecución.

import { writeFileSync, mkdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import {
  LambdaClient,
  GetAliasCommand,
  UpdateAliasCommand,
  CreateAliasCommand,
  DeleteAliasCommand,
  ListVersionsByFunctionCommand,
  InvokeCommand,
} from '@aws-sdk/client-lambda';

// ---------------- Parámetros ----------------
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith('--') ? [...acc, [a.slice(2), arr[i + 1]?.startsWith('--') || arr[i + 1] === undefined ? 'true' : arr[i + 1]]] : acc), []),
);
const cfg = {
  funcion: args.funcion ?? 'nexoseguros-dev-api-cotizaciones',
  alias: args.alias ?? 'live',
  pasos: (args.pasos ?? '10,50,100').split(',').map(Number),
  peticionesPorPaso: Number(args.peticiones ?? 40),
  umbralError: Number(args['umbral-error'] ?? 0.02),
  factorP95: Number(args['factor-p95'] ?? 1.5),
  margenP95Ms: Number(args['margen-p95'] ?? 150),
  minMuestras: Number(args['min-muestras'] ?? 5),
  calentamiento: Number(args.calentamiento ?? 4),
  etiqueta: args.etiqueta ?? new Date().toISOString().replace(/[:.]/g, '-'),
  endpoint: args.endpoint ?? process.env.AWS_ENDPOINT_URL ?? 'http://localhost:4566',
};
const emulador = /localhost|127\.0\.0\.1|localstack/.test(cfg.endpoint);
const lambda = new LambdaClient(
  emulador
    ? { region: 'us-east-1', endpoint: cfg.endpoint, credentials: { accessKeyId: 'test', secretAccessKey: 'test' } }
    : {},
);

const salida = [];
const log = (...a) => {
  const l = a.join(' ');
  console.log(l);
  salida.push(l);
};

// ---------------- Alias ----------------
async function fijarAlias(estable, pesos) {
  const RoutingConfig = { AdditionalVersionWeights: pesos };
  try {
    await lambda.send(new UpdateAliasCommand({ FunctionName: cfg.funcion, Name: cfg.alias, FunctionVersion: estable, RoutingConfig }));
  } catch (e) {
    if (!emulador) throw e;
    // LocalStack 4.4 falla en UpdateAlias con RoutingConfig: se recrea el alias
    // (en AWS real UpdateAlias cambia los pesos de forma atómica).
    await lambda.send(new DeleteAliasCommand({ FunctionName: cfg.funcion, Name: cfg.alias }));
    await lambda.send(new CreateAliasCommand({ FunctionName: cfg.funcion, Name: cfg.alias, FunctionVersion: estable, RoutingConfig }));
  }
}

// ---------------- Tráfico sintético ----------------
const radicados = [];
function eventoSintetico(i) {
  const claims = { sub: 'canary-sintetico' };
  if (i % 5 < 3 || radicados.length === 0) {
    return {
      version: '2.0',
      routeKey: 'POST /v2/cotizaciones',
      headers: { 'idempotency-key': randomUUID(), traceparent: `00-${randomUUID().replace(/-/g, '')}-${randomUUID().replace(/-/g, '').slice(0, 16)}-01` },
      body: JSON.stringify({
        ramo: 'soat',
        tomador: { tipoDocumento: 'CC', numeroDocumento: '1000000001' },
        riesgo: { placa: `CAN${i}`, clase: 'automovil', modelo: 2023, sintetico: true },
        autorizacionDatos: true,
      }),
      requestContext: { authorizer: { jwt: { claims } } },
    };
  }
  return {
    version: '2.0',
    routeKey: 'GET /v2/cotizaciones/{radicado}',
    pathParameters: { radicado: radicados[i % radicados.length] },
    requestContext: { authorizer: { jwt: { claims } } },
  };
}

async function invocar(i) {
  const t0 = performance.now();
  try {
    const r = await lambda.send(
      new InvokeCommand({ FunctionName: cfg.funcion, Qualifier: cfg.alias, Payload: Buffer.from(JSON.stringify(eventoSintetico(i))) }),
    );
    const ms = performance.now() - t0;
    const cuerpo = JSON.parse(Buffer.from(r.Payload ?? []).toString() || '{}');
    const status = r.FunctionError ? 500 : (cuerpo.statusCode ?? 200);
    if (status === 202) radicados.push(JSON.parse(cuerpo.body).radicado);
    return { version: r.ExecutedVersion, ms, error: status >= 500 };
  } catch {
    return { version: 'desconocida', ms: performance.now() - t0, error: true };
  }
}

async function enviarTrafico(n, acumulado, desde) {
  const lote = 4; // concurrencia del generador
  for (let i = 0; i < n; i += lote) {
    const r = await Promise.all(Array.from({ length: Math.min(lote, n - i) }, (_, k) => invocar(desde + i + k)));
    for (const x of r) (acumulado[x.version] ??= []).push(x);
  }
  return desde + n;
}

const percentil = (xs, p) => {
  if (!xs.length) return NaN;
  const o = [...xs].sort((a, b) => a - b);
  return o[Math.min(o.length - 1, Math.ceil((p / 100) * o.length) - 1)];
};
const resumen = (muestras = []) => ({
  n: muestras.length,
  errores: muestras.filter((m) => m.error).length,
  tasaError: muestras.length ? muestras.filter((m) => m.error).length / muestras.length : 0,
  p50: percentil(muestras.map((m) => m.ms), 50),
  p95: percentil(muestras.map((m) => m.ms), 95),
  p99: percentil(muestras.map((m) => m.ms), 99),
});
const f = (x) => (Number.isFinite(x) ? x.toFixed(0).padStart(5) : '    -');

// ---------------- Flujo principal ----------------
const alias = await lambda.send(new GetAliasCommand({ FunctionName: cfg.funcion, Name: cfg.alias }));
const estable = alias.FunctionVersion;
const versiones = (await lambda.send(new ListVersionsByFunctionCommand({ FunctionName: cfg.funcion }))).Versions.map((v) => v.Version).filter((v) => v !== '$LATEST');
const candidata = args.version ?? versiones.map(Number).sort((a, b) => a - b).pop().toString();

log(`DESPLIEGUE CANARY | ${cfg.funcion}:${cfg.alias} | estable v${estable} -> candidata v${candidata} | ${emulador ? 'LocalStack (staging)' : 'AWS'}`);
log(`Criterios: error canary <= ${(cfg.umbralError * 100).toFixed(0)} %; p95 canary <= max(${cfg.factorP95} x p95 estable, p95 estable + ${cfg.margenP95Ms} ms); >= ${cfg.minMuestras} muestras`);
const reporte = { ...cfg, estable, candidata, inicio: new Date().toISOString(), pasos: [], resultado: null };

if (candidata === estable) {
  log('No hay versión nueva publicada: nada que desplegar.');
  reporte.resultado = 'SIN_CAMBIOS';
} else {
  // Calentamiento: se invoca la versión candidata directamente (sin pasar por el
  // alias y sin contar en las métricas) para que el criterio de latencia compare
  // entornos calientes con calientes. Sin esto, el cold start de la versión nueva
  // puede disparar un rollback por p95 aunque el código esté sano (hallazgo del
  // pipeline en GitHub Actions).
  if (cfg.calentamiento > 0 && cfg.peticionesPorPaso > 0) {
    await Promise.all(Array.from({ length: cfg.calentamiento }, (_, k) =>
      lambda.send(new InvokeCommand({ FunctionName: cfg.funcion, Qualifier: candidata, Payload: Buffer.from(JSON.stringify(eventoSintetico(1000 + k * 5 + 3))) })).catch(() => {})));
    log(`Calentamiento: ${cfg.calentamiento} invocaciones directas a v${candidata} (no cuentan en las métricas)`);
  }
  let n = 0;
  let baseline = [];
  let fallo = null;
  log('Paso | peso | v.estable n  err  p95 ms | v.canary n  err  p95 ms  p99 ms | decisión');
  for (const peso of cfg.pasos) {
    if (peso < 100) await fijarAlias(estable, { [candidata]: peso / 100 });
    else await fijarAlias(candidata, {});
    const muestras = {};
    n = await enviarTrafico(cfg.peticionesPorPaso, muestras, n);
    for (let extra = 0; extra < 3 && (muestras[candidata]?.length ?? 0) < cfg.minMuestras; extra++) {
      n = await enviarTrafico(cfg.peticionesPorPaso / 2, muestras, n);
    }
    baseline = baseline.concat(muestras[estable] ?? []);
    const e = resumen(baseline); // la referencia acumula todo el tráfico estable observado
    const c = resumen(muestras[candidata]);
    const limiteP95 = Math.max(e.p95 * cfg.factorP95, e.p95 + cfg.margenP95Ms);
    if (c.n < cfg.minMuestras) fallo = `muestras insuficientes del canary (${c.n})`;
    else if (c.tasaError > cfg.umbralError) fallo = `tasa de error del canary ${(c.tasaError * 100).toFixed(1)} % > ${(cfg.umbralError * 100).toFixed(0)} %`;
    else if (e.n >= cfg.minMuestras && c.p95 > limiteP95) fallo = `p95 del canary ${c.p95.toFixed(0)} ms > ${limiteP95.toFixed(0)} ms`;
    const decision = fallo ? `ROLLBACK: ${fallo}` : peso < 100 ? 'OK, avanza' : 'OK, promovida';
    log(`${String(reporte.pasos.length + 1).padStart(4)} | ${String(peso).padStart(3)} % | ${String(e.n).padStart(10)} ${String(e.errores).padStart(4)} ${f(e.p95)}   | ${String(c.n).padStart(9)} ${String(c.errores).padStart(4)} ${f(c.p95)}   ${f(c.p99)} | ${decision}`);
    reporte.pasos.push({ peso, estable: e, canary: c, limiteP95, decision });
    if (fallo) break;
  }
  if (fallo) {
    await fijarAlias(estable, {});
    log(`ROLLBACK COMPLETADO: ${cfg.alias} vuelve al 100 % en v${estable}. Motivo: ${fallo}`);
    reporte.resultado = 'ROLLBACK';
    reporte.motivo = fallo;
  } else {
    log(`PROMOCIÓN COMPLETADA: ${cfg.alias} atiende el 100 % con v${candidata}`);
    reporte.resultado = 'PROMOVIDA';
  }
}
const final = await lambda.send(new GetAliasCommand({ FunctionName: cfg.funcion, Name: cfg.alias }));
log(`Estado final del alias: v${final.FunctionVersion} ${JSON.stringify(final.RoutingConfig?.AdditionalVersionWeights ?? {})}`);
reporte.fin = new Date().toISOString();
reporte.aliasFinal = final.FunctionVersion;

const dir = new URL('../evidencias/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL(`canary-${cfg.etiqueta}.txt`, dir), salida.join('\n') + '\n');
writeFileSync(new URL(`canary-${cfg.etiqueta}.json`, dir), JSON.stringify(reporte, null, 2));
process.exit(reporte.resultado === 'ROLLBACK' ? 2 : 0);
