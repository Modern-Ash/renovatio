# Renovatio Studio: estado tras integrar sugerencias de relaciones

Fecha de comprobación: 2026-12-08. Código revisado: `main` en `f2f0c591` (merge de #328).

## Código integrado

El epic [#314](https://github.com/Modern-Ash/renovatio/issues/314) está cerrado. El análisis COBOL crea primero el Domain Model determinista y sólo intenta propuestas de relación cuando el proyecto y el cache promovido están configurados. Studio muestra las propuestas en Domain, permite abrir la evidencia COBOL y aceptar, corregir o rechazar con control de revisión; Analysis muestra la cantidad encolada y los diagnósticos. La vista AI conserva el historial. Los tests de [#319](issue-319-relation-suggestions-e2e.md) cubren ese flujo con fixtures y un envelope promovido en memoria.

El gate de [#320](issue-320-domain-relations-model-gate.md) mantiene desactivados los dos modelos COBOL locales. En la corrida CPU de seis casos, ninguno devolvió una respuesta completa dentro de 35 segundos. Esa medición no compara calidad semántica y no habilita inferencia en vivo.

## Instancia local observada

| Componente | Observación | Consecuencia |
| --- | --- | --- |
| Theia/Studio `127.0.0.1:3000` | HTTP 200; `bundle.js` y `bundle.css` tienen `Last-Modified: 2026-09-20`; el bundle servido no contiene los textos `Relation suggestions` ni `Correct proposed relation`. | La instancia local sirve un build anterior al flujo nuevo. No permite revisar visualmente la UI mergeada. |
| API `127.0.0.1:8080` | Conexión rechazada. | La instancia local no puede cargar proyectos, análisis o decisiones reales desde el backend predeterminado. |
| Dashboard `127.0.0.1:5173` | Conexión rechazada. | El enlace al dashboard predeterminado no está disponible en esta sesión. |

La inspección de browser UI no estuvo disponible en esta sesión porque el host de acceso al navegador devolvió `The browser access host is unavailable`. Por eso esta comprobación combina HTTP, bundle y pruebas; no afirma una inspección visual de la pantalla actual.

## Verificación

- En el worktree limpio del merge, `npm test` del Workbench pasó (1 suite de contratos). Para instalar dependencias en el entorno local se usó `npm ci --ignore-scripts --offline` con Node 24.20.0 y npm 11.19.0. El `npm ci` con scripts falló porque falta `libsecret-1` para compilar `keytar`; esto limita el build local en este host.
- El PR [#328](https://github.com/Modern-Ash/renovatio/pull/328) pasó CI, guardrails offline, gates de Theia y validación de modernización en el último commit. CI incluye las cuatro pruebas del gate de modelos y el chequeo del corpus.
- El [reporte #319](issue-319-relation-suggestions-e2e.md) registra 13 tests Java y 6 pruebas de navegador para el flujo de sugerencias; esas pruebas usan backend simulado o caché promovido en memoria y no constituyen una prueba de un modelo activo en la instancia local.

## Para comprobar Studio en vivo

Construir y arrancar la versión mergeada del Workbench con Node 24.20.0 y las dependencias nativas requeridas, y levantar el API en `:8080` con un proyecto de prueba. Las propuestas reales requieren un envelope previamente promovido y la configuración de proyecto descrita en [el contrato del productor](../specs/domain-relation-analysis-producer.md). No habilitar XMAiNframe ni Qwen COBOL por defecto hasta que superen el gate en el hardware objetivo y se midan decisiones humanas.

## Actualización: instancia nueva y grabación

Se levantó el build mergeado y una API aislada en `127.0.0.1:32123` y `127.0.0.1:18080` para un proyecto COBOL pequeño. El análisis y Domain Model funcionaron con datos reales del parser; ver [película y condiciones de reproducción](renovatio-studio-live-tour-20261208.md). La instancia antigua en `:3000` no fue reemplazada.
