// Archivo: app/src/lib/errores.mjs
// Error que indica una falla recuperable (timeout, 429, 5xx): se reintenta.
export class ErrorTransitorio extends Error {
  constructor(msg, causa) {
    super(msg);
    this.name = 'ErrorTransitorio';
    this.causa = causa;
  }
}
