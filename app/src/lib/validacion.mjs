// Archivo: app/src/lib/validacion.mjs
// Validación de la solicitud de cotización (RF-02) antes de encolarla.
// Rechazar temprano evita que mensajes inválidos consuman reintentos en SQS.

import { createHash } from 'node:crypto';

export const RAMOS = ['hogar', 'arrendamiento', 'autos', 'soat'];
const TIPOS_DOC = ['CC', 'CE', 'NIT', 'PA'];
export const TAMANO_MAXIMO_BYTES = 10 * 1024; // protección ante abuso: cuerpo <= 10 KB
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validarIdempotencyKey(clave) {
  return typeof clave === 'string' && UUID.test(clave);
}

export function validarSolicitud(cuerpo) {
  const errores = [];
  if (!cuerpo || typeof cuerpo !== 'object') return ['El cuerpo debe ser un objeto JSON'];

  if (!RAMOS.includes(cuerpo.ramo)) errores.push(`ramo debe ser uno de: ${RAMOS.join(', ')}`);

  const t = cuerpo.tomador ?? {};
  if (!TIPOS_DOC.includes(t.tipoDocumento)) errores.push('tomador.tipoDocumento inválido');
  if (!/^\d{5,15}$/.test(String(t.numeroDocumento ?? ''))) {
    errores.push('tomador.numeroDocumento debe tener entre 5 y 15 dígitos');
  }
  if (!cuerpo.riesgo || typeof cuerpo.riesgo !== 'object') errores.push('riesgo es obligatorio');

  // Ley 1581 de 2012: sin autorización expresa del titular no se tratan datos
  if (cuerpo.autorizacionDatos !== true) {
    errores.push('autorizacionDatos debe ser true (Ley 1581 de 2012)');
  }
  return errores;
}

// Huella del contenido: permite distinguir un reintento legítimo (mismo cuerpo)
// del reúso indebido de una Idempotency-Key con otro cuerpo.
export function huella(cuerpo) {
  const canonico = JSON.stringify(ordenar(cuerpo));
  return createHash('sha256').update(canonico).digest('hex');
}

function ordenar(valor) {
  if (Array.isArray(valor)) return valor.map(ordenar);
  if (valor && typeof valor === 'object') {
    return Object.fromEntries(
      Object.keys(valor)
        .sort()
        .map((k) => [k, ordenar(valor[k])]),
    );
  }
  return valor;
}
