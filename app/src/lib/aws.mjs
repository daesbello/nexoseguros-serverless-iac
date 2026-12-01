// Archivo: app/src/lib/aws.mjs
// Adaptadores reales sobre AWS SDK for JavaScript v3 (incluido en el runtime
// nodejs22.x de Lambda, por eso no se empaqueta). Los clientes se crean una vez
// por entorno de ejecución y se reutilizan entre invocaciones ("warm start").

import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import {
  DynamoDBDocumentClient,
  TransactWriteCommand,
  GetCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { ErrorTransitorio } from './errores.mjs';

const { TABLA, COLA_URL, BUS_NOMBRE, SECRETO_ARN } = process.env; // solo nombres/ARN, nunca secretos
const TTL_IDEMPOTENCIA_S = 24 * 3600;
const TTL_CACHE_SECRETO_MS = 5 * 60 * 1000;

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
  marshallOptions: { removeUndefinedValues: true },
});

export function crearRepoDynamo() {
  const esCondicional = (e) =>
    e.name === 'ConditionalCheckFailedException' ||
    (e.name === 'TransactionCanceledException' &&
      e.CancellationReasons?.some((r) => r.Code === 'ConditionalCheckFailed'));

  return {
    async registrarSolicitud({ claveIdem, huella, radicado, propietario, solicitud, ahora }) {
      const expira = Math.floor(ahora.getTime() / 1000) + TTL_IDEMPOTENCIA_S;
      try {
        // Los dos ítems se escriben de forma atómica: o ambos o ninguno.
        await ddb.send(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: TABLA,
                  Item: { pk: claveIdem, radicado, huella, creado: ahora.toISOString(), expira_en: expira },
                  ConditionExpression: 'attribute_not_exists(pk)',
                },
              },
              {
                Put: {
                  TableName: TABLA,
                  Item: {
                    pk: `SOL#${radicado}`,
                    radicado,
                    propietario,
                    ramo: solicitud.ramo,
                    solicitud,
                    estado: 'RECIBIDA',
                    encolado: false,
                    eventoPublicado: false,
                    version: 1,
                    actualizado: ahora.toISOString(),
                  },
                  ConditionExpression: 'attribute_not_exists(pk)',
                },
              },
            ],
          }),
        );
        return { creada: true };
      } catch (e) {
        if (!esCondicional(e)) throw e;
        const { Item: idem } = await ddb.send(new GetCommand({ TableName: TABLA, Key: { pk: claveIdem }, ConsistentRead: true }));
        const { Item: sol } = await ddb.send(
          new GetCommand({ TableName: TABLA, Key: { pk: `SOL#${idem.radicado}` }, ConsistentRead: true }),
        );
        return { creada: false, existente: { ...idem, encolado: sol?.encolado, solicitud: sol?.solicitud } };
      }
    },

    async marcarEncolado(radicado) {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLA,
          Key: { pk: `SOL#${radicado}` },
          UpdateExpression: 'SET encolado = :t',
          ExpressionAttributeValues: { ':t': true },
        }),
      );
    },

    async obtenerSolicitud(radicado) {
      const { Item } = await ddb.send(new GetCommand({ TableName: TABLA, Key: { pk: `SOL#${radicado}` } }));
      return Item;
    },

    // Toma con bloqueo optimista (lease): solo una ejecución procesa el radicado.
    async tomarSolicitud(radicado, { ahora, leaseMs, ejecucion }) {
      try {
        const { Attributes } = await ddb.send(
          new UpdateCommand({
            TableName: TABLA,
            Key: { pk: `SOL#${radicado}` },
            UpdateExpression: 'SET estado = :proc, bloqueadoPor = :ej, bloqueoHasta = :hasta ADD #v :uno',
            ConditionExpression:
              'attribute_exists(pk) AND (estado IN (:rec, :rein, :fall) OR (estado = :proc AND bloqueoHasta < :ahora))',
            ExpressionAttributeValues: {
              ':proc': 'EN_PROCESO',
              ':rec': 'RECIBIDA',
              ':rein': 'REINTENTANDO',
              ':fall': 'FALLIDA',
              ':ej': ejecucion,
              ':ahora': ahora.toISOString(),
              ':hasta': new Date(ahora.getTime() + leaseMs).toISOString(),
              ':uno': 1,
            },
            ExpressionAttributeNames: { '#v': 'version' }, // nombre protegido
            ReturnValues: 'ALL_NEW',
          }),
        );
        return { resultado: 'TOMADA', item: Attributes };
      } catch (e) {
        if (!esCondicional(e)) throw e;
        const item = await this.obtenerSolicitud(radicado);
        if (!item) return { resultado: 'NO_EXISTE' };
        if (item.estado === 'EN_PROCESO') return { resultado: 'EN_CURSO' };
        return { resultado: 'YA_PROCESADA', item };
      }
    },

    async completarSolicitud(radicado, { estado, cotizaciones, errores, ejecucion, ahora }) {
      const { Attributes } = await ddb.send(
        new UpdateCommand({
          TableName: TABLA,
          Key: { pk: `SOL#${radicado}` },
          UpdateExpression:
            'SET estado = :e, cotizaciones = :c, errores = :err, actualizado = :a REMOVE bloqueadoPor, bloqueoHasta ADD #v :uno',
          ConditionExpression: 'estado = :proc AND bloqueadoPor = :ej',
          ExpressionAttributeValues: {
            ':e': estado,
            ':c': cotizaciones,
            ':err': errores,
            ':a': ahora.toISOString(),
            ':proc': 'EN_PROCESO',
            ':ej': ejecucion,
            ':uno': 1,
          },
          ExpressionAttributeNames: { '#v': 'version' }, // nombre protegido
            ReturnValues: 'ALL_NEW',
        }),
      );
      return Attributes;
    },

    async registrarFallo(radicado, { estado, errores, ejecucion, ahora }) {
      await ddb
        .send(
          new UpdateCommand({
            TableName: TABLA,
            Key: { pk: `SOL#${radicado}` },
            UpdateExpression: 'SET estado = :e, errores = :err, actualizado = :a REMOVE bloqueadoPor, bloqueoHasta',
            ConditionExpression: 'bloqueadoPor = :ej',
            ExpressionAttributeValues: { ':e': estado, ':err': errores, ':a': ahora.toISOString(), ':ej': ejecucion },
          }),
        )
        .catch((e) => {
          if (!esCondicional(e)) throw e;
        });
    },

    async marcarEventoPublicado(radicado) {
      await ddb.send(
        new UpdateCommand({
          TableName: TABLA,
          Key: { pk: `SOL#${radicado}` },
          UpdateExpression: 'SET eventoPublicado = :t',
          ExpressionAttributeValues: { ':t': true },
        }),
      );
    },
  };
}

export function crearColaSqs() {
  const sqs = new SQSClient({});
  return {
    async enviar(mensaje) {
      const r = await sqs.send(
        new SendMessageCommand({
          QueueUrl: COLA_URL,
          MessageBody: JSON.stringify(mensaje),
          MessageAttributes: { radicado: { DataType: 'String', StringValue: mensaje.radicado } },
        }),
      );
      return r.MessageId;
    },
  };
}

export function crearBusEventBridge() {
  const eb = new EventBridgeClient({});
  return {
    async publicar({ tipo, detalle }) {
      const r = await eb.send(
        new PutEventsCommand({
          Entries: [
            {
              EventBusName: BUS_NOMBRE,
              Source: 'nexoseguros.cotizaciones',
              DetailType: tipo,
              Detail: JSON.stringify(detalle),
            },
          ],
        }),
      );
      // PutEvents puede responder 200 con entradas fallidas: se tratan como transitorias
      if (r.FailedEntryCount > 0) throw new ErrorTransitorio(`PutEvents falló: ${r.Entries[0].ErrorCode}`);
    },
  };
}

// Secreto con las URL y llaves de las aseguradoras. Se cachea en memoria 5 min:
// menos llamadas (costo y latencia) y permite rotación sin redesplegar.
const sm = new SecretsManagerClient({});
let cache = { valor: null, expira: 0 };
async function leerSecreto() {
  if (cache.valor && Date.now() < cache.expira) return cache.valor;
  const r = await sm.send(new GetSecretValueCommand({ SecretId: SECRETO_ARN }));
  cache = { valor: JSON.parse(r.SecretString), expira: Date.now() + TTL_CACHE_SECRETO_MS };
  return cache.valor;
}

export async function crearAseguradorasHttp() {
  const { aseguradoras } = await leerSecreto(); // [{ codigo, url }] (+ apiKey en el secreto)
  return aseguradoras.map(({ codigo }) => ({
    codigo,
    async cotizar(solicitud, { signal }) {
      const conf = (await leerSecreto()).aseguradoras.find((a) => a.codigo === codigo);
      let resp;
      try {
        resp = await fetch(`${conf.url}/tarificacion`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-api-key': conf.apiKey },
          body: JSON.stringify(solicitud),
          signal,
        });
      } catch (e) {
        throw new ErrorTransitorio(`Red/timeout: ${e.message}`, e);
      }
      if (resp.status === 429 || resp.status >= 500) throw new ErrorTransitorio(`HTTP ${resp.status}`);
      if (!resp.ok) throw new Error(`Rechazo de negocio HTTP ${resp.status}`);
      const d = await resp.json();
      return { prima: d.prima, deducible: d.deducible, moneda: 'COP', vigenciaDias: d.vigenciaDias };
    },
  }));
}

export async function crearAdaptadoresApi() {
  return { repo: crearRepoDynamo(), cola: crearColaSqs() };
}

export async function crearAdaptadoresProcesador() {
  return { repo: crearRepoDynamo(), eventos: crearBusEventBridge(), aseguradoras: await crearAseguradorasHttp() };
}
