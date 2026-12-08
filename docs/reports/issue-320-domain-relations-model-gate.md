# Gate de modelos para relaciones COBOL (`cobol.domain.entities.v1`)

Fecha: 2026-12-08. Issue: #320.

## Decisión

Mantener **desactivados** `xmainframe-7b:q4_k_m` y `sammcj/qwen2.5-cobol-coder-7b-instruct:q6_k` para sugerencias de relaciones. Ninguno entregó una respuesta completa dentro del presupuesto de 35 segundos en los seis casos. El fallback determinista se abstiene de proponer relaciones y sigue siendo la opción segura; no sustituye la cobertura positiva buscada.

Esta ejecución mide la viabilidad operativa en esta máquina y configuración. Los timeouts no permiten afirmar que un modelo sea semánticamente mejor que otro, ni permiten observar inversiones de dirección o evidencia inventada. No hubo propuestas válidas para someter a revisión humana; aceptación, corrección, rechazo y tiempo de revisión quedan sin medir.

## Alcance y material reproducible

- [Corpus independiente](../../renovatio-llm/evaluation/domain-relations-v1.json): seis casos (dos positivos, cuatro de abstención), uno extraído de CardDemo y cinco fixtures sintéticos con líneas de fuente. Ninguna entrada coincide con el few-shot del prompt. Cubre enlace correcto, alias de un dataset físico, ausencia de MOVE, MOVE a campo sin clave y clave compartida ambigua.
- [Gate versionado](../../renovatio-llm/evaluation/domain-relations-gate-v1.json): exige al menos cinco casos, cero errores críticos, 100 % JSON válido, 100 % de acierto positivo, 100 % de abstención negativa, p95 <= 30 s, revisión humana registrada y <= 120 s por propuesta. Sólo permite `shadow`; ante cualquier falla decide `disabled`.
- [Evaluador](../../renovatio-llm/scripts/evaluate_domain_relations.py): verifica esquema, endpoints, dirección, campos, claves y ruta de MOVE; conserva respuesta cruda, estado, latencia, hashes y decisión. El evaluador es una preselección: cualquier activación futura también debe atravesar la validación del adaptador Java de producción.
- [Datos crudos y manifiesto](issue-320-domain-relations-raw/manifest.json), [resumen calculado](issue-320-domain-relations-raw/summary.json). Cada combinación modelo/caso tiene su propio JSON en ese directorio.

## Ejecución

Ollama 0.35.0, Python 3.14.4, PyYAML 6.0.3, jsonschema 4.26.0, AMD Ryzen 7 8845HS (16 CPU lógicos), RTX 4060 Laptop (8188 MiB, cerca de 1299 MiB libres). Se usó una instancia Ollama aislada en `127.0.0.1:14567`, con CPU forzada (`CUDA_VISIBLE_DEVICES=-1`, `OLLAMA_NUM_GPU=0`) y el mismo prompt, corpus, temperatura 0, límite de 320 tokens y timeout de 35 s para ambos modelos. La GPU se excluyó para evitar que la memoria disponible favoreciera a un modelo; por ello la conclusión de latencia corresponde a CPU.

Modelos locales identificados por digest completo en el manifiesto. Referencias de distribución: [XMAiNframe en Hugging Face](https://huggingface.co/Fsoft-AIC/XMAiNframe-instruct-7b) y [Qwen COBOL en Ollama](https://ollama.com/sammcj/qwen2.5-cobol-coder-7b-instruct).

```bash
python3 -m pip install -r renovatio-llm/evaluation/requirements.txt
python3 renovatio-llm/scripts/evaluate_domain_relations.py \
  xmainframe-7b:q4_k_m sammcj/qwen2.5-cobol-coder-7b-instruct:q6_k \
  --endpoint http://127.0.0.1:14567/api/chat \
  --timeout 35 --num-predict 320 \
  --output renovatio-llm/target/domain-relations-evaluation
python3 -m unittest discover -s renovatio-llm/evaluation -p 'test_*.py' -v
```

El corpus, prompt, esquema y gate están fijados con SHA-256 en `manifest.json`. Para recalcular puntuaciones de las respuestas guardadas se puede ejecutar el mismo comando con `--score-existing`; esto comprueba el hash de cada entrada antes de puntuar. Una corrida futura que llegue a propuestas debe pasar `--human-decisions` con decisiones y segundos de revisión observados.

## Resultados

| Alternativa | Respuestas completas / 6 | JSON válido | Acierto positivo | Abstención negativa | p95 | Revisión humana | Gate |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- |
| XMAiNframe | 0 | 0 % | 0 / 2 | 0 / 4 | 35.055 s | Sin propuestas | `disabled` |
| Qwen COBOL | 0 | 0 % | 0 / 2 | 0 / 4 | 35.037 s | Sin propuestas | `disabled` |
| Fallback determinista (abstención) | 6 | 100 % | 0 / 2 | 4 / 4 | 0 s (simulado) | Sin propuestas | Sin promoción |

Los ceros de acierto de los LLM incluyen timeouts: no son una calificación de sus respuestas semánticas. El fallback es una referencia de abstención generada por el evaluador; sus 0 s no miden la latencia de la aplicación completa. Ningún error crítico fue observado porque no hubo salida evaluable. Esto tampoco demuestra ausencia de errores críticos.

## Próxima condición de activación

Repetir con hardware o presupuesto que produzca salidas completas, sin reutilizar el corpus few-shot como prueba de generalización. Revisar cada propuesta con una persona y registrar aceptación, corrección, rechazo y segundos. Sólo considerar `shadow` si se cumplen todos los umbrales del gate para este prompt y digest concretos; una decisión de producción requiere después la validación del adaptador Java y sus controles existentes.
