// Archivo: app/simulacion/estimar-costos.mjs
// Estimación mensual de costos variables del flujo serverless (us-east-1,
// precios de lista de referencia, sin capa gratuita). Validar en AWS Pricing Calculator.

const P = {
  apiHttpPorMillon: 1.0,
  lambdaPorMillon: 0.2,
  lambdaGbSegundoArm: 0.0000133334,
  sqsPorMillon: 0.4,
  ddbEscrituraPorMillon: 0.625,
  ddbLecturaPorMillon: 0.125,
  ddbGbMes: 0.25,
  eventosPorMillon: 1.0,
  logsGb: 0.5,
  metricaMes: 0.3,
  alarmaMes: 0.1,
  secretoMes: 0.4,
  natGb: 0.045,
  xrayTrazaPorMillon: 5.0,
};

function escenario(nombre, cotizaciones, loteProm) {
  const api = cotizaciones * 4; // 1 POST + 3 GET de seguimiento
  const invApi = api;
  const gbsApi = invApi * 0.12 * 0.25; // 120 ms, 256 MB
  const invProc = cotizaciones / loteProm;
  const gbsProc = invProc * 1.8 * 0.5; // 1,8 s por lote, 512 MB
  const sqsReq = 648_000 + 130_000 + cotizaciones * (1 + 3) + 2 * invProc; // sondeo largo + envío/recepción/borrado
  const wru = cotizaciones * 13;
  const rru = cotizaciones * 2;
  const logsGb = (cotizaciones * 5.4) / 1024 / 1024;
  const natGb = (cotizaciones * 24) / 1024 / 1024;
  const trazas = api * 0.06;
  const filas = [
    ['API Gateway HTTP API', (api / 1e6) * P.apiHttpPorMillon],
    ['Lambda API (arm64, 256 MB)', (invApi / 1e6) * P.lambdaPorMillon + gbsApi * P.lambdaGbSegundoArm],
    ['Lambda procesador (arm64, 512 MB)', (invProc / 1e6) * P.lambdaPorMillon + gbsProc * P.lambdaGbSegundoArm],
    ['Amazon SQS (2 colas + DLQ)', (sqsReq / 1e6) * P.sqsPorMillon],
    ['DynamoDB on-demand + PITR', (wru / 1e6) * P.ddbEscrituraPorMillon + (rru / 1e6) * P.ddbLecturaPorMillon + ((cotizaciones * 3) / 1024 / 1024) * (P.ddbGbMes + 0.2)],
    ['EventBridge (eventos propios)', (cotizaciones / 1e6) * P.eventosPorMillon],
    ['CloudWatch Logs (ingesta)', logsGb * P.logsGb],
    ['CloudWatch métricas EMF (20) y alarmas (7)', 20 * P.metricaMes + 7 * P.alarmaMes],
    ['Secrets Manager (1 secreto)', P.secretoMes],
    ['NAT Gateway (datos hacia aseguradoras)', natGb * P.natGb],
    ['AWS X-Ray (muestreo ~6 %)', (trazas / 1e6) * P.xrayTrazaPorMillon],
  ];
  const total = filas.reduce((s, [, v]) => s + v, 0);
  return { nombre, cotizaciones, filas, total, gbsApi, gbsProc, invProc };
}

const normal = escenario('Mes normal', 60_000, 2);
const pico = escenario('Mes de campaña SOAT', 300_000, 4);
console.log('Concepto'.padEnd(46), 'Normal (USD)'.padStart(13), 'Pico (USD)'.padStart(12));
normal.filas.forEach(([c, v], i) => console.log(c.padEnd(46), v.toFixed(2).padStart(13), pico.filas[i][1].toFixed(2).padStart(12)));
console.log('TOTAL'.padEnd(46), normal.total.toFixed(2).padStart(13), pico.total.toFixed(2).padStart(12));
console.log(`Costo por cotización: normal ${((normal.total / normal.cotizaciones) * 1000).toFixed(3)} USD/1000, pico ${((pico.total / pico.cotizaciones) * 1000).toFixed(3)} USD/1000`);
const fargateTarea = (0.5 * 0.04048 + 1 * 0.004445) * 730;
console.log(`Referencia tradicional: 2 tareas Fargate 0,5 vCPU/1 GB 24x7 = ${(2 * fargateTarea).toFixed(2)} USD/mes (sin contar picos)`);
