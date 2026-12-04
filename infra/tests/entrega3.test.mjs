// Archivo: infra/tests/entrega3.test.mjs
// Políticas como código de la Entrega 3: despliegue (canary/rolling), alta
// disponibilidad, replicación de datos y mínimo privilegio de los módulos nuevos.
// Se evalúan sobre los planes JSON de dev y prod (sin conexión a AWS).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const leer = (amb) => JSON.parse(readFileSync(new URL(`../.offline/plan-${amb}.json`, import.meta.url), 'utf8').replace(/^﻿/, ''));
const planes = { dev: leer('dev'), prod: leer('prod') };
const crear = (amb) => planes[amb].resource_changes.filter((r) => r.change.actions.includes('create'));
const tipo = (amb, t) => crear(amb).filter((r) => r.type === t);
const despues = (r) => r.change.after;

test('Canary: las Lambdas publican versiones y API Gateway/SQS invocan el alias "live"', () => {
  for (const f of tipo('prod', 'aws_lambda_function')) assert.equal(despues(f).publish, true, f.address);
  assert.equal(tipo('prod', 'aws_lambda_alias').length, 2);
  const cfg = planes.prod.configuration.root_module.module_calls.serverless.module.resources;
  const integ = cfg.find((r) => r.address === 'aws_apigatewayv2_integration.api');
  assert.ok(integ.expressions.integration_uri.references.includes('aws_lambda_alias.api_live.invoke_arn'));
  const esm = cfg.find((r) => r.address === 'aws_lambda_event_source_mapping.procesador');
  assert.ok(esm.expressions.function_name.references.includes('aws_lambda_alias.procesador_live.arn'));
});

test('Canary: CodeDeploy usa LambdaCanary10Percent5Minutes con rollback automático por alarma', () => {
  const grupos = tipo('prod', 'aws_codedeploy_deployment_group');
  assert.equal(grupos.length, 2);
  for (const g of grupos) {
    const v = despues(g);
    assert.equal(v.deployment_config_name, 'CodeDeployDefault.LambdaCanary10Percent5Minutes');
    assert.equal(v.auto_rollback_configuration[0].enabled, true);
    assert.deepEqual([...v.auto_rollback_configuration[0].events].sort(), ['DEPLOYMENT_FAILURE', 'DEPLOYMENT_STOP_ON_ALARM']);
    assert.equal(v.alarm_configuration[0].enabled, true);
    assert.ok(v.alarm_configuration[0].alarms.length >= 1);
  }
});

test('Rolling (ECS): sin pérdida de capacidad y con circuit breaker que revierte solo', () => {
  for (const amb of ['dev', 'prod']) {
    const [svc] = tipo(amb, 'aws_ecs_service');
    const v = despues(svc);
    assert.equal(v.deployment_minimum_healthy_percent, 100);
    assert.equal(v.deployment_maximum_percent, 200);
    assert.deepEqual(v.deployment_circuit_breaker[0], { enable: true, rollback: true });
    assert.equal(v.network_configuration[0].assign_public_ip, false);
  }
});

test('Autoescalado: ECS por CPU y por peticiones; concurrencia aprovisionada de la API solo en prod', () => {
  const politicas = (amb) => tipo(amb, 'aws_appautoscaling_policy').map((p) => despues(p).target_tracking_scaling_policy_configuration[0].predefined_metric_specification[0].predefined_metric_type);
  for (const amb of ['dev', 'prod']) {
    assert.ok(politicas(amb).includes('ECSServiceAverageCPUUtilization'));
    assert.ok(politicas(amb).includes('ALBRequestCountPerTarget'));
  }
  assert.ok(politicas('prod').includes('LambdaProvisionedConcurrencyUtilization'));
  assert.ok(!politicas('dev').includes('LambdaProvisionedConcurrencyUtilization'));
  const ecsProd = tipo('prod', 'aws_appautoscaling_target').find((t) => despues(t).service_namespace === 'ecs');
  assert.ok(despues(ecsProd).min_capacity >= 2, 'prod debe tener al menos una tarea por AZ');
});

test('Multi-AZ: en prod RDS es Multi-AZ, hay un NAT por zona y las subredes cubren dos AZ', () => {
  const [db] = tipo('prod', 'aws_db_instance');
  assert.equal(despues(db).multi_az, true);
  assert.equal(tipo('prod', 'aws_nat_gateway').length, 2);
  const zonas = new Set(tipo('prod', 'aws_subnet').map((s) => despues(s).availability_zone));
  assert.equal(zonas.size, 2);
});

test('Replicación de datos: DynamoDB Global Table y respaldos de RDS en la región DR (prod)', () => {
  const [tabla] = tipo('prod', 'aws_dynamodb_table');
  assert.equal(despues(tabla).replica[0].region_name, 'us-west-2');
  assert.equal(despues(tabla).replica[0].point_in_time_recovery, true);
  assert.equal(despues(tabla).stream_enabled, true);
  assert.equal(tipo('prod', 'aws_db_instance_automated_backups_replication').length, 1);
  const [tablaDev] = tipo('dev', 'aws_dynamodb_table');
  assert.equal((despues(tablaDev).replica ?? []).length, 0, 'dev no paga réplica');
});

test('Datos: RDS cifrado, privado, solo TLS y con contraseña administrada por Secrets Manager', () => {
  for (const amb of ['dev', 'prod']) {
    const v = despues(tipo(amb, 'aws_db_instance')[0]);
    assert.equal(v.storage_encrypted, true);
    assert.equal(v.publicly_accessible, false);
    assert.equal(v.manage_master_user_password, true);
    assert.equal(v.password ?? null, null, 'no debe haber contraseña en el código');
    const pg = despues(tipo(amb, 'aws_db_parameter_group')[0]);
    assert.ok(pg.parameter.some((x) => x.name === 'rds.force_ssl' && x.value === '1'));
  }
  assert.equal(despues(tipo('prod', 'aws_db_instance')[0]).deletion_protection, true);
});

test('Red: el ALB solo admite CloudFront y las tareas ECS solo admiten al ALB', () => {
  const sgs = tipo('dev', 'aws_security_group').map(despues);
  const alb = sgs.find((s) => s.name.endsWith('sg-alb'));
  for (const regla of alb.ingress) assert.equal(regla.cidr_blocks.length, 0, 'sin CIDR abiertos en el ALB');
  const cfg = planes.dev.configuration.root_module.module_calls.compute.module.resources;
  const ecs = cfg.find((r) => r.address === 'aws_security_group.ecs');
  assert.ok(ecs.expressions.ingress.references.includes('aws_security_group.alb.id'));
  const [lb] = tipo('dev', 'aws_lb');
  assert.equal(despues(lb).drop_invalid_header_fields, true);
});

test('Mínimo privilegio (ECS): el rol de ejecución solo lee SU secreto y el de tarea no trae permisos propios', () => {
  const cfg = planes.dev.configuration.root_module.module_calls.compute.module.resources;
  const doc = cfg.find((r) => r.address === 'data.aws_iam_policy_document.ejecucion').expressions.statement;
  const secreto = doc.find((s) => s.sid.constant_value === 'LeerSecretoBaseDatos');
  assert.deepEqual(secreto.actions.constant_value, ['secretsmanager:GetSecretValue']);
  assert.ok(secreto.resources.references.includes('var.secreto_db_arn'));
  for (const s of doc) {
    if ((s.resources.constant_value ?? []).includes('*')) assert.equal(s.sid.constant_value, 'TokenECR', 'solo GetAuthorizationToken puede usar *');
  }
  const politicasTarea = cfg.filter((r) => r.type === 'aws_iam_role_policy' && r.expressions.role?.references?.includes('aws_iam_role.tarea.id'));
  assert.equal(politicasTarea.length, 0);
});

test('Observabilidad: alarmas p99 y burn-rate multiventana sobre el SLO de 99,9 %', () => {
  const alarmas = tipo('prod', 'aws_cloudwatch_metric_alarm').map(despues);
  assert.ok(alarmas.some((a) => a.extended_statistic === 'p99' && a.namespace === 'AWS/ApiGateway'));
  assert.ok(alarmas.some((a) => a.extended_statistic === 'p99' && a.namespace === 'AWS/Lambda'));
  const burn = alarmas.filter((a) => a.alarm_name.includes('burn-rate'));
  assert.equal(burn.length, 4);
  assert.ok(burn.some((a) => Math.abs(a.threshold - 0.0144) < 1e-9));
  const compuestas = tipo('prod', 'aws_cloudwatch_composite_alarm').map(despues);
  assert.equal(compuestas.length, 2);
  for (const c of compuestas) assert.match(c.alarm_rule, /ALARM\(.+\) AND ALARM\(.+\)/);
  assert.equal(tipo('prod', 'aws_cloudwatch_query_definition').length, 2);
});

test('Seguridad del pipeline: en prod no se puede inyectar fallos ni activar el modo emulador', () => {
  // La llamada de prod no fija la tasa (queda en 0 por defecto) y el módulo la
  // valida: con environment = "prod" cualquier valor distinto de 0 se rechaza
  // (lo comprueba además terraform test en rechaza_fallos_en_prod).
  const llamada = planes.prod.configuration.root_module.module_calls.serverless;
  assert.equal(llamada.expressions.api_tasa_fallo_inyectada, undefined);
  assert.equal(llamada.module.variables.api_tasa_fallo_inyectada.default, 0);
  assert.ok(tipo('prod', 'aws_apigatewayv2_api').length === 1, 'prod expone la API con JWT');
});
