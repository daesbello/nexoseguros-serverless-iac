# Registro de decisiones de arquitectura (ADR)

Formato breve: contexto → decisión → consecuencias.

## ADR-01. Cotización asíncrona con SQS + Lambda

- **Contexto:** en la Entrega 1, el contenedor ECS esperaba a todas las aseguradoras. Una aseguradora lenta agotaba los hilos, y los picos de SOAT obligaban a sobredimensionar.
- **Decisión:** la API responde `202` con un radicado y el cálculo pasa a una cola SQS que consume una Lambda.
- **Consecuencias:** el pico queda amortiguado en la cola (*queue-based load leveling*). El cliente consulta el estado con `GET`, así que el flujo pasa a ser de consistencia eventual.

## ADR-02. DynamoDB para el estado y la idempotencia, RDS como sistema de registro

- **Contexto:** Lambda escala a decenas de ejecuciones y abriría demasiadas conexiones a PostgreSQL.
- **Decisión:** usar DynamoDB on-demand para el estado y las claves de idempotencia. ECS sincroniza RDS a partir del evento.
- **Alternativa descartada:** RDS Proxy, por su costo por hora y porque acopla la Lambda a la base relacional.

## ADR-03. API Gateway HTTP API con autorizador JWT de Cognito

- **Decisión:** usar HTTP API, no REST API. Es más barato (USD 1 por millón) y tiene autorizador JWT nativo y *throttling* por ruta.
- **Consecuencias:** no tiene *usage plans* ni API keys por cliente. El límite por IP queda en WAF.

## ADR-04. Lambda API fuera de la VPC y procesador dentro

- **Decisión:** la API solo usa servicios administrados de AWS, así que va fuera de la VPC (menos *cold start*, sin ENI). El procesador va en las subredes privadas para salir por el NAT con IP fija, que las aseguradoras tienen en su lista blanca.

## ADR-05. Idempotencia en dos puntos

- **Decisión:** en la API, `Idempotency-Key` + huella SHA-256 del cuerpo + transacción condicional. En el procesador, transición de estado condicional con *lease*. Los eventos llevan el radicado como identificador estable.
- **Consecuencias:** la entrega *al menos una vez* de SQS y EventBridge se convierte en un procesamiento *efectivamente una vez*.

## ADR-06. Topes de concurrencia (15 en el procesador)

- **Decisión:** `maximum_concurrency = 15` con lotes de 5 y unos 1,8 s por lote, lo que da unos 41,7 mensajes por segundo.
- **Verificación:** `npm run pico`. El ritmo sostenido es de 42,5 rps por aseguradora y la ráfaga máxima de 45, por debajo del límite supuesto de 50. La espera máxima es de 4,4 minutos.

## ADR-07. arm64 (Graviton) y Node.js 22

- **Decisión:** usar arm64 y Node.js 22. El costo por GB-s es cerca de un 20 % menor y el SDK v3 ya viene en el runtime, lo que deja un paquete de unos 20 KB.

## ADR-08. Evidencia sin cuenta de AWS: plan offline, `terraform test` y LocalStack 4.4.0

- **Contexto:** no hay cuenta de AWS para el curso y no deben crearse recursos con costo.
- **Decisión:** usar un plan con backend local y credenciales de marcador, `mock_provider` para las pruebas de Terraform y LocalStack 4.4.0 (Community, sin token) para la integración.
- **Consecuencias:** se agregan la variable `emulador_local` y `timeout_procesador` al módulo. API Gateway v2, Cognito, VPC e IAM efectivo quedan sin verificar en el emulador.

## ADR-09. Observabilidad con logs JSON + EMF

- **Decisión:** cada evento se escribe como una línea JSON con `correlation_id`. Las métricas de negocio se emiten en EMF, sin llamadas a `PutMetricData`.
- **Consecuencias:** las métricas personalizadas son el costo fijo más alto (unos USD 6 al mes por 20 métricas), así que se limita la cardinalidad de las dimensiones.

---

# Decisiones de la Entrega 3 (Unidad 4)

## ADR-10. Canary para Lambdas, rolling update para ECS y sin Blue-Green

- **Contexto:** hay que liberar cambios sin que un defecto afecte a todos los clientes.
- **Decisión:** las Lambdas usan versiones inmutables, un alias `live` y CodeDeploy `LambdaCanary10Percent5Minutes` con rollback por alarmas (errores y p99). ECS usa rolling update (100 % / 200 %) con *circuit breaker*.
- **Descartado:** Blue-Green, porque duplica el entorno (incluido el ALB) y expone al 100 % del tráfico al conmutar.
- **Verificación:** el simulacro del pipeline revierte una versión con 30 % de fallos en el paso del 10 %.

## ADR-11. Concurrencia aprovisionada en la API (reconsidera ADR-04/E2)

- **Contexto:** la prueba de carga mostró que el p99 está dominado por *cold starts*.
- **Decisión:** en prod, la API tiene concurrencia aprovisionada de 2 a 20 con *target tracking* al 70 % y un escalado programado para la campaña SOAT.

## ADR-12. Réplica multirregión de datos (us-west-2)

- **Decisión:** usar DynamoDB Global Table y replicar los respaldos automáticos de RDS hacia la región DR, cada uno con su propia llave KMS.
- **Consecuencias:** el RPO regional baja de 24 h a minutos. La recuperación sigue un *runbook* con un RTO objetivo menor a 4 h; no hay *failover* activo-activo del cómputo.

## ADR-13. Staging en LocalStack dentro del pipeline

- **Decisión:** cada *push* despliega en un LocalStack limpio y ejecuta canary, e2e, carga y simulacro de rollback.
- **Consecuencias:** se obtiene evidencia de despliegue real sin costo. Quedan limitaciones del emulador: no hay CodeDeploy ni IAM efectivo, y `UpdateAlias` con pesos falla (el script recrea el alias solo en el emulador).

## ADR-14. Excepciones de seguridad como código

- **Decisión:** Checkov bloquea el pipeline. Las excepciones viven en `infra/.checkov.yaml`, cada una con su justificación y revisión trimestral.
- **Consecuencias:** cualquier hallazgo nuevo detiene la entrega. Una excepción es una decisión visible y revisable, no un silencio.
