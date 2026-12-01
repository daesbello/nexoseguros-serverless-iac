// Archivo: app/src/lib/logger.mjs
// Logger estructurado en JSON (una línea por evento) + métricas en formato
// CloudWatch Embedded Metric Format (EMF). CloudWatch Logs convierte cada
// línea EMF en una métrica personalizada sin llamadas extra a la API.

const SERVICIO = 'nexoseguros-cotizaciones';
const NAMESPACE = 'NexoSeguros/Cotizaciones';

// Se escribe directo a stdout (sin el prefijo de console.log del runtime) para que
// cada línea sea JSON puro: CloudWatch Logs Insights la indexa y EMF la reconoce.
const stdout = (linea) => process.stdout.write(`${linea}\n`);

export function crearLogger(base = {}, salida = stdout) {
  const emitir = (nivel, evento, datos = {}) => {
    salida(
      JSON.stringify({
        timestamp: new Date().toISOString(),
        nivel,
        servicio: SERVICIO,
        ...base, // ambiente, función, request_id...
        evento, // nombre estable del evento: se usa en filtros y consultas
        ...datos,
      }),
    );
  };

  return {
    info: (evento, datos) => emitir('INFO', evento, datos),
    warn: (evento, datos) => emitir('WARN', evento, datos),
    error: (evento, datos) => emitir('ERROR', evento, datos),

    // Logger hijo que hereda el contexto y agrega campos (p. ej. correlation_id)
    hijo: (extra) => crearLogger({ ...base, ...extra }, salida),

    // Métrica personalizada vía EMF. Dimensión fija "Ambiente" (+ opcionales)
    // para no disparar la cardinalidad (y el costo) de métricas.
    metrica: (nombre, valor = 1, unidad = 'Count', dimensiones = {}) => {
      const dims = { Ambiente: base.ambiente ?? 'local', ...dimensiones };
      salida(
        JSON.stringify({
          _aws: {
            Timestamp: Date.now(),
            CloudWatchMetrics: [
              {
                Namespace: NAMESPACE,
                Dimensions: [Object.keys(dims)],
                Metrics: [{ Name: nombre, Unit: unidad }],
              },
            ],
          },
          ...dims,
          [nombre]: valor,
          correlation_id: base.correlation_id,
        }),
      );
    },
  };
}
