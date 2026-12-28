# Plan de Implementación Consensuado: Cálculo Estimado de Tiempo Restante Adaptativo con Filtrado de Outliers

> **Estado:** Consensuado y Aprobado tras Auditoría Técnica de DeepSeek (`AUDITORIA_PLAN_CALCULO_TIEMPO_RESTANTE.md`).

---

## 1. Principios del Consenso Técnico

Tras la auditoría exhaustiva de DeepSeek, se han incorporado las siguientes remediaciones críticas antes de la implementación:

1. **Alineación de Metadatos y Origen (`paceFactor`):**
   - Se enriquece el registro de sesión archivada (`executeDayArchive` y `watch_bridge`) con:
     `mode: isExpressMode ? 'express' : 'full'`, `plannedSets`, `completedSets`, `durationSource: 'measured'`, `durationScope`.
   - Solo se comparan sesiones del **mismo modo** (`full` con `full`, `express` con `express`).
   - El calentamiento inicial queda separado de la base variable: el `paceFactor` solo calibra el tiempo de trabajo y descanso variable.
   - Sesiones legacy sin metadatos no contaminan el factor (fallback seguro a `paceFactor = 1.0` hasta tener al menos 3 sesiones medidas del mismo modo).
2. **`withoutSupersets` como hipótesis de visualización, no de calibración:**
   - El `paceFactor` se calcula una única vez a partir del modo de entreno real. Ese mismo factor se aplica tanto a la proyección con superseries (`SS`) como a la alternativa sin superseries (`NoSS`).
3. **Cero regresiones en Tests Existentes y VM Mocks:**
   - `getEstimatedExitTime` incluye guards defensivos (`typeof calculatePendingWorkoutSeconds === 'function'`, etc.). Si los nuevos helpers no están en el contexto de ejecución (como en los tests con VM sandbox de `coach_mascot_test.js` o `duration_supersets_test.js`), se activa el fallback lineal exacto existente.
   - No se altera la versión de caché PWA `rev55` que `coach_mascot_test` comprueba de forma estricta.
4. **Fidelidad Absoluta en Biseries vs Superseries:**
   - Implementación ronda a ronda diferenciada:
     - Superserie: trabajo A + trabajo B + `pairRest` al final de la ronda.
     - Biserie: trabajo A + `pairRest` + trabajo B + `pairRest` (reproduciendo con exactitud la lógica de `index.html:12055-12057`).
5. **Corrección de Conteo de Descansos y Calentamiento:**
   - Descansos pendientes para un slot con $N$ series y $d$ hechas: `d === 0 ? Math.max(0, N - 1) : (N - d)`.
   - Calentamiento: se añade únicamente si no hay sesión iniciada y $done = 0$.
   - Fórmula: $\text{remainingSeconds} = \text{warmupSeconds} + \text{variableSeconds} \times \text{paceFactor}$.
6. **Muestra Mínima ($K \ge 3$), Shrinkage y Bounds Dinámicos:**
   - Se exige $K \ge 3$ sesiones válidas y medidas para activar el factor.
   - Aplicación de shrinkage hacia 1.0 según tamaño de muestra: $\text{confidence} = \min(0.8, K / (K + 2))$.
   - Descarte estadístico con Mediana y MAD. Bounds dinámicos según la duración teórica del día.
7. **Progreso Idempotente y Robusto:**
   - `getDayProgress` unifica las marcas del DOM y `workoutState.completed` mediante unión de conjuntos capeada por slot.
8. **Optimización de Ticker (Cero Jank en Móvil):**
   - Caché en memoria del `paceFactor` invalidada por `sessionsRevision`.
   - Reutilización de un único `exitInfo` por tick de 1s para evitar dobles cálculos entre la cabecera y el coach.
9. **Persistencia e Importación Segura:**
   - `sanitizeImportedState` ampliado para conservar los metadatos nuevos (`mode`, `plannedSets`, `completedSets`, `durationSource`).

---

## 2. Arquitectura de Componentes

```mermaid
flowchart TD
    subgraph Estado ["1. Entrada & Estado"]
        DOM["DOM (.exercise-card, .set-row.done)"]
        State["workoutState.completed"]
        Sessions["workoutState.sessions (Historial)"]
    end

    subgraph Progreso ["2. Progreso Unificado"]
        ProgressFn["getDayProgress(dayId, isExpress)"]
        DOM --> ProgressFn
        State --> ProgressFn
    end

    subgraph Coste ["3. Coste Analítico Específico"]
        PendingFn["calculatePendingWorkoutSeconds(dayId, options)"]
        ProgressFn --> PendingFn
        Catalog["EXERCISE_CATALOG (metricType, rest)"] --> PendingFn
        Slots["ROUTINE_SLOTS (pairType, pairRest)"] --> PendingFn
    end

    subgraph Historial ["4. Calibración Robusta (Anti-Outliers)"]
        PaceFn["getHistoricalDayPaceFactor(dayId, mode)"]
        Sessions --> PaceFn
        Filter["Filtros: mode, measured, >=90% sets, K>=3, Mediana/MAD"] --> PaceFn
    end

    subgraph Salida ["5. Proyección Final"]
        ExitTime["getEstimatedExitTime(dayId, now, withoutSupersets)"]
        PendingFn --> ExitTime
        PaceFn --> ExitTime
        ExitTime --> HeaderUI["Cabecera & Cronómetro"]
        ExitTime --> MascotUI["Coach Mascota"]
    end
```

---

## 3. Implementación Paso a Paso

1. **Paso 1: Persistencia y Metadatos en `index.html`:**
   - Añadir `mode`, `plannedSets`, `completedSets`, `durationSource: 'measured'` en `executeDayArchive` y `sanitizeImportedState`.
2. **Paso 2: Helpers Puros de Progreso y Coste Temporal:**
   - `getDayProgress(dayId, isExpress)`
   - `getSlotWorkSeconds(slotId, exId)`
   - `getSlotRestSeconds(dayId, slotId, exId, withoutSupersets)`
   - `calculatePendingWorkoutSeconds(dayId, options)`
3. **Paso 3: Motor Estadístico de Factor de Ritmo:**
   - `sessionsRevision` e invalidación al archivar, editar o importar sesiones.
   - `getHistoricalDayPaceFactor(dayId, mode)` con caché, filtros de integridad y shrinkage.
4. **Paso 4: Integración en `getEstimatedExitTime`:**
   - Respeto a interfaces existentes con guards defensivos para tests.
   - Optimización de `runSessionTimerTicker` para no duplicar llamadas.
5. **Paso 5: Batería de Pruebas:**
   - Crear `tests/adaptive_remaining_time_test.js` cubriendo paridad, no linealidad, outliers y resiliencia.
   - Ejecutar la suite completa de 29 tests para garantizar 100% éxito.
