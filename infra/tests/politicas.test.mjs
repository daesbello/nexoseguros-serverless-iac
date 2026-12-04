// Archivo: infra/tests/politicas.test.mjs
// "Policy as code": reglas de seguridad y gobierno verificadas sobre el plan de
// Terraform en JSON (generado por scripts/plan-offline.ps1, sin conectarse a AWS).
// Uso: node --test "infra/tests/*.test.mjs"
// (requiere infra/.offline/plan-dev.json y plan-prod.json: ./scripts/plan-offline.ps1 -Ambiente dev|prod)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (amb) => JSON.parse(readFileSync(new URL(`../.offline/plan-${amb}.json`, import.meta.url), 'utf8').replace(/^\uFEFF/, ''));
const plan = leer('dev');
const planProd = leer('prod');
const config = plan.configuration.root_module.module_calls.serverless.module.resources;
const configCompute = plan.configuration.root_module.module_calls.compute.module.resources;
const cambios = plan.resource_changes.filter((r) => r.change.actions.includes('create'));
const porTipo = (tipo) => cambios.filter((r) => r.type === tipo);
const politica = (nombre) =>
  config
    .find((r) => r.address === `data.aws_iam_policy_document.${nombre}`)
    .expressions.statement.map((s) => ({
      sid: s.sid?.constant_value,
      acciones: s.actions?.constant_value ?? [],
      recursos: s.resources?.constant_value ?? s.resources?.references ?? [],
      condiciones: s.condition ?? [],
      principales: s.principals ?? [],
    }));
const acciones = (nombre) => politica(nombre).flatMap((s) => s.acciones);

test('IAM: ninguna política usa acciones comodín (servicio:* o *)', () => {
  for (const p of ['api', 'procesador', 'ecs_sincronizacion', 'sincronizacion_core']) {
    for (const a of acciones(p)) assert.ok(!a.endsWith('*'), `${p} usa ${a}`);
  }
});

test('IAM: el recurso "*" solo aparece donde AWS no permite restringirlo', () => {
  const permitidos = new Set(['TrazasXRay', 'InterfacesDeRedVPC']);
  for (const p of ['api', 'procesador']) {
    for (const s of politica(p)) {
      if (s.recursos.includes('*')) assert.ok(permitidos.has(s.sid), `${p}/${s.sid} usa recurso *`);
    }
  }
});

test('IAM: la Lambda API solo encola (no lee ni borra mensajes) y no hace Scan/DeleteItem', () => {
  const a = acciones('api');
  assert.ok(a.includes('sqs:SendMessage'));
  for (const prohibida of ['sqs:ReceiveMessage', 'sqs:DeleteMessage', 'dynamodb:Scan', 'dynamodb:DeleteItem', 'secretsmanager:GetSecretValue']) {
    assert.ok(!a.includes(prohibida), `API no debe tener ${prohibida}`);
  }
});

test('IAM: el procesador no puede crear solicitudes ni encolar (separación de funciones)', () => {
  const a = acciones('procesador');
  assert.ok(!a.includes('dynamodb:PutItem'));
  assert.ok(!a.includes('sqs:SendMessage'));
  assert.ok(a.includes('secretsmanager:GetSecretValue'));
});

test('IAM: todo uso de la llave KMS está condicionado por kms:ViaService', () => {
  for (const p of ['api', 'procesador']) {
    const kms = politica(p).filter((s) => s.acciones.some((x) => x.startsWith('kms:')));
    assert.ok(kms.length > 0);
    for (const s of kms) assert.equal(s.condiciones[0]?.variable?.constant_value, 'kms:ViaService');
  }
});

test('IAM: la cola de sincronización solo acepta mensajes de la regla de EventBridge', () => {
  const [s] = politica('sincronizacion_core');
  assert.deepEqual(s.acciones, ['sqs:SendMessage']);
  assert.equal(s.condiciones[0].variable.constant_value, 'aws:SourceArn');
});

test('Secretos: Terraform no crea versiones de secreto (el valor nunca entra al estado)', () => {
  assert.equal(porTipo('aws_secretsmanager_secret_version').length, 0);
  assert.equal(porTipo('aws_secretsmanager_secret').length, 1);
});

test('Secretos: las variables de entorno de las Lambdas no contienen credenciales', () => {
  for (const f of porTipo('aws_lambda_function')) {
    const vars = f.change.after.environment?.[0]?.variables ?? {};
    for (const [k, v] of Object.entries(vars)) {
      assert.ok(!/(key|password|secret_value|token)/i.test(k), `${f.address}: ${k}`);
      assert.ok(typeof v !== 'string' || !/^(AKIA|ASIA)[A-Z0-9]{12,}/.test(v), `${f.address}: posible llave en ${k}`);
    }
  }
});

test('Cifrado: todas las colas SQS y la tabla DynamoDB están cifradas', () => {
  for (const q of porTipo('aws_sqs_queue')) assert.equal(q.change.after.sqs_managed_sse_enabled, true, q.address);
  const t = porTipo('aws_dynamodb_table')[0];
  assert.equal(t.change.after.server_side_encryption[0].enabled, true);
});

test('Red: ninguna subred privada asigna IP pública y el SG del procesador no tiene ingreso', () => {
  for (const s of porTipo('aws_subnet')) assert.equal(s.change.after.map_public_ip_on_launch, false, s.address);
  const sg = config.find((r) => r.address === 'aws_security_group.procesador');
  assert.equal(sg.expressions.ingress, undefined);
});

test('Integración: el procesador usa las subredes privadas de aplicación del módulo network', () => {
  const llamada = plan.configuration.root_module.module_calls.serverless.expressions.private_app_subnet_ids;
  assert.ok(llamada.references.includes('module.network.private_app_subnet_ids'));
  const kms = plan.configuration.root_module.module_calls.serverless.expressions.kms_key_arn;
  assert.ok(kms.references.includes('module.security.kms_data_key_arn'));
});

test('Gobierno: todos los recursos etiquetables llevan Proyecto, Ambiente y GestionadoPor', () => {
  const etiquetables = cambios.filter((r) => r.mode === 'managed' && r.change.after && 'tags_all' in r.change.after);
  assert.ok(etiquetables.length > 30);
  for (const r of etiquetables) {
    const t = r.change.after.tags_all ?? {};
    for (const k of ['Proyecto', 'Ambiente', 'GestionadoPor']) assert.ok(t[k], `${r.address} sin etiqueta ${k}`);
  }
});

test('Plan: dev crea los 114 recursos esperados y no destruye nada', () => {
  const crear = plan.resource_changes.filter((r) => r.mode === 'managed' && r.change.actions.includes('create'));
  const destruir = plan.resource_changes.filter((r) => r.change.actions.includes('delete'));
  assert.equal(crear.length, 114);
  assert.equal(destruir.length, 0);
});
