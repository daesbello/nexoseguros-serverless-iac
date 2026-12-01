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
