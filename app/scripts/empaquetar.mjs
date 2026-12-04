// Archivo: app/scripts/empaquetar.mjs
// Build REPRODUCIBLE del artefacto de las Lambdas: genera dist/cotizaciones.zip
// con exactamente los mismos bytes en cualquier máquina y momento:
//   - archivos en orden alfabético y con rutas POSIX,
//   - fecha fija (1980-01-01, la mínima de ZIP) y permisos fijos,
//   - sin compresión variable (método STORE) y sin metadatos del sistema.
// Además escribe dist/manifiesto.json (SHA-256 de cada archivo y del zip), que el
// pipeline compara entre dos builds independientes y adjunta a la atestación.
// Sin dependencias: solo Node.js >= 22 (zlib.crc32).

import { readdirSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { fileURLToPath } from 'node:url';

const raiz = fileURLToPath(new URL('..', import.meta.url));
const origen = join(raiz, 'src');
const destino = process.argv[2] ?? join(raiz, 'dist');

function listar(dir) {
  return readdirSync(dir)
    .flatMap((n) => (statSync(join(dir, n)).isDirectory() ? listar(join(dir, n)) : [join(dir, n)]))
    .sort();
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const FECHA_DOS = 0x0021; // 1980-01-01
const HORA_DOS = 0x0000; // 00:00:00

// Los dobles de prueba (memoria.mjs) no viajan a producción
const EXCLUIDOS = new Set(['lib/memoria.mjs']);
const archivos = listar(origen)
  .filter((ruta) => !EXCLUIDOS.has(relative(origen, ruta).split(sep).join('/')))
  .map((ruta) => {
  const nombre = relative(origen, ruta).split(sep).join('/');
  // Normaliza fin de línea a LF: el mismo commit produce el mismo zip en Windows y Linux
  const datos = Buffer.from(readFileSync(ruta, 'utf8').replace(/\r\n/g, '\n'), 'utf8');
  return { nombre, datos, crc: crc32(datos) >>> 0, sha256: sha256(datos) };
});

const partes = [];
const central = [];
let offset = 0;
for (const a of archivos) {
  const nombre = Buffer.from(a.nombre, 'utf8');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); // firma de cabecera local
  local.writeUInt16LE(20, 4); // versión necesaria
  local.writeUInt16LE(0x0800, 6); // bandera: nombres en UTF-8
  local.writeUInt16LE(0, 8); // método STORE
  local.writeUInt16LE(HORA_DOS, 10);
  local.writeUInt16LE(FECHA_DOS, 12);
  local.writeUInt32LE(a.crc, 14);
  local.writeUInt32LE(a.datos.length, 18);
  local.writeUInt32LE(a.datos.length, 22);
  local.writeUInt16LE(nombre.length, 26);
  local.writeUInt16LE(0, 28);
  partes.push(local, nombre, a.datos);

  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0); // firma del directorio central
  cd.writeUInt16LE(0x031e, 4); // creado en UNIX, versión 3.0
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0x0800, 8);
  cd.writeUInt16LE(0, 10);
  cd.writeUInt16LE(HORA_DOS, 12);
  cd.writeUInt16LE(FECHA_DOS, 14);
  cd.writeUInt32LE(a.crc, 16);
  cd.writeUInt32LE(a.datos.length, 20);
  cd.writeUInt32LE(a.datos.length, 24);
  cd.writeUInt16LE(nombre.length, 28);
  cd.writeUInt32LE((0o100644 << 16) >>> 0, 38); // permisos -rw-r--r--
  cd.writeUInt32LE(offset, 42);
  central.push(cd, nombre);
  offset += local.length + nombre.length + a.datos.length;
}
const cdBuf = Buffer.concat(central);
const fin = Buffer.alloc(22);
fin.writeUInt32LE(0x06054b50, 0);
fin.writeUInt16LE(archivos.length, 8);
fin.writeUInt16LE(archivos.length, 10);
fin.writeUInt32LE(cdBuf.length, 12);
fin.writeUInt32LE(offset, 16);
const zip = Buffer.concat([...partes, cdBuf, fin]);

mkdirSync(destino, { recursive: true });
writeFileSync(join(destino, 'cotizaciones.zip'), zip);
const manifiesto = {
  artefacto: 'cotizaciones.zip',
  sha256: sha256(zip),
  bytes: zip.length,
  runtime: 'nodejs22.x',
  arquitectura: 'arm64',
  dependenciasDeTerceros: 0, // el código solo usa Node.js y el AWS SDK v3 del runtime
  archivos: archivos.map(({ nombre, sha256: h, datos }) => ({ nombre, sha256: h, bytes: datos.length })),
};
writeFileSync(join(destino, 'manifiesto.json'), JSON.stringify(manifiesto, null, 2) + '\n');
console.log(`artefacto ${manifiesto.artefacto} | ${archivos.length} archivos | ${zip.length} bytes | sha256 ${manifiesto.sha256}`);
