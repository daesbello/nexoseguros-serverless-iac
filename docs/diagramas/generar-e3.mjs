// Archivo: docs/diagramas/generar-e3.mjs
// Diagramas de la Entrega 3 (arquitectura final consolidada y pipeline CI/CD).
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

// ---------------- Figura: arquitectura final consolidada ----------------
let s = '';
s += `<text x="800" y="24" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="17" fill="${C.navy}">ARQUITECTURA FINAL CONSOLIDADA: INFRAESTRUCTURA (E1) + SERVERLESS (E2) + AUTOMATIZACIÓN Y RESILIENCIA (E3)</text>`;
// Borde
s += zona(20, 48, 1560, 92, 'BORDE Y EXTERNOS');
s += caja(40, 70, 190, 56, 'Clientes y asesores', 'web / móvil');
s += caja(260, 70, 250, 56, 'Route 53 + CloudFront', 'WAF: OWASP + rate-based', 'oscuro');
s += caja(540, 70, 170, 56, 'S3 (SPA)', 'privado vía OAC');
s += caja(740, 70, 230, 56, 'Cognito', 'JWT + scopes (RF-04)', 'nuevo');
s += caja(1000, 70, 250, 56, 'Aseguradoras aliadas', 'API REST · allowlist IP NAT', 'ext');
s += caja(1280, 70, 280, 56, 'GitHub (repositorio + Actions)', 'pipeline como código', 'azul');
s += flecha([[230, 98], [260, 98]]) + flecha([[510, 98], [540, 98]]);

// Región principal
s += zona(20, 165, 1180, 600, 'REGIÓN PRINCIPAL us-east-1', C.navy);
s += zona(40, 195, 560, 280, 'SERVERLESS ADMINISTRADO (multi-AZ por diseño)', C.verde, true);
s += caja(60, 225, 250, 62, 'API Gateway HTTP API', 'JWT · throttling 50/100 rps', 'nuevo');
s += caja(330, 225, 250, 62, 'Lambda API · alias live', 'canary 10 %→100 % · PC 2-20', 'nuevo');
s += caja(60, 305, 250, 62, 'SQS + DLQ', 'redrive 3 · visibility 6x', 'nuevo');
s += caja(330, 305, 250, 62, 'DynamoDB (Global Table)', 'PITR · KMS · réplica DR', 'nuevo');
s += caja(60, 385, 250, 62, 'EventBridge', 'reintentos 8/1 h + DLQ', 'nuevo');
s += caja(330, 385, 250, 62, 'CodeDeploy', 'Canary10Percent5Minutes + rollback', 'naranja');
s += flecha([[310, 256], [330, 256]], '', 0, 0, C.verde) + flecha([[455, 287], [455, 305]], '', 0, 0, C.verde) + flecha([[330, 280], [185, 280], [185, 305]], '', 0, 0, C.verde);

s += zona(620, 195, 560, 555, 'VPC 10.0.0.0/16 · DOS ZONAS DE DISPONIBILIDAD', C.navy);
s += `<text x="760" y="226" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="13" fill="${C.gris}">AZ-a</text><text x="1040" y="226" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="13" fill="${C.gris}">AZ-b</text>`;
s += `<line x1="900" y1="215" x2="900" y2="740" stroke="${C.borde}" stroke-dasharray="5 4"/>`;
s += caja(640, 238, 520, 52, 'Application Load Balancer (multi-AZ)', 'solo prefix list de CloudFront · TLS 1.3 · health check /salud');
s += caja(650, 300, 230, 48, 'NAT Gateway a', 'EIP fija');
s += caja(920, 300, 230, 48, 'NAT Gateway b', 'EIP fija (prod)');
s += zona(640, 370, 520, 175, 'Subredes privadas de aplicación', C.gris, true);
s += caja(650, 395, 230, 62, 'ECS Fargate (tareas)', 'rolling 100/200 % · breaker');
s += caja(920, 395, 230, 62, 'ECS Fargate (tareas)', 'autoescala 2-10 (CPU/peticiones)');
s += caja(650, 470, 500, 60, 'Lambda procesador (ENI en ambas AZ) · alias live', 'consume SQS · máx. 15 concurrentes · egreso 443', 'nuevo');
s += zona(640, 565, 520, 170, 'Subredes privadas de datos', C.gris, true);
s += caja(650, 595, 230, 62, 'RDS PostgreSQL primaria', 'KMS · TLS obligatorio');
s += caja(920, 595, 230, 62, 'RDS standby síncrona', 'failover automático 60-120 s');
s += flecha([[880, 626], [920, 626]], 'Multi-AZ', 900, 618, C.navy);
s += caja(650, 670, 500, 52, 'Respaldos diarios + PITR (14 días)', 'contraseña rotada por RDS en Secrets Manager');

s += caja(40, 495, 270, 62, 'CloudWatch', 'SLO burn-rate · p95/p99 · 13 alarmas', 'azul');
s += caja(330, 495, 270, 62, 'X-Ray + traceparent W3C', 'API → SQS → procesador → ECS', 'azul');
s += caja(40, 575, 270, 62, 'Secrets Manager + KMS', 'sin secretos en código ni estado');
s += caja(330, 575, 270, 62, 'IAM mínimo privilegio', 'un rol por componente · validado');
s += caja(40, 655, 560, 62, 'VPC Flow Logs · SG por defecto cerrado · SNS a DevOps', '', 'gris');

// Región DR
s += zona(1220, 165, 360, 600, 'REGIÓN DR us-west-2', C.rojo, true);
s += caja(1240, 220, 320, 70, 'DynamoDB réplica activa', 'Global Table: RPO ~ segundos', 'rojo');
s += caja(1240, 310, 320, 70, 'Respaldos RDS replicados', 'PITR en DR · RPO ≤ 5 min', 'rojo');
s += caja(1240, 400, 320, 62, 'KMS de la región DR', 'cifra réplicas', 'rojo');
s += caja(1240, 482, 320, 120, 'Recuperación regional (runbook)', 'Terraform prod con region = us-west-2\nrestaurar RDS (PITR) · DNS Route 53\nRTO objetivo < 4 h', 'gris');
s += flecha([[580, 340], [600, 340], [600, 180], [1400, 180], [1400, 220]], 'replicación asíncrona', 1000, 175, C.rojo);
s += flecha([[1150, 696], [1200, 696], [1200, 345], [1240, 345]], 'copia de respaldos', 1195, 558, C.rojo, 'end');

// CI/CD
s += zona(20, 790, 1560, 95, 'CI/CD (GitHub Actions) · build once, deploy many', C.naranja);
const etapas = [['1. Seguridad', 'Gitleaks · Trivy · Checkov'], ['2-3. Pruebas', 'node --test · terraform test'], ['4. Build', 'zip reproducible + SLSA'], ['5. Staging', 'LocalStack: canary + rollback'], ['6. Producción', 'OIDC · aprobación · CodeDeploy']];
etapas.forEach(([t, d], i) => {
  s += caja(40 + i * 310, 812, 280, 58, t, d, i === 4 ? 'naranja' : 'gris');
  if (i < 4) s += flecha([[320 + i * 310, 841], [350 + i * 310, 841]]);
});
writeFileSync('fig8-arquitectura-final.html', html(s, 1600, 900));

// ---------------- Figura: pipeline CI/CD detallado ----------------
s = '';
s += `<text x="800" y="24" text-anchor="middle" font-family="Georgia,serif" font-weight="bold" font-size="17" fill="${C.navy}">PIPELINE CI/CD COMO CÓDIGO (.github/workflows/ci.yml): VALIDACIONES, BUILD REPRODUCIBLE Y DESPLIEGUE PROGRESIVO</text>`;
s += zona(20, 50, 470, 380, 'INTEGRACIÓN CONTINUA (en paralelo)', C.navy);
s += caja(40, 85, 430, 95, '1. Seguridad (DevSecOps)', 'Gitleaks: secretos en todo el historial\nTrivy: CVE HIGH/CRITICAL + SBOM CycloneDX\nCheckov: 267 controles, excepciones como código', 'oscuro');
s += caja(40, 195, 430, 95, '2. Lambdas', '39 pruebas unitarias (idempotencia, canary, trazas)\nsimulación e2e en memoria (12 escenarios)\nprueba de pico SOAT (5 comprobaciones)', 'nuevo');
s += caja(40, 305, 430, 105, '3. Terraform', 'fmt · validate (dev, prod, localstack)\nterraform test con mock_provider (19 casos)\nplan sin conexión dev (114) y prod (122)\n24 reglas sobre los planes (IAM, HA, canary)', 'nuevo');
s += caja(530, 175, 300, 120, '4. Build reproducible', 'empaquetar.mjs x2 → SHA-256 idéntico\nartefacto único para todos los ambientes\natestación de procedencia SLSA (main)', 'azul');
s += flecha([[470, 132], [500, 132], [500, 235], [530, 235]]) + flecha([[470, 242], [530, 242]]) + flecha([[470, 357], [500, 357], [500, 250], [530, 250]]);
s += zona(870, 50, 710, 380, 'DESPLIEGUE CONTINUO', C.naranja);
s += caja(890, 85, 670, 150, '5. Staging en LocalStack (AWS emulado, automático en cada push)', 'terraform apply versión base → terraform apply versión candidata\ncanary 10 % → 50 % → 100 % con error y p95 por versión (promueve o revierte)\nprueba e2e de 14 escenarios · prueba de carga con SLO p50/p95/p99\nsimulacro: versión con 30 % de fallos DEBE revertirse (si no, el pipeline falla)', 'naranja');
s += caja(890, 255, 670, 150, '6. Producción en AWS (solo main, con aprobación humana)', 'credenciales temporales OIDC (sin llaves) · environment "produccion"\nterraform apply: publica versiones; el alias live no cambia\nCodeDeploy LambdaCanary10Percent5Minutes + alarmas (errores, p99)\nECS: rolling update 100/200 % + circuit breaker con rollback', 'rojo');
s += flecha([[830, 235], [860, 235], [860, 160], [890, 160]]) + flecha([[1225, 235], [1225, 255]], 'aprobación', 1270, 250, C.naranja);
s += `<text x="800" y="460" text-anchor="middle" font-family="Georgia,serif" font-size="13" font-style="italic" fill="${C.gris}">Cada etapa bloquea a la siguiente: un secreto, una CVE crítica, una regla incumplida, un build no reproducible o un canary fallido detienen el pipeline.</text>`;
writeFileSync('fig9-pipeline.html', html(s, 1600, 480));
console.log('ok e3');

// ---------------- Figuras de evidencia (salidas reales en evidencias/) ----------------
function terminal(archivo, titulo, texto, w, h) {
  const cuerpo = esc(texto)
    .replace(/(PROMOCIÓN COMPLETADA[^\n]*|STAGING APROBADO|Simulacro de rollback: OK[^\n]*|CUMPLE(?! )|no leaks found|Passed checks: \d+, Failed checks: 0[^\n]*|ℹ pass \d+|ℹ fail 0|✓|success|OK, avanza|OK, promovida)/g, '<span class="ok">$1</span>')
    .replace(/(ROLLBACK[^\n|]*|NO CUMPLE|skipped)/g, '<span class="mal">$1</span>')
    .replace(/^(\$ [^\n]*|PS [^\n]*)/gm, '<span class="ps">$1</span>');
  writeFileSync(archivo, `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#fff}
.v{width:${w}px;height:${h}px;box-sizing:border-box;border:1px solid #1f2937;border-radius:8px;overflow:hidden;background:#0c0c0c;font-family:Consolas,'Cascadia Mono',monospace}
.b{background:#1f2937;color:#e5e7eb;font:13px 'Segoe UI',sans-serif;padding:7px 12px}
pre{margin:0;padding:12px 14px;color:#d4d4d4;font-size:13.5px;line-height:1.32;white-space:pre}
.ps{color:#facc15}.ok{color:#4ade80;font-weight:bold}.mal{color:#f87171;font-weight:bold}
</style></head><body><div class="v"><div class="b">${esc(titulo)}</div><pre>${cuerpo}</pre></div></body></html>`);
}
const ev = (f) => readFileSync(new URL(`../../evidencias/${f}`, import.meta.url), 'utf8').replace(/\r/g, '').replace(/^﻿/, '');
const existe = (f) => { try { ev(f); return true; } catch { return false; } };

if (existe('canary-candidata.txt')) {
  const t = ['$ node despliegue-canary.mjs --funcion nexoseguros-dev-api-cotizaciones   # versión sana', ...ev('canary-candidata.txt').trim().split('\n'), '',
    '$ terraform apply -var api_tasa_fallo_inyectada=0.3 && node despliegue-canary.mjs ...   # simulacro: versión defectuosa', ...ev('canary-simulacro-rollback.txt').trim().split('\n')].join('\n');
  terminal('fig11-canary.html', 'Staging (LocalStack) — despliegue canary: promoción y rollback automático', t, 1600, 600);
}
if (existe('12-prueba-carga-nominal.txt')) {
  terminal('fig12-carga.html', 'Staging (LocalStack) — prueba de carga y verificación de SLO (p50/p95/p99)', '$ node prueba-carga.mjs 300 4 nominal\n' + ev('12-prueba-carga-nominal.txt').trim(), 1600, 470);
}
if (existe('14-devsecops.txt')) {
  terminal('fig13-devsecops.html', 'DevSecOps — secretos, dependencias, políticas como código y mínimo privilegio', ev('14-devsecops.txt').trim(), 1600, 520);
}
if (existe('15-github-actions.txt')) {
  terminal('fig10-actions.html', 'GitHub Actions — ejecución del pipeline CI/CD (gh run view)', ev('15-github-actions.txt').trim(), 1600, 560);
}
console.log('evidencias e3 ok');
