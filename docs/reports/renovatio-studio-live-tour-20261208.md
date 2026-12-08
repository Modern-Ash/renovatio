# Recorrido grabado de Renovatio Studio

Fecha: 2026-12-08. Versión: `main` en `cbfb0794` (PR #329 integrado).

[Ver película MP4](renovatio-studio-live-tour-20261208.mp4) · [Fotograma de Domain](renovatio-studio-live-tour-20261208.png)

La grabación dura 48 segundos, a 1920 × 1080. Muestra la aplicación Theia compilada de este commit en `127.0.0.1:32123` y la API Spring Boot real en `127.0.0.1:18080`. Playwright sólo controla el navegador y graba su pantalla; no intercepta ni simula las respuestas HTTP. El workspace temporal contiene [`ORDERS.cbl`](../../renovatio-llm/evaluation/fixtures/ORDERS.cbl), un programa COBOL sintético versionado para la evaluación de relaciones.

## Secuencia

1. Project: fuente y explorador del workspace.
2. Analysis: ejecución real del parser. Resultado: 1 programa, 1 archivo fuente y 0 propuestas LLM encoladas.
3. Domain: revisión 1, 8 nodos y 7 relaciones deterministas; vistas UML, DER y lista, con procedencia del fuente.
4. Architecture, AI, Changes y Equivalence: navegación por las áreas disponibles.

La cola de sugerencias está vacía porque los modelos COBOL siguen desactivados según [el gate](issue-320-domain-relations-model-gate.md). La película no presenta una propuesta simulada como si hubiera sido generada por un modelo activo.

## Reproducción

El guion está en [`record-studio-live-tour.mjs`](../../renovatio-workbench/scripts/record-studio-live-tour.mjs). Requiere Node 24.20.0, Chromium, Workbench compilado, API local y un proyecto llamado `Orders lookup · live demo` que apunte al fixture anterior. Los puertos y el archivo de salida se pueden ajustar con `RENOVATIO_TOUR_URL`, `RENOVATIO_TOUR_PROJECT` y `RENOVATIO_TOUR_OUTPUT`.

En esta máquina, las dependencias nativas `drivelist` y `keytar` se copiaron de una instalación local de las mismas versiones de paquete después de `npm ci --ignore-scripts --offline`; el build del Workbench y el paquete de la API se generaron desde el commit indicado. La base SQLite, el proyecto y el workspace de la demostración están bajo `/tmp/renovatio-studio-film`. La API se arrancó con una sola conexión Hikari y origen permitido sólo para `127.0.0.1:32123`.

Un primer intento con el corpus CardDemo completo llegó a 12 612 nodos y encontró `SQLITE_BUSY` con el pool SQLite predeterminado. Por eso la grabación usa un único programa para mostrar el flujo sin esa carga; el comportamiento de CardDemo completo merece una investigación de rendimiento y concurrencia por separado.
