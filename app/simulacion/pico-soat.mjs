// Archivo: app/simulacion/pico-soat.mjs
// Prueba de carga simulada (tiempo discreto de 0,1 s) del comportamiento ante picos:
// llegadas a la API -> cola SQS -> procesador con maximum_concurrency, lotes de 5 y
// 1,8 s por lote. Compara el tope elegido (15) con uno menor (5) y verifica que las
// aseguradoras no superen 50 rps (sostenido en 10 s ni ráfaga en 1 s).
import { writeFileSync } from 'node:fs';

function simular({ concurrencia, lote = 5, duracionLote = 1.8, perfil, segundos, dt = 0.1 }) {
  let cola = 0, maxCola = 0, maxEdad = 0, procesados = 0, acumulado = 0;
  const pendientes = []; // instantes de llegada (FIFO) para medir antigüedad
  const ocupados = []; // instante de fin de cada ejecución en curso
  const llamadas = []; // [instante, n] llamadas a cada aseguradora (1 por mensaje)
  const serie = [];
  let maxRafaga = 0, maxSostenido = 0;
  const pasos = Math.round(segundos / dt);
  for (let k = 0; k < pasos; k++) {
    const t = k * dt;
    acumulado += perfil(t) * dt; // llegadas fraccionarias acumuladas
    const nuevas = Math.floor(acumulado + 1e-9);
    acumulado -= nuevas;
    cola += nuevas;
    for (let i = 0; i < nuevas; i++) pendientes.push(t);
    for (let i = ocupados.length - 1; i >= 0; i--) if (ocupados[i] <= t + 1e-9) ocupados.splice(i, 1);
    while (ocupados.length < concurrencia && cola > 0) {
      const n = Math.min(lote, cola);
      cola -= n;
      pendientes.splice(0, n);
      procesados += n;
      llamadas.push([t, n]);
      ocupados.push(t + duracionLote);
    }
    // ráfaga = llamadas en la última ventana de 1 s; sostenido = promedio en 10 s
    while (llamadas.length && llamadas[0][0] < t - 10) llamadas.shift();
    const enVentana = (w) => llamadas.filter(([ti]) => ti > t - w).reduce((x, [, n]) => x + n, 0);
    maxRafaga = Math.max(maxRafaga, enVentana(1));
    if (t >= 10) maxSostenido = Math.max(maxSostenido, enVentana(10) / 10);
    maxCola = Math.max(maxCola, cola);
    const edad = pendientes.length ? t - pendientes[0] : 0;
    maxEdad = Math.max(maxEdad, edad);
    if (k % Math.round(60 / dt) === Math.round(60 / dt) - 1) {
      serie.push({ minuto: Math.round((t + dt) / 60), llegadas_s: perfil(t), en_cola: cola, edad_mas_antiguo_s: Math.round(edad), ejecuciones: ocupados.length });
    }
  }
  const drenado = serie.find((x, i) => x.minuto > 20 && x.en_cola === 0 && serie[i - 1].en_cola > 0);
  return { concurrencia, procesados, maxCola, maxEdad, maxRafaga, maxSostenido: Math.round(maxSostenido * 10) / 10, serie, drenado };
}

// Perfil: 10 min de base (8/s), 10 min de pico SOAT (60/s), 10 min de bajada (8/s)
const perfil = (t) => (t >= 600 && t < 1200 ? 60 : 8);
const elegido = simular({ concurrencia: 15, perfil, segundos: 1800 });
const corto = simular({ concurrencia: 5, perfil, segundos: 1800 });

const lineas = [];
const p = (...a) => { const l = a.join(' '); console.log(l); lineas.push(l); };
p('PRUEBA DE PICO SIMULADA - campaña SOAT (base 8/s, pico 60/s durante 10 min)');
p('Capacidad teórica con tope 15: 15 x 5 / 1,8 s = 41,7 msg/s | tope 5: 13,9 msg/s');
p('');
p('Minuto | llegadas/s | en cola (tope 15) | antigüedad máx. s | en cola (tope 5)');
elegido.serie.forEach((s, i) => {
  if (i % 3 === 2 || (i >= 9 && i <= 21)) {
    p(`${String(s.minuto).padStart(6)} | ${String(s.llegadas_s).padStart(10)} | ${String(s.en_cola).padStart(17)} | ${String(s.edad_mas_antiguo_s).padStart(17)} | ${String(corto.serie[i].en_cola).padStart(16)}`);
  }
});
p('');
for (const r of [elegido, corto]) {
  p(`Tope ${String(r.concurrencia).padStart(2)}: máx. en cola ${r.maxCola} | espera máx. ${(r.maxEdad / 60).toFixed(1)} min | por aseguradora: sostenido (10 s) ${r.maxSostenido} rps, ráfaga (1 s) ${r.maxRafaga} | procesados ${r.procesados} | cola vacía en el minuto ${r.drenado?.minuto ?? 'no se vacía en la ventana'}`);
}
const checks = [
  ['Ninguna solicitud se pierde (todas procesadas con tope 15)', elegido.procesados === 8 * 1200 + 60 * 600],
  ['Ritmo sostenido por aseguradora <= 50 rps (límite contractual supuesto)', elegido.maxSostenido <= 50],
  ['Ráfaga máxima en 1 s por aseguradora <= 50 llamadas', elegido.maxRafaga <= 50],
  ['La cola se vacía después del pico con tope 15', Boolean(elegido.drenado)],
  ['Espera máxima < 10 min (SLO en pico)', elegido.maxEdad < 600],
];
p('');
checks.forEach(([c, ok]) => p(`${ok ? 'OK   ' : 'FALLA'} ${c}`));
writeFileSync(new URL('../../evidencias/08-pico-soat.txt', import.meta.url), lineas.join('\n') + '\n');
if (checks.some(([, ok]) => !ok)) process.exit(1);
