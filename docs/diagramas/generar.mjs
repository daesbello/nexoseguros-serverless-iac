// Archivo: docs/diagramas/generar.mjs
// Genera los diagramas de la Entrega 2 como HTML/SVG (luego se exportan a PNG
// con Microsoft Edge en modo headless).
import { writeFileSync, readFileSync } from 'node:fs';

const C = {
  navy: '#0f2a44', azul: '#1d4ed8', azulClaro: '#eff6ff', verde: '#0f766e', verdeClaro: '#ecfdf5',
  gris: '#475569', grisClaro: '#f8fafc', borde: '#cbd5e1', naranja: '#b45309', naranjaClaro: '#fff7ed', rojo: '#b91c1c', rojoClaro: '#fef2f2',
};
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
function caja(x, y, w, h, titulo, sub = '', estilo = 'gris') {
  const e = {
    gris: [C.grisClaro, C.gris, C.navy], nuevo: [C.verdeClaro, C.verde, C.verde], oscuro: [C.navy, C.navy, '#fff'],
    azul: [C.azulClaro, C.azul, C.azul], ext: ['#fff', C.gris, C.navy], rojo: [C.rojoClaro, C.rojo, C.rojo], naranja: [C.naranjaClaro, C.naranja, C.naranja],
  }[estilo];
  const dash = estilo === 'ext' ? ' stroke-dasharray="6 4"' : '';
  const lineas = sub.split('\n');
  const subColor = estilo === 'oscuro' ? '#cbd5e1' : C.gris;
  const yT = y + h / 2 - (lineas.length * 13) / 2 + 2;
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" fill="${e[0]}" stroke="${e[1]}" stroke-width="1.6"${dash}/>
<text x="${x + w / 2}" y="${yT}" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="14.5" fill="${e[2]}">${esc(titulo)}</text>
${lineas.map((l, i) => `<text x="${x + w / 2}" y="${yT + 17 + i * 14}" text-anchor="middle" font-family="Georgia,serif" font-size="11.5" fill="${subColor}">${esc(l)}</text>`).join('\n')}`;
}
function zona(x, y, w, h, titulo, color = C.navy, dash = false) {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="9" fill="none" stroke="${color}" stroke-width="1.8"${dash ? ' stroke-dasharray="7 5"' : ''}/>
<rect x="${x + 14}" y="${y - 11}" width="${titulo.length * 8.7 + 22}" height="22" rx="4" fill="${color}"/>
<text x="${x + 24}" y="${y + 4}" font-family="Georgia,serif" font-weight="bold" font-size="12" fill="#fff">${esc(titulo)}</text>`;
}
function flecha(puntos, etiqueta = '', lx, ly, color = C.navy, ancla = 'middle') {
  const d = puntos.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[1]}`).join(' ');
  const t = etiqueta
    ? `<text x="${lx}" y="${ly}" text-anchor="${ancla}" font-family="Georgia,serif" font-size="11" font-style="italic" fill="${color}" paint-order="stroke" stroke="#fff" stroke-width="4">${esc(etiqueta)}</text>`
    : '';
  const m = color === C.navy ? 'f' : color === C.verde ? 'fv' : color === C.rojo ? 'fr' : 'fn';
  return `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.8" marker-end="url(#${m})"/>${t}`;
}
const defs = `<defs>${[['f', C.navy], ['fv', C.verde], ['fr', C.rojo], ['fn', C.naranja]]
  .map(([id, c]) => `<marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`)
  .join('')}</defs>`;

function html(svg, w, h) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#fff}</style></head><body>
<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${defs}${svg}</svg></body></html>`;
}

// ---------------- Figura 1: arquitectura actualizada ----------------
let s = '';
s += `<text x="800" y="24" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="17" fill="${C.navy}">ARQUITECTURA ACTUALIZADA: FLUJO SERVERLESS Y EVENT-DRIVEN INTEGRADO A LA INFRAESTRUCTURA DE LA ENTREGA 1</text>`;
s += zona(20, 50, 1560, 105, '1. USUARIOS, BORDE Y SISTEMAS EXTERNOS');
s += caja(40, 75, 200, 62, 'Clientes y Asesores', 'Navegador web / móvil');
s += caja(280, 75, 200, 62, 'Amazon Route 53', 'DNS / TLS 1.3');
s += caja(520, 75, 330, 62, 'CloudFront CDN + AWS WAF', 'OWASP + regla rate-based /api/v2 (nueva)', 'oscuro');
s += caja(900, 75, 210, 62, 'Amazon S3 (privado)', 'SPA Angular vía OAC');
s += caja(1320, 72, 240, 68, 'Aseguradoras aliadas', 'API REST/TLS externas\nallowlist de IP del NAT', 'ext');
s += flecha([[240, 106], [280, 106]]) + flecha([[480, 106], [520, 106]]) + flecha([[850, 106], [900, 106]], '/*', 875, 98);

s += zona(20, 190, 600, 560, '2. FLUJO SERVERLESS (NUEVO EN ENTREGA 2)', C.verde);
s += caja(40, 235, 240, 70, 'Amazon Cognito', 'User Pool + scopes OAuth 2.0\ngrupo "asesores"', 'nuevo');
s += caja(330, 235, 270, 70, 'API Gateway (HTTP API)', 'Autorizador JWT · CORS\nthrottling 50 rps / ráfaga 100', 'nuevo');
s += caja(330, 355, 270, 70, 'Lambda api-cotizaciones', 'Node.js 22 · arm64 · 256 MB\nconcurrencia reservada 20/100', 'nuevo');
s += caja(40, 355, 240, 70, 'Amazon DynamoDB', 'estado + idempotencia (TTL 24 h)\nKMS · PITR · on-demand', 'nuevo');
s += caja(330, 470, 270, 70, 'Amazon SQS: cotizaciones', 'visibility 120 s · long polling\nmaxReceiveCount = 3', 'nuevo');
s += caja(40, 470, 240, 70, 'SQS DLQ', 'retención 14 días\nalarma > 0 · redrive', 'rojo');
s += caja(40, 640, 240, 80, 'Amazon EventBridge', 'bus nexoseguros-cotizaciones\nregla CotizacionCompletada\narchivo 7 días (replay)', 'nuevo');
s += caja(330, 640, 270, 80, 'SQS sincronizacion-core', '+ DLQ · reintentos del target\n8 intentos / 1 h', 'nuevo');
s += flecha([[600, 138], [600, 170], [465, 170], [465, 235]], 'HTTPS /api/v2/*', 535, 164, C.verde);
s += flecha([[330, 270], [280, 270]], 'JWKS', 305, 262, C.verde);
s += flecha([[465, 305], [465, 355]], 'AWS_PROXY', 510, 335, C.verde);
s += flecha([[330, 390], [280, 390]], 'Put condicional', 305, 382, C.verde);
s += flecha([[465, 425], [465, 470]], 'SendMessage', 515, 452, C.verde);
s += flecha([[330, 505], [280, 505]], '3 fallos', 305, 497, C.rojo);
s += flecha([[280, 680], [330, 680]], 'regla', 305, 672, C.verde);

s += zona(650, 190, 640, 560, '3. VPC 10.0.0.0/16');
s += zona(668, 222, 604, 110, 'Subredes públicas 10.0.1.0/24 | 10.0.2.0/24', C.gris, true);
s += caja(690, 250, 260, 62, 'Application Load Balancer', 'SG-ALB · /api/v1/* (sin cambios)');
s += caja(990, 250, 260, 62, 'NAT Gateway + EIP', 'salida con IP fija a aliados');
s += zona(668, 352, 604, 230, 'Subredes privadas de aplicación 10.0.11.0/24 | 10.0.12.0/24', C.gris, true);
s += caja(690, 385, 260, 75, 'ECS Fargate (backend)', 'API v1, catálogo, bandeja asesor\n+ consumidor de sincronización', 'gris');
s += caja(990, 385, 260, 75, 'Lambda procesador', 'arm64 · 512 MB · timeout 20 s\nSG: sin ingreso, egreso 443', 'nuevo');
s += caja(990, 515, 260, 52, 'VPC endpoints Gateway', 'DynamoDB y S3 sin pasar por NAT', 'nuevo');
s += zona(668, 615, 604, 120, 'Subredes privadas de datos 10.0.21.0/24 | 10.0.22.0/24', C.gris, true);
s += caja(690, 650, 260, 70, 'RDS PostgreSQL Multi-AZ', 'sistema de registro del radicado\nKMS · PITR');
s += flecha([[900, 138], [900, 250]], '/api/v1/* (Entrega 1)', 910, 178, C.navy, 'start');
s += flecha([[600, 495], [1120, 495], [1120, 460]], 'ESM: lote 5 · máx. 15 concurrentes', 830, 489, C.verde);
s += flecha([[1120, 385], [1120, 312]], 'HTTPS 443', 1128, 378, C.verde);
s += flecha([[1200, 250], [1200, 170], [1440, 170], [1440, 140]], 'tarificación (timeout 5 s)', 1330, 164, C.verde);
s += flecha([[1220, 460], [1220, 515]], '', 0, 0, C.verde);
s += flecha([[990, 440], [972, 440], [972, 596], [160, 596], [160, 640]], 'PutEvents: CotizacionCompletada', 560, 590, C.verde);
s += flecha([[600, 700], [672, 700], [672, 430], [690, 430]], 'consume', 640, 692, C.verde);
s += flecha([[820, 460], [820, 650]], 'SQL 5432 (upsert por radicado)', 830, 645, C.navy, 'start');

s += zona(1310, 190, 270, 560, '4. GOBIERNO Y OBSERVABILIDAD');
s += caja(1330, 225, 230, 66, 'AWS Secrets Manager', 'llaves de aseguradoras\ncaché 5 min · rotación');
s += caja(1330, 306, 230, 66, 'AWS IAM', 'un rol por función\nmínimo privilegio por ARN');
s += caja(1330, 387, 230, 66, 'AWS KMS', 'llave de datos Entrega 1\nkms:ViaService');
s += caja(1330, 468, 230, 80, 'Amazon CloudWatch', 'logs JSON · métricas EMF\n7 alarmas · dashboard', 'azul');
s += caja(1330, 563, 230, 66, 'Amazon SNS', 'notifica alarmas a DevOps', 'azul');
s += caja(1330, 644, 230, 66, 'AWS X-Ray', 'trazas API → Lambda → AWS', 'azul');

s += `<rect x="20" y="768" width="16" height="16" rx="3" fill="${C.verdeClaro}" stroke="${C.verde}"/><text x="44" y="781" font-family="Georgia,serif" font-size="12.5" fill="${C.navy}">Nuevo en la Entrega 2</text>`;
s += `<rect x="220" y="768" width="16" height="16" rx="3" fill="${C.grisClaro}" stroke="${C.gris}"/><text x="244" y="781" font-family="Georgia,serif" font-size="12.5" fill="${C.navy}">Reutilizado de la Entrega 1</text>`;
s += `<rect x="460" y="768" width="16" height="16" rx="3" fill="${C.rojoClaro}" stroke="${C.rojo}"/><text x="484" y="781" font-family="Georgia,serif" font-size="12.5" fill="${C.navy}">Manejo de fallas (DLQ)</text>`;
s += `<text x="700" y="781" font-family="Georgia,serif" font-size="12.5" fill="${C.gris}">Flechas verdes: flujo asíncrono de cotización · Flechas azul oscuro: flujo existente</text>`;
writeFileSync('fig1-arquitectura.html', html(s, 1600, 800));

// ---------------- Figura 2: estados, reintentos e idempotencia ----------------
s = '';
s += `<text x="800" y="24" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="17" fill="${C.navy}">CICLO DE VIDA DEL RADICADO Y CAPAS DE REINTENTO</text>`;
s += zona(20, 50, 1560, 250, 'A. MÁQUINA DE ESTADOS EN DYNAMODB (TRANSICIONES CON ESCRITURA CONDICIONAL)');
s += caja(40, 120, 190, 70, 'RECIBIDA', 'POST 202 · encolado', 'azul');
s += caja(300, 120, 200, 70, 'EN_PROCESO', 'lease 60 s · bloqueadoPor', 'nuevo');
s += caja(600, 80, 220, 58, 'COTIZADA', 'todas respondieron', 'nuevo');
s += caja(600, 150, 220, 58, 'COTIZADA_PARCIAL', 'algún rechazo 4xx', 'nuevo');
s += caja(600, 220, 220, 58, 'SIN_OFERTAS', 'todas rechazaron', 'gris');
s += caja(300, 222, 200, 62, 'REINTENTANDO', 'solo fallas transitorias', 'naranja');
s += caja(40, 222, 190, 62, 'FALLIDA', '3.ª recepción → DLQ', 'rojo');
s += caja(900, 110, 300, 80, 'Evento CotizacionCompletada', 'id = radicado · eventoPublicado\nse republica si faltó', 'oscuro');
s += caja(1260, 110, 300, 80, 'Duplicado de SQS', 'estado final ya escrito →\n"duplicado_descartado" (ack)', 'gris');
s += flecha([[230, 155], [300, 155]], 'toma', 265, 147);
s += flecha([[500, 140], [600, 109]], '', 0, 0, C.verde) + flecha([[500, 155], [600, 179]], '', 0, 0, C.verde) + flecha([[500, 170], [600, 249]], '', 0, 0, C.gris);
s += flecha([[400, 190], [400, 222]], '', 0, 0, C.naranja);
s += flecha([[470, 222], [470, 190]], 'nueva recepción', 540, 210, C.naranja);
s += flecha([[300, 253], [230, 253]], 'intento 3', 265, 245, C.rojo);
s += flecha([[135, 222], [135, 190]], 'redrive', 170, 210, C.rojo);
s += flecha([[820, 109], [900, 135]], '', 0, 0, C.verde) + flecha([[820, 179], [900, 165]], '', 0, 0, C.verde);
s += flecha([[1260, 150], [1200, 150]], '', 0, 0, C.gris);

s += zona(20, 335, 1560, 205, 'B. CUATRO CAPAS DE REINTENTO (CADA UNA ACOTADA Y CON SALIDA CONTROLADA)');
const capas = [
  ['1. Cliente (SPA)', 'reintenta 5xx/429 con backoff\nexponencial + jitter usando la\nMISMA Idempotency-Key', 'azul'],
  ['2. Llamada a aseguradora', 'timeout 5 s · 2 reintentos\n200 ms y 600 ms (+ jitter)\nsolo timeout, 429 y 5xx', 'nuevo'],
  ['3. Mensaje SQS', 'batchItemFailures parcial\nvisibility 120 s · 3 recepciones\n→ DLQ + alarma + redrive', 'naranja'],
  ['4. Target EventBridge', 'hasta 8 reintentos en 1 h\n→ DLQ del target · archivo\npara replay de 7 días', 'oscuro'],
];
capas.forEach(([t, d, e], i) => {
  s += caja(40 + i * 385, 375, 340, 100, t, d, e);
  if (i < 3) s += flecha([[380 + i * 385, 425], [425 + i * 385, 425]]);
});
s += `<text x="800" y="515" text-anchor="middle" font-family="Georgia,serif" font-size="13" font-style="italic" fill="${C.gris}">Idempotencia en dos puntos: (1) API — PutItem condicional IDEM#sub#clave con huella SHA-256 del cuerpo; (2) procesador — UpdateItem condicional del estado.</text>`;
writeFileSync('fig2-eventos.html', html(s, 1600, 560));

// ---------------- Figuras de evidencia (terminal) ----------------
function terminal(archivo, titulo, texto, w, h) {
  const cuerpo = esc(texto)
    .replace(/(Success! The configuration is valid\.|Success! \d+ passed, 0 failed\.|Apply complete! Resources: \d+ added, 0 changed, 0 destroyed\.|Plan: 70 to add, 0 to change, 0 to destroy\.|ℹ pass \d+|ℹ fail 0|\| OK|'OK'|\.\.\. pass)/g, '<span class="ok">$1</span>')
    .replace(/^(PS [^\n]*)/gm, '<span class="ps">$1</span>');
  writeFileSync(archivo, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#fff}
.v{width:${w}px;height:${h}px;box-sizing:border-box;border:1px solid #1f2937;border-radius:8px;overflow:hidden;background:#0c0c0c;font-family:Consolas,'Cascadia Mono',monospace}
.b{background:#1f2937;color:#e5e7eb;font:13px 'Segoe UI',sans-serif;padding:7px 12px}
pre{margin:0;padding:12px 14px;color:#d4d4d4;font-size:13.5px;line-height:1.32;white-space:pre}
.ps{color:#facc15}.ok{color:#4ade80;font-weight:bold}
</style></head><body><div class="v"><div class="b">${esc(titulo)}</div><pre>${cuerpo}</pre></div></body></html>`);
}
const ev = (f) => readFileSync(new URL(`../../evidencias/${f}`, import.meta.url), 'utf8').replace(/\r/g, '');

// Figura 3: validate + extracto del plan
const plan = ev('02-terraform-plan-offline-completo.txt');
const recursos = [...plan.matchAll(/^  # (module\.[^ ]+) will be created/gm)].map((m) => m[1]);
const porTipo = {};
recursos.forEach((r) => {
  const tipo = r.split('.').slice(-2, -1)[0];
  porTipo[tipo] = (porTipo[tipo] ?? 0) + 1;
});
const filas = Object.entries(porTipo).sort((a, b) => b[1] - a[1]);
const cols = [];
for (let i = 0; i < filas.length; i += 3) cols.push(filas.slice(i, i + 3).map(([t, n]) => `${String(n).padStart(2)} x ${t}`.padEnd(46)).join(''));
const txt3 =
  ev('01-terraform-validate.txt').trim() +
  '\n\nPS C:\\nexoseguros-iac> .\\scripts\\plan-offline.ps1   # backend local + proveedor sin credenciales reales\n' +
  'Initializing provider plugins...\n- Using previously-installed hashicorp/aws v5.100.0\n- Using previously-installed hashicorp/archive v2.8.1\n' +
  `Terraform will perform the following actions:   (${recursos.length} recursos; resumen por tipo)\n` +
  cols.join('\n') +
  '\n\n' + plan.match(/Plan: .*/)[0];
terminal('fig3-terraform.html', 'Windows PowerShell — terraform fmt / validate / plan (offline)', txt3, 1600, 630);

// Figura 4: pruebas
const pruebas = ev('03-pruebas-node.txt').split('\n').filter((l) => !/^ℹ (suites|cancelled|skipped|todo)/.test(l)).join('\n').trim();
terminal('fig4-pruebas.html', 'Windows PowerShell — pruebas automatizadas (node --test)', pruebas, 1600, 560);

// Figura 5: simulación (sin el JSON final)
const sim = ev('04-simulacion-flujo.txt').split('Respuesta GET')[0].replace(/│ \(index\) │/, '│ (index) │').trim();
terminal('fig5-simulacion.html', 'Windows PowerShell — simulación de extremo a extremo del flujo serverless', sim, 1600, 445);
console.log('ok', recursos.length, filas.length);

// ---------------- Figuras adicionales (pruebas ampliadas y LocalStack) ----------------
const existe = (f) => { try { ev(f); return true; } catch { return false; } };
// Figura: pruebas unitarias (34) en dos columnas
{
  const t = ev('03-pruebas-node.txt').split('\n');
  const casos = t.filter((l) => l.startsWith('✔') || l.startsWith('✖')).map((l) => l.replace(/ \([\d.]+ms\)$/, ''));
  const resumen = t.filter((l) => /^ℹ (tests|pass|fail|duration)/.test(l));
  const mitad = Math.ceil(casos.length / 2);
  const corta = (s) => (s.length > 92 ? s.slice(0, 91) + '…' : s);
  const filas = [];
  for (let i = 0; i < mitad; i++) filas.push(corta(casos[i]).padEnd(96) + corta(casos[i + mitad] ?? ''));
  terminal('fig4-pruebas.html', 'Windows PowerShell — pruebas unitarias de las Lambdas (node --test)', [t[0], ...filas, '', ...resumen].join('\n'), 1600, 470);
}
// Figura: pruebas de infraestructura
{
  const tt = ev('09-terraform-test.txt').trim().split('\n');
  const pol = ev('10-politicas-plan.txt').split('\n');
  const casos = pol.filter((l) => l.startsWith('✔') || l.startsWith('✖')).map((l) => l.replace(/ \([\d.]+ms\)$/, ''));
  const res = pol.filter((l) => /^ℹ (pass|fail)/.test(l));
  terminal('fig6-infra-tests.html', 'Windows PowerShell — pruebas de infraestructura: terraform test (mock_provider) y políticas sobre el plan', [...tt, '', pol[0], ...casos, ...res].join('\n'), 1600, 760);
}
// Figura: LocalStack
if (existe('06-localstack-e2e.txt')) {
  const ap = ev('07-localstack-terraform-apply.txt').split('\n');
  const idx = ap.findIndex((l) => l.startsWith('Apply complete'));
  const e2e = ev('06-localstack-e2e.txt').split('\n');
  const fin = e2e.findIndex((l) => l.startsWith('Logs JSON'));
  const txt = [
    String.raw`PS C:\nexoseguros-iac\localstack> .\ejecutar-localstack.ps1   # LocalStack 4.4.0 en Docker + terraform apply + prueba e2e`,
    ...ap.slice(idx, idx + 10).filter((l) => l.trim()),
    '',
    ...e2e.slice(0, fin).filter((l) => l.trim()).map((l) => (l.length > 150 ? l.slice(0, 149) + '…' : l)),
  ].join('\n');
  terminal('fig7-localstack.html', 'Windows PowerShell — integración en AWS local (LocalStack en Docker)', txt, 1600, 650);
}
console.log('figuras extra ok');
