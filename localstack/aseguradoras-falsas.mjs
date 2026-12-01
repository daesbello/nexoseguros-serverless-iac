// Archivo: localstack/aseguradoras-falsas.mjs
// Servidor HTTP que imita las API de tarificación de tres aseguradoras aliadas.
// Lo llama el Lambda procesador desplegado en LocalStack (vía host.docker.internal).
//   ANDINA   -> siempre responde 200.
//   PACIFICO -> responde 503 las 2 primeras veces por solicitud y luego 200.
//   CARIBE   -> 422 si el ramo es arrendamiento (rechazo de negocio).
//   Todas    -> 503 si riesgo.escenario = "caida-total"; 401 si falta la API key.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';

const PUERTO = Number(process.env.PUERTO ?? 4010);
const LLAVE = 'clave-local-de-prueba';
const REGISTRO = new URL('../evidencias/localstack-aseguradoras.log', import.meta.url);
const intentosPacifico = new Map();
const primas = { andina: 412300, pacifico: 398900, caribe: 405000 };
writeFileSync(REGISTRO, '');

const servidor = createServer((req, res) => {
  let cuerpo = '';
  req.on('data', (c) => (cuerpo += c));
  req.on('end', () => {
    const [, aseguradora, ruta] = req.url.split('/');
    const responder = (status, datos) => {
      const linea = `${new Date().toISOString()} ${aseguradora.toUpperCase().padEnd(8)} ${req.method} /${ruta} -> ${status}`;
      appendFileSync(REGISTRO, linea + '\n');
      console.log(linea);
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(datos));
    };
    if (req.method === 'GET' && aseguradora === 'salud') return responder(200, { ok: true });
    if (req.headers['x-api-key'] !== LLAVE) return responder(401, { error: 'API key inválida' });
    if (ruta !== 'tarificacion' || !(aseguradora in primas)) return responder(404, { error: 'no existe' });
    let s;
    try {
      s = JSON.parse(cuerpo);
    } catch {
      return responder(400, { error: 'JSON inválido' });
    }
    if (s.riesgo?.escenario === 'caida-total') return responder(503, { error: 'servicio no disponible' });
    if (aseguradora === 'pacifico') {
      const clave = createHash('sha1').update(cuerpo).digest('hex');
      const n = (intentosPacifico.get(clave) ?? 0) + 1;
      intentosPacifico.set(clave, n);
      if (n <= 2) return responder(503, { error: 'sobrecarga temporal' });
    }
    if (aseguradora === 'caribe' && s.ramo === 'arrendamiento') {
      return responder(422, { error: 'ramo no habilitado en el convenio' });
    }
    responder(200, { prima: primas[aseguradora], deducible: 0, vigenciaDias: 365 });
  });
});

servidor.listen(PUERTO, '0.0.0.0', () => console.log(`Aseguradoras falsas escuchando en :${PUERTO}`));
