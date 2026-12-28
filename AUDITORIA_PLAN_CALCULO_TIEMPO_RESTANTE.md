# Auditoría técnica del `PLAN_CALCULO_TIEMPO_RESTANTE_HISTORICO.md`

**Fecha:** 2026-11-14  
**Alcance:** `index.html`, `storage_format.js`, `watch/app.js`, `watch_bridge.js`, `sw.js` y `tests/*_test.js`.  
**Método:** revisión del código real, simulación numérica de las fórmulas y ejecución de la suite completa.

## 0. Veredicto

**NO-GO en su forma actual.** La dirección del plan es correcta (coste no lineal + calibración histórica robusta), pero hay **5 bloqueantes** y varios riesgos altos que harían que la implementación:

1. Calibre con datos que no son comparables (origen del cronómetro y modo exprés/normal).
2. Rompa tests existentes que el plan declara intocables.
3. Subestime biseries y cometa errores de conteo de descansos/calentamiento.
4. Introduzca trabajo de DOM y de historial dentro del ticker de 1 s sin caché.
5. Pierda los metadatos nuevos al importar/restaurar copias de seguridad.

**Línea base verificada:** `29/29` archivos `tests/*_test.js` pasan en el commit `d0b1eb3`. No hay que “arreglar” tests que ya fallan: el riesgo es que el plan los rompa.

---

## 1. Bloqueantes

### B1. El `paceFactor` compara tiempos con orígenes distintos y modos distintos

**Evidencia:**

- `calculateDayEstimatedDuration()` incluye 6 min de calentamiento (+90 s en Full Body A): `index.html:12024-12025`.
- En móvil, `startSessionTimerIfNeeded()` se dispara al primer input o al marcar la primera serie: `index.html:12498`, `12523`, `12558`. Por tanto, la duración archivada **no incluye** el calentamiento completo.
- En reloj, el cronómetro arranca al iniciar el entreno: `watch/app.js:410`. La duración archivada **sí incluye** ese calentamiento.
- `executeDayArchive()` archiva `durationMinutes` sin guardar si el modo era exprés/normal: `index.html:13318-13327`.
- El reloj archiva con otro formato y otra semántica: `watch_bridge.js:1016-1034`.

**Impacto:** el factor se calcula como `duracionHistorica / duracionTeorica` mezclando:

- sesiones de móvil (sin calentamiento) contra una base teórica que sí lo incluye;
- sesiones de reloj (con calentamiento) contra la misma base;
- sesiones exprés contra la base de modo normal, o al revés.

Un usuario exprés puede acabar con un factor de `~0.67–0.80` aplicado a una sesión normal, o un usuario normal con un factor inflado por una sesión exprés. Esto invalida el objetivo 2.

**Remediación obligatoria:**

1. Guardar metadatos en cada sesión nueva:
   ```js
   {
     mode: isExpressMode ? 'express' : 'full',
     plannedSets: getDayTotalSets(dayId),
     completedSets: totalDone,
     durationScope: 'first-input' | 'session-start',
     durationSource: 'measured' | 'estimated' | 'edited',
     source: 'phone' | 'watch',
     firstSetAt, lastSetAt, pausedMs,
     activeDurationMinutes
   }
   ```
2. Calcular el factor **solo contra sesiones del mismo `mode`**.
3. Normalizar el origen:
   - `first-input`: comparar `durationMinutes` contra `base - warmup`.
   - `session-start`: comparar `durationMinutes - warmup` contra `base - warmup`.
4. Mientras no haya metadatos suficientes, `paceFactor = 1.0`. Es preferible no personalizar a personalizar mal.
5. Las sesiones legacy sin metadatos deben excluirse del factor o entrar con confianza reducida, nunca como si fueran mediciones comparables.

---

### B2. `withoutSupersets` no debe formar parte del factor histórico

El plan propone `getHistoricalDayPaceFactor(dayId, isExpress, withoutSupersets)`. Eso es conceptualmente incorrecto: `withoutSupersets` es una **hipótesis de visualización** (“cuánto tardaría si hiciera las series sin SS”), no un modo en el que el usuario entrenó.

Si el denominador cambia a la base sin SS (57–67 min) mientras el historial se hizo con SS (42–43 min), el factor cae artificialmente a `~0.7`; después se aplica a un cálculo pendiente sin SS y se subestima o sobreestima según el estado.

**Remediación:** el factor debe depender solo de `dayId` y del modo real (`full`/`express`). El cálculo SS/NoSS debe compartir el mismo factor observado y aplicarlo a los segundos pendientes correspondientes.

---

### B3. El plan rompe tests que declara “cero regresiones”

#### B3.1. `tests/coach_mascot_test.js` tiene una aserción exacta incompatible

En `tests/coach_mascot_test.js:253-290`:

- El mock define `calculateDayEstimatedDuration: () => 60`.
- Hay 3 slots de 2 series, 2 series completadas.
- Se espera **exactamente** `remainingMin === 40`, `clock === '10:50'` y `label === '10:50 · ~40 min'`.

Con el nuevo cálculo no lineal, el pendiente real sería aproximadamente:

- slot 1: 1 serie pendiente + descanso + transición;
- slot 2: 1 serie pendiente + descanso + transición;
- slot 3: 2 series pendientes + descanso + transición.

Es decir, del orden de **8 min**, no 40. El test falla si el nuevo algoritmo se ejecuta en ese contexto.

Además, ese test extrae solo `getDayTotalSets`, `getDayCompletedSets` y `getEstimatedExitTime` mediante `extractFunction`, y **no define** `document`, `EXERCISE_CATALOG`, `calculatePendingWorkoutSeconds` ni `getHistoricalDayPaceFactor`. Si `getEstimatedExitTime` llama a esas funciones sin `typeof ... === 'function'`, el VM lanza `ReferenceError`.

#### B3.2. `tests/duration_supersets_test.js` extrae funciones por regex y ejecuta en VM sin DOM

En `tests/duration_supersets_test.js:34` y `114-117`:

- El VM no tiene `document` ni `getMarkupRestSeconds`.
- Se extraen `calculateDayEstimatedDuration`, `getDayTotalSets`, `getDayCompletedSets` y `getEstimatedExitTime`.
- No se cargan los nuevos helpers.

Cualquier referencia directa a `calculatePendingWorkoutSeconds`, `getHistoricalDayPaceFactor` o `EXERCISE_CATALOG` dentro de `getEstimatedExitTime` rompe la extracción/ejecución.

#### B3.3. El test de PWA fija la revisión `rev55`

`tests/coach_mascot_test.js:142-145` exige:

```
vigorexiapp-v1.8.4-rev55
sw.js?v=1.8.4-rev55
```

Si el plan hace “bump de revisión si procede” (`sw.js:1`, `index.html:16945`), ese test falla salvo que se actualice a la vez.

**Remediación:**

1. En `getEstimatedExitTime`, usar guards explícitos:
   ```js
   const pendingFn = (typeof calculatePendingWorkoutSeconds === 'function')
     ? calculatePendingWorkoutSeconds
     : null;
   const paceFn = (typeof getHistoricalDayPaceFactor === 'function')
     ? getHistoricalDayPaceFactor
     : null;
   ```
   Si no existen, conservar la fórmula lineal actual como **fallback de compatibilidad**, no como comportamiento principal.
2. Los nuevos helpers deben ser defensivos incluso cuando se ejecutan solos:
   - `typeof workoutState === 'undefined'` → sesiones vacías.
   - `typeof document === 'undefined'` → sin DOM.
   - `typeof EXERCISE_CATALOG === 'undefined'` → sin catálogo.
   - `typeof ROUTINE_SLOTS === 'undefined'` → retorno seguro.
3. Decidir explícitamente una de estas dos opciones:
   - **Opción A (recomendada):** el test viejo se actualiza para cargar los nuevos helpers y validar el nuevo valor no lineal; se añade un test separado del fallback sin helpers.
   - **Opción B:** se mantiene el resultado lineal cuando no hay historial, pero entonces el objetivo 1 (no lineal) queda desactivado justo en el caso más común y el test no valida la nueva lógica.
4. Actualizar el test de caché junto con `sw.js` y el registro de `index.html`, o no hacer bump en esta iteración.

---

### B4. El plan trata biserie como si fuera superserie

El código real distingue:

- `pairType === 'superserie'`: `numSets * 80 + (numSets - 1) * pairRest + transition` (`index.html:12052-12054`).
- `pairType === 'biserie'`: `numSets * (40 + pairRest + 40 + pairRest) - pairRest + transition` (`index.html:12055-12057`).

La sección 3.2 del plan dice que la ronda dura `(tA + tB + pairRest)` para “Bloque de Superserie / Biserie”. Eso subestima las biseries porque en biserie hay descanso entre A y B, no solo después del bloque.

Ejemplo real: brazos de Full Body A (3 series, `pairRest=45`) tardan ~8,75 min con la fórmula actual; la fórmula unificada del plan da ~7,25 min.

**Remediación:** mantener dos ramas explícitas y simular ronda a ronda:

```js
// superserie
for (let r = 1; r <= maxSets; r++) {
  if (r > doneA) seconds += workA;
  if (r > doneB) seconds += workB;
  if (r < maxSets) seconds += pairRest;
}

// biserie
for (let r = 1; r <= maxSets; r++) {
  if (r > doneA) { seconds += workA; if (r < maxSets || r > doneB) seconds += pairRest; }
  if (r > doneB) { seconds += workB; if (r < maxSets) seconds += pairRest; }
}
```

Ajustar la última condición exacta para que, con `doneA=doneB=0`, el resultado coincida con la fórmula actual. Añadir un test de paridad.

---

### B5. Errores de conteo: descansos y calentamiento

#### B5.1. Descansos pendientes

La fórmula del plan, `seriesPendientes * t_descanso`, cuenta un descanso de más cuando el ejercicio no ha empezado y uno de menos/justo cuando está a medias.

Para `N` series y `d` hechas:

- `d = 0`: descansos = `N - 1` (no hay descanso antes de la primera serie).
- `0 < d < N`: descansos = `N - d` (incluye el descanso que está transcurriendo tras la serie `d`).
- `d = N`: 0.

**Remediación:** `restsPending = d === 0 ? Math.max(0, N - 1) : (N - d)`.

#### B5.2. Calentamiento

El plan añade 6 min “si aún no se ha completado la primera serie del primer ejercicio”. Eso falla cuando:

- el usuario empieza por un accesorio (hay reordenación de ejercicios completados);
- el cronómetro ya se inició al escribir el primer kg, aunque la primera serie no esté marcada;
- el usuario hace el calentamiento y luego marca otra cosa.

**Remediación:** añadir calentamiento solo si `totalDone === 0 && !workoutState.sessionStartTime[dayId]`. Si hay `sessionStartTime`, se asume que el entreno ya empezó. Si se quiere ser más fino, usar `setTimestamps` para saber si la primera serie ya se completó, pero nunca la posición “primer slot” como proxy.

---

## 2. Riesgos altos

### A1. El factor se aplica también al calentamiento

El plan multiplica **todo** `remainingSeconds` por `paceFactor`, incluidos los 6–7,5 min de calentamiento si están pendientes. El calentamiento es una constante fisiológica, no una variable de ritmo. Además, si el factor es `1.2`, el usuario ve “51 min” al empezar, pero la cabecera inactiva sigue mostrando “43 min” (`updateHeaderEstimatedDuration`, rama `else`, `index.html:12098-12105`).

**Remediación:**

```js
remainingSeconds =
  warmupPendingSeconds +
  variablePendingSeconds * paceFactor;
```

Y actualizar también la estimación “en reposo” para que cabecera, chips y timer usen la misma fuente adaptativa.

### A2. La UI no se beneficia “automáticamente” en todos los puntos

El plan dice que cabecera, ticker, timer y mascota se benefician sin cambios. En realidad:

- `updateHeaderEstimatedDuration` solo usa `getEstimatedExitTime` si `inProgress`; si hay `start` pero `done === 0`, muestra la duración teórica de `calculateDayEstimatedDuration` (`index.html:12089-12105`).
- `updateAllEstimatedDurations` actualiza los chips con `calculateDayEstimatedDuration`, no con historial (`index.html:12109-12119`).
- El historial y el resumen usan `calculateDayEstimatedDuration` en varios sitios (`index.html:14391`, `13262`).

**Impacto:** el usuario puede ver “~43 min” en el chip, “~51 min restantes” en el timer y “~43 min” en la cabecera inactiva. Inconsistencia visible.

**Remediación:** crear `getAdaptiveDayEstimatedDuration(dayId, isExpress, withoutSupersets)` que aplique el mismo factor y úsala en cabecera/chips. Mantener `calculateDayEstimatedDuration` puro y sin historial para no crear dependencias circulares ni romper sus tests exactos.

### A3. El filtro del 70 % admite sesiones parciales y sesiones exprés mal clasificadas

Dos problemas:

1. Una sesión al 70–99 % se usa con su duración bruta como si fuera una sesión completa. Si el usuario siempre termina 3/4 del entreno en 33 min, el factor será `33/43 = 0.77`, aunque su ritmo real por serie sea normal.
2. En exprés, `plannedSets` es menor. Una sesión exprés completa puede quedar por debajo del 70 % del día completo y ser descartada; o una sesión normal incompleta puede pasar el umbral y contaminar.

**Remediación:**

- Exigir `completedSets / plannedSets >= 0.95` para usar la duración bruta, o normalizar:
  ```js
  normalized = fixedOverhead + (duration - fixedOverhead) * (planned / completed)
  ```
  con un límite de seguridad.
- Guardar `plannedSets` y `mode` en la sesión para no depender del modo actual.
- Cambiar el “o al menos 8 series” por una regla inequívoca: `completedSets >= Math.max(8, Math.ceil(0.9 * plannedSets))` o, mejor, normalizar en vez de descartar.

### A4. El conteo de series históricas es frágil

`executeDayArchive` solo añade a `sessionRecord.exercises[].sets` las filas con `kg` o `reps` no vacíos (`index.html:13361-13409`). Una serie marcada como hecha pero sin valores puede no archivarse. Además:

- las sesiones del reloj no guardan `slotId` en los ejercicios (`watch/app.js:435-445`);
- la fusión móvil/reloj puede duplicar series (`insertSessionSorted`, `index.html:16016-16022`);
- las sesiones antiguas pueden tener `exercises` vacío u objeto, no array.

**Impacto:** el filtro del 70 % puede rechazar sesiones válidas o aceptar sesiones incompletas.

**Remediación:**

- Guardar `completedSets` numérico en la sesión, calculado desde las filas `.done`, no desde los sets con kg/reps.
- Guardar `plannedSets` y `mode`.
- Para legacy: contar series deduplicando por `(slotId|exId, set)` y capear por slot; si no se puede determinar, excluir del factor.
- No usar `exercises.length` como proxy de “series completadas”.

### A5. K=2 no es robusto: la mediana de dos valores es su media

El plan dice “si K=2 o K=3: mediana”. Con dos sesiones, `mediana([45,105]) = 75`, factor `75/43 = 1.74`, que se recorta a `1.45`. Una sola sesión atípica domina el pronóstico.

**Remediación:**

- Exigir `K >= 3` para activar factor adaptativo.
- Para `K = 2`, usar `paceFactor = 1.0` o una media ponderada con una pseudo-observación en 1.0.
- Aplicar “shrinkage” hacia 1.0 según muestra:
  ```js
  confidence = Math.min(0.8, K / (K + 2));
  factor = 1 + (rawFactor - 1) * confidence;
  ```
- Limitar la desviación según `K`: por ejemplo ±10 % con K=3, ±20 % con K=4, ±30 % con K>=5.
- Para K>=4, usar mediana/MAD o media truncada, pero no ambas de forma intercambiable sin definir el caso par.

### A6. Los límites fijos `[18, 110]` no son adecuados para todos los días

`piernaA` son 15 series (~37 min teóricos); `fullbodyC` son 27 series (~42 min con SS, ~67 sin SS). Un corte fijo de 110 min y otro de 18 min no distingue entre un día largo legítimo y una sesión olvidada.

**Remediación:** bounds dinámicos:

```js
const base = calculateDayEstimatedDuration(dayId, mode, false);
const min = Math.max(12, base * 0.45);
const max = Math.min(150, base * 1.80);
```

Y además un filtro absoluto de seguridad (por ejemplo, `>= 10` y `<= 150`).

### A7. El progreso “DOM primero, estado después” puede ignorar series del reloj

`getDayCompletedSets` (`index.html:16430-16452`) hace:

- si el DOM tiene al menos una fila `.done`, devuelve solo el conteo del DOM;
- si no, usa `workoutState.completed`.

Si el reloj sincroniza 5 series y el DOM solo refleja 2 (o al contrario), el cálculo pendiente es incorrecto.

**Remediación:** unificar por unión de conjuntos:

```js
const keys = new Set();
// añadir claves del DOM: slot_setIndex
// añadir workoutState.completed
// por slot, contar keys válidas y capear a slot.sets.length
```

Así el progreso es idempotente y no depende del orden de sincronización.

### A8. `sanitizeImportedState` elimina los metadatos nuevos

`index.html:14816-14845` reconstruye cada sesión con una lista blanca de campos:

```
id, sessionId, date, dayId, dayName, durationMinutes, durationFormatted, exercises
```

Cualquier `mode`, `completedSets`, `plannedSets`, `durationScope`, `source`, etc. se pierde al restaurar una copia o importar un backup. `storage_format.js` sí preserva campos desconocidos en `z` (`storage_format.js:355-356`), pero el sanitizador posterior los borra.

**Remediación:** ampliar la lista blanca con validación de tipos y rangos, y añadir un test de round-trip backup → restore → factor.

### A9. Las duraciones “estimadas” contaminan el factor como si fueran medidas

`calculateRealisticSessionDuration` devuelve:

- `45` si no hay `startTime` (`index.html:13234`);
- `6 + sets * 2.5` si la duración bruta es anómala (`index.html:13256-13259`).

Esas duraciones no son ritmo real. Si entran en la mediana, el factor se acerca artificialmente a la base teórica o a un valor arbitrario.

**Remediación:** guardar `durationSource: 'measured' | 'estimated' | 'edited'` y usar solo `measured` para el factor. Las editadas por el usuario pueden usarse con confianza media si el usuario corrigió un error conocido.

---

## 3. Riesgos medios

### M1. Fuente de descanso inconsistente y ya divergente entre test y producción

El plan cita “135 s en sentadilla/peso muerto, 120 s en press, 60 s en crunch”, pero el código real no es así:

- markup de sentadilla: `completeSet(this, 150)` (`index.html:5085`);
- catálogo de sentadilla: `rest: 180`;
- fallback sin DOM de `calculateDayEstimatedDuration`: 135 para sentadilla/RDL (`index.html:12072`);
- press banca está en pareja con `pairRest: 105`, no 120.

Consecuencia verificada: en VM sin DOM, Full Body A da **42 min**; en producción con markup da **43 min**. Express A: **33** en test vs **34** en producción.

**Remediación:** una única fuente de verdad para descanso y trabajo. Opciones:

1. Añadir `restSeconds` y `workSeconds` a `ROUTINE_SLOTS` y usarlos en todas partes.
2. O mantener el markup como fuente, pero hacer que `calculatePendingWorkoutSeconds` use exactamente el mismo resolver que `calculateDayEstimatedDuration`, y añadir un test de paridad en ambos entornos.

No dejar que el plan dependa de valores de ejemplo que no coinciden con el código.

### M2. El descanso del markup queda obsoleto tras cambiar de ejercicio

`renderSlotExercise` actualiza el texto del descanso y `triggerRest(ex.rest)` (`index.html:13815-13819`), pero **no actualiza** el `onclick="completeSet(this, N)"` de los botones de serie. Por tanto, `getMarkupRestSeconds` sigue leyendo el descanso del ejercicio original después de un swap.

**Remediación:** en `renderSlotExercise`, actualizar el `onclick` de cada `.check-btn` con `ex.rest`; o mejor, dejar de scrapear `onclick` y usar `data-rest`/catálogo del ejercicio efectivo (`getSlotExerciseId`).

### M3. El tipo de isometría se decide por `defaultExId`

El plan usa `plancha` como caso especial. Si el usuario cambia una serie a otro ejercicio isométrico, o cambia `plancha` por otro, el tiempo de trabajo no se ajusta.

**Remediación:** usar `EXERCISE_CATALOG[getSlotExerciseId(slotId)].metricType === 'isometria'`, no `slot.defaultExId`.

### M4. Parejas con series desiguales o un miembro parcialmente hecho

El plan solo contempla “faltan series de ambos” o “un miembro terminó/fue omitido”. No cubre:

- parejas con distinto número de series (aunque hoy no existan, pueden existir por cambios de rutina);
- un miembro con 1/4 series y el otro 0/4;
- un miembro terminado y el otro a medias.

**Remediación:** simular ronda a ronda con `max(Na, Nb)` y añadir trabajo solo si `r > done` para cada miembro. Añadir tests con `Na !== Nb` y progreso asimétrico.

### M5. Modo exprés: dependencia del orden de slots

En `calculateDayEstimatedDuration`, cuando una pareja tiene un miembro `isSkippable`, el resultado depende de qué miembro se procese primero (`index.html:12037-12045`). En Full Body B, el orden actual es `facepull` (no skippable) y luego `plancha` (skippable), así que funciona; pero el nuevo código no debe heredar esa fragilidad.

**Remediación:** en exprés, filtrar explícitamente todos los slots `isSkippable` antes de agrupar parejas, o elegir siempre el miembro no skippable como representante del bloque. Cubrir también el caso de slot skippable no emparejado (`fullbodyC_7 crunch`).

### M6. `total` y pendiente pueden usar fuentes distintas de `isExpress`

`getDayTotalSets` lee la variable global `isExpressMode` (`index.html:16423`), mientras que el plan pasa `isExpress` como parámetro a `calculatePendingWorkoutSeconds`. Si se llama durante un cambio de modo o desde un contexto con otro valor, `total` y pendiente se desincronizan.

**Remediación:** calcular `total`, `done` y pendiente con el mismo `isExpress` explícito, pasado desde `getEstimatedExitTime`.

### M7. Datos de sesión sucios

La función histórica debe tolerar:

- `workoutState` indefinido;
- `sessions` no array;
- `dayId` nulo o desconocido;
- `durationMinutes` string, `NaN`, `null`, negativo;
- `date` inválida;
- `exercises` no array;
- `sets` no array;
- sesiones duplicadas por sync;
- fechas futuras por reloj desajustado.

**Remediación:** normalizar con `Number.isFinite`, validar arrays, deduplicar por `id/sessionId/date+dayId`, ordenar explícitamente por fecha descendente y descartar entradas inválidas.

### M8. Tests con minutos redondeados ocultan diferencias

`Math.ceil` puede hacer que dos estados con costes distintos muestren el mismo `remainingMin`. El test de no linealidad del plan (“tras completar sentadilla baja más que tras un accesorio”) puede pasar o fallar por azar de redondeo.

**Remediación:** testear `calculatePendingWorkoutSeconds` directamente en segundos, y usar `getEstimatedExitTime` solo para invariantes de formato.

### M9. Sesión completa y total cero

El plan dice “si todas las series están hechas, remainingMin = 0”, pero la fórmula `Math.max(1, Math.ceil(...))` puede devolver 1 si no se ramifica antes. También falta el caso `total === 0`.

**Remediación:**

```js
if (total === 0) return null; // o 0 según contrato
if (done >= total) remainingMin = 0;
else remainingMin = Math.max(1, Math.ceil(seconds / 60));
```

### M10. Caché PWA

`sw.js:1` y `index.html:16945` están en `rev55`; `tests/coach_mascot_test.js:142-145` lo verifica. El bump es obligatorio para desplegar, pero debe coordinarse con el test.

---

## 4. Impacto en rendimiento y diseño del ticker

### Situación actual

`runSessionTimerTicker` ejecuta cada 1 s (`index.html:12422-12433`):

- `updateSessionTimerDisplay(activeSection.id)`;
- si el modal del coach está abierto, `refreshCoachExitTime()`;
- `checkAutoSave()`.

En modo “tiempo restante”, `updateSessionTimerDisplay` llama a `getEstimatedExitTime` (`index.html:12311-12323`). `getEstimatedExitTime` ya llama **dos veces** a `calculateDayEstimatedDuration` (`index.html:16465-16466`), y cada llamada recorre 5–9 slots y ejecuta `getMarkupRestSeconds` (consulta DOM por slot, `index.html:12008-12018`).

### Lo que añadiría el plan sin cuidado

- recorrido completo de `workoutState.sessions` cada segundo;
- `sort` de sesiones cada segundo;
- consultas `.set-row.done` por slot;
- duplicación de todo si la cabecera y el coach se actualizan en el mismo tick.

En un móvil de gama baja, con historial de cientos de sesiones, eso puede producir jank y consumo de batería innecesario.

### Remediación concreta

1. **Una sola lectura de progreso por llamada:** `getDayProgress(dayId)` hace un único `querySelectorAll('.exercise-card')` y construye un mapa `slotId -> Set(setIndex)` uniendo DOM y `workoutState.completed`.
2. **Caché de duración teórica:** `Map` con clave `${dayId}|${mode}|${withoutSS}|${routineRevision}`. Invalidar en `toggleExpressMode`, `applySwap`, `revertSlotToRoutineDefault` y cambio de programa.
3. **Caché del factor histórico:** `Map` con clave `${dayId}|${mode}|${sessionsRevision}`. Incrementar `sessionsRevision` en:
   - `insertSessionSorted`
   - `deleteSessionById`
   - `editSessionDurationById`
   - `autoFixExcessiveDurations`
   - restauración/importación
   - sincronización de sesión del reloj
   - `clearHistory`
4. **Una sola llamada por tick:** si cabecera y coach están visibles, calcular `exitInfo` una vez y reutilizarlo. Se puede pasar como parámetro opcional a `updateSessionTimerDisplay(dayId, exitInfo)` o guardar un memo de 1 tick.
5. **No forzar layout:** usar solo `classList.contains` y `querySelectorAll`; evitar `offsetHeight`, `getBoundingClientRect`, `innerText` en el cálculo.
6. **No calcular en modo “transcurrido”:** ya ocurre; mantenerlo.
7. **Pausar el ticker con `document.hidden`:** opcional, pero recomendable para batería.

**Objetivo de rendimiento:** `getEstimatedExitTime` con caché caliente debe ser O(slots) y no O(sesiones). Medir con un benchmark de 1.000 llamadas y 500 sesiones; exigir, por ejemplo, `< 5 ms` en Node y sin crecimiento lineal con el historial.

---

## 5. Matriz de compatibilidad con tests existentes

| Test | Riesgo | Qué puede romper | Acción |
|---|---|---|---|
| `tests/coach_mascot_test.js` | **Alto** | Aserción exacta `remainingMin=40`, `clock=10:50`, `label`; VM sin nuevos helpers; cache `rev55` | Guards + actualizar expectativas o test de fallback separado; coordinar bump |
| `tests/duration_supersets_test.js` | **Alto** | Extracción por regex; VM sin `document`; sin nuevos helpers; valores 42/57 y 33/48 | Guards; no tocar `calculateDayEstimatedDuration`; test de paridad; actualizar si se unifica descanso |
| `tests/session_duration_fix_test.js` | Medio | Si se cambia `calculateRealisticSessionDuration` o el shape de sesión | No cambiar la función; añadir metadatos sin alterar campos existentes |
| `tests/storage_v2_test.js` | Medio | Sanitizador y codec de sesiones | Añadir campos a la lista blanca con validación; test de round-trip |
| `tests/sync_test.js` / `integrity_regression_test.js` | Medio | Fusión de sesiones y duplicados | Mantener `id/sessionId/date/dayId/durationMinutes/exercises`; añadir campos opcionales |
| `tests/watch_rest_timer_test.js` | Bajo/Medio | Si se toca la sincronización del reloj | No cambiar el contrato de eventos; solo añadir metadatos |
| `tests/verify_flow.js`, `compat_test.js` | Bajo | Static checks | Sin impacto si no se renombran funciones existentes |
| `tests/post_workout_rest_test.js`, `notes_test.js` | Bajo | Shape de sesión | Campos nuevos opcionales |

**Conclusión:** el plan no puede afirmar “cero regresiones” sin un plan explícito de actualización de `coach_mascot_test` y de los VM mocks. La única forma de mantener los tests viejos sin tocarlos es que el nuevo camino **no se ejecute** cuando faltan helpers, lo cual es aceptable como fallback, pero entonces esos tests no validan la nueva lógica.

---

## 6. Algoritmo corregido propuesto

### 6.1. Modelo de datos de sesión (nuevo, opcional y retrocompatible)

```js
{
  id, sessionId, date, dayId, dayName,
  durationMinutes, durationFormatted,
  exercises: [...], // existente

  // nuevos
  mode: 'full' | 'express',
  plannedSets: 23,
  completedSets: 23,
  durationScope: 'first-input' | 'session-start',
  durationSource: 'measured' | 'estimated' | 'edited',
  source: 'phone' | 'watch',
  firstSetAt: 1699999999999,
  lastSetAt: 1700000000000,
  pausedMs: 0,
  activeDurationMinutes: 36,
  schemaVersion: 2
}
```

`sanitizeImportedState` debe validar y conservar estos campos.

### 6.2. Progreso unificado

```js
function getDayProgress(dayId, isExpress) {
  const day = ROUTINE_SLOTS[dayId];
  if (!day || !Array.isArray(day.slots)) return null;

  const bySlot = new Map();
  const add = (slotId, setIdx) => {
    if (!bySlot.has(slotId)) bySlot.set(slotId, new Set());
    bySlot.get(slotId).add(setIdx);
  };

  // DOM (una sola pasada)
  if (typeof document !== 'undefined') {
    const section = document.getElementById(dayId);
    if (section && section.querySelectorAll) {
      section.querySelectorAll('.exercise-card').forEach(card => {
        if (isExpress && card.getAttribute('data-skippable') === 'true') return;
        const slotId = card.getAttribute('data-slot');
        card.querySelectorAll('.set-row.done').forEach((row, idx) => {
          const n = parseInt(row.getAttribute('data-set-num'), 10);
          add(slotId, Number.isFinite(n) ? n - 1 : idx);
        });
      });
    }
  }

  // Estado (unión, no alternativa)
  (Array.isArray(workoutState.completed) ? workoutState.completed : []).forEach(key => {
    const m = /^(.+)_(\d+)$/.exec(key);
    if (!m) return;
    add(m[1], parseInt(m[2], 10));
  });

  // Cap por slot y total
  let total = 0, done = 0;
  const pending = new Map();
  day.slots.forEach(slot => {
    if (isExpress && slot.isSkippable) return;
    const n = Array.isArray(slot.sets) ? slot.sets.length : 0;
    const set = bySlot.get(slot.slotId) || new Set();
    const d = Math.min(n, set.size);
    total += n;
    done += d;
    pending.set(slot.slotId, Math.max(0, n - d));
  });

  return { total, done, pending, complete: total > 0 && done >= total };
}
```

### 6.3. Coste pendiente puro

```js
function calculatePendingWorkoutSeconds(dayId, options = {}) {
  const isExpress = options.isExpress === true;
  const withoutSS = options.withoutSupersets === true;
  const progress = options.progress || getDayProgress(dayId, isExpress);
  if (!progress) return 0;

  let seconds = 0;
  const paired = new Set();

  for (const slot of ROUTINE_SLOTS[dayId].slots) {
    if (isExpress && slot.isSkippable) continue;

    if (!withoutSS && slot.pairSlotId) {
      if (paired.has(slot.slotId)) continue;
      paired.add(slot.slotId);
      paired.add(slot.pairSlotId);

      const partner = ROUTINE_SLOTS[dayId].slots.find(s => s.slotId === slot.pairSlotId);
      const dA = getDone(slot.slotId), dB = getDone(partner.slotId);
      const nA = slot.sets.length, nB = partner.sets.length;
      const maxN = Math.max(nA, nB);
      if (maxN <= 0) continue;

      const rest = slot.pairRest || 90;
      const isSuper = (slot.pairType || 'superserie') === 'superserie';

      for (let r = 1; r <= maxN; r++) {
        const workA = r > dA ? getWorkSeconds(slot) : 0;
        const workB = r > dB ? getWorkSeconds(partner) : 0;
        seconds += workA + workB;
        if (r < maxN) {
          if (isSuper) {
            seconds += rest;
          } else {
            // biserie: descanso tras A y tras B
            if (r > dA) seconds += rest;
            if (r > dB) seconds += rest;
          }
        }
      }
      if (dA === 0 && dB === 0) seconds += 60;
      continue;
    }

    const d = getDone(slot.slotId);
    const n = slot.sets.length;
    const rem = n - d;
    if (rem <= 0) continue;

    const rests = d === 0 ? Math.max(0, rem - 1) : rem;
    seconds += rem * getWorkSeconds(slot)
             + rests * getRestSeconds(slot)
             + (d === 0 ? 60 : 0);
  }

  return seconds;
}
```

### 6.4. Factor histórico corregido

```js
function getHistoricalDayPaceFactor(dayId, mode) {
  const sessions = getSessionsSafe();
  const planned = countPlannedSets(dayId, mode === 'express');
  const base = calculateDayEstimatedDuration(dayId, mode === 'express', false);
  const warmup = getWarmupSeconds(dayId); // 360 o 450
  const variableBase = Math.max(1, base - warmup);

  if (!planned || !Number.isFinite(base) || base <= 0) {
    return { paceFactor: 1, sampleSize: 0, source: 'fallback' };
  }

  const candidates = sessions
    .filter(s => s && s.dayId === dayId)
    .map(s => normalizeHistoricalSession(s, dayId, mode, planned, warmup, variableBase))
    .filter(Boolean)
    .sort((a, b) => b.ts - a.ts)
    .slice(0, 5);

  if (candidates.length < 3) {
    return { paceFactor: 1, sampleSize: candidates.length, source: 'insufficient' };
  }

  const values = candidates.map(c => c.ratio);
  const med = median(values);
  const mad = median(values.map(v => Math.abs(v - med)));
  const filtered = values.filter(v => mad === 0 || Math.abs(v - med) <= 2.5 * mad);
  const raw = filtered.length ? mean(filtered) : med;

  const k = filtered.length;
  const confidence = Math.min(0.8, k / (k + 2));
  const shrunk = 1 + (raw - 1) * confidence;
  const maxDev = Math.min(0.35, 0.10 + 0.05 * k);
  const paceFactor = clamp(shrunk, 1 - maxDev, 1 + maxDev);

  return { paceFactor, sampleSize: k, source: 'historical', median: med };
}

function normalizeHistoricalSession(s, dayId, mode, planned, warmup, variableBase) {
  const ts = new Date(s.date).getTime();
  if (!Number.isFinite(ts)) return null;
  if (s.mode && s.mode !== mode) return null;
  if (!s.mode) return null; // legacy: no calibrar hasta tener metadatos

  const duration = Number(s.durationMinutes);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  if (s.durationSource && s.durationSource !== 'measured') return null;

  const completed = Number(s.completedSets);
  if (!Number.isFinite(completed) || completed < planned * 0.95) return null;

  const observed = s.durationScope === 'session-start'
    ? duration - warmup
    : duration;
  if (observed <= 0) return null;

  const ratio = observed / variableBase;
  if (!Number.isFinite(ratio) || ratio < 0.5 || ratio > 1.7) return null;

  return { ts, ratio };
}
```

### 6.5. Ensamblado final

```js
function getEstimatedExitTime(dayId, now = Date.now(), withoutSupersets = false) {
  if (!dayId || !ROUTINE_SLOTS[dayId]) return null;

  const isExpress = typeof isExpressMode !== 'undefined' && !!isExpressMode;
  const progress = getDayProgress(dayId, isExpress);
  if (!progress) return null;

  const start = workoutState.sessionStartTime && workoutState.sessionStartTime[dayId];
  if (!start && progress.done === 0) return null;

  const baseSS = calculateDayEstimatedDuration(dayId, isExpress, false);
  const baseNoSS = hasSupersets(dayId, isExpress)
    ? calculateDayEstimatedDuration(dayId, isExpress, true)
    : baseSS;

  const mode = isExpress ? 'express' : 'full';
  const paceInfo = typeof getHistoricalDayPaceFactor === 'function'
    ? getHistoricalDayPaceFactor(dayId, mode)
    : { paceFactor: 1, sampleSize: 0 };

  const pendingSS = calculatePendingWorkoutSeconds(dayId, {
    isExpress, withoutSupersets: false, progress
  });
  const pendingNoSS = hasSupersets(dayId, isExpress)
    ? calculatePendingWorkoutSeconds(dayId, {
        isExpress, withoutSupersets: true, progress
      })
    : pendingSS;

  const warmupPending = (!start && progress.done === 0) ? getWarmupSeconds(dayId) : 0;
  const scale = (sec) => warmupPending + Math.max(0, sec - warmupPending) * paceInfo.paceFactor;

  const remainingMinSS = progress.complete ? 0 : Math.max(1, Math.ceil(scale(pendingSS) / 60));
  const remainingMinNoSS = progress.complete ? 0 : Math.max(1, Math.ceil(scale(pendingNoSS) / 60));

  // ... conservar baseMinutes, exit, clock, label, etc.
}
```

> Nota: el pseudocódigo de `scale` asume que `pending` ya incluye el calentamiento. Ajustar para separar explícitamente `warmupSeconds` y `variableSeconds` en el retorno de `calculatePendingWorkoutSeconds`. La idea es que el calentamiento **no** se multiplique por el factor.

---

## 7. Plan de pruebas revisado

### 7.1. Tests puros de `calculatePendingWorkoutSeconds`

1. `done = {}` en los 7 días, con y sin SS, full y exprés:
   - debe coincidir al minuto con `calculateDayEstimatedDuration` en el **mismo entorno** (con markup y sin markup).
2. `done = total` → `0`.
3. Una serie completada en un ejercicio individual → baja exactamente `work + rest` (según corresponda).
4. `d = 0` vs `d = 1` → verificar el off-by-one de descansos.
5. Pareja SS con `doneA=0, doneB=0`, `doneA=1, doneB=0`, `doneA=0, doneB=1`, `doneA=all, doneB=0`, ambos a medias.
6. Biserie con los mismos estados; comparar contra la fórmula actual con `done={}`.
7. Pareja con `nA !== nB` (test sintético).
8. Exprés: slots `isSkippable` emparejados y no emparejados (`fullbodyC_7`).
9. Isometría por `metricType`, no por `defaultExId`.
10. Ejercicio cambiado por swap: el descanso usado debe ser el del ejercicio efectivo.

### 7.2. Tests puros de `getHistoricalDayPaceFactor`

1. `sessions` indefinido, no array, vacío.
2. Una sola sesión → `1.0`, `sampleSize=1`.
3. Dos sesiones → `1.0` o factor con shrinkage, nunca mediana bruta.
4. `[45,48,50,52,105]` → valor robusto ~50, `105` no domina.
5. `[45,105]` → no debe dar `1.45`; debe dar `1.0` o un valor limitado.
6. Sesión incompleta 3/18 con 30 min → excluida (no usar 15 min, porque el filtro de duración la descartaría por otra razón).
7. Sesión exprés 15/15 con 30 min, consultando modo `full` → excluida.
8. Sesión full 23/23 con 40 min, consultando modo `express` → excluida.
9. Sesión con `durationMinutes='50'`, `NaN`, `null`, `0`, negativa → excluida sin lanzar.
10. Fechas inválidas, duplicados por `sessionId`, orden desordenado → orden correcto y sin doble conteo.
11. `completedSets` ausente pero `exercises` presente → conteo legacy o exclusión segura.
12. `exercises` con sets duplicados → capear por slot.
13. Backups: round-trip con `mode`, `completedSets`, `durationScope` → se conservan.

### 7.3. Tests de `getEstimatedExitTime`

1. Sin `start` y sin series → `null`.
2. `done=0`, `start` presente → no lanza, `remainingMin >= 1`.
3. `done=total` → `remainingMin=0`, `isComplete=true`, `label='Completado'`.
4. `dayId` inválido → `null`.
5. `ROUTINE_SLOTS[dayId].slots=[]` → `null` o 0 documentado, sin `NaN`.
6. Sin historial → pendiente no lineal, pero `baseMinutes` intacto.
7. `remainingMinSS <= remainingMinNoSS` para todos los días con SS y todos los estados de progreso.
8. Monotonía: completar una serie nunca aumenta `remainingSeconds` con factor fijo.
9. Formato: `clock` HH:MM, `label` con/sin SS.
10. VM sin `document`, sin `EXERCISE_CATALOG`, sin nuevos helpers → fallback lineal y sin excepciones.

### 7.4. Tests de rendimiento

1. 1.000 llamadas con 500 sesiones y caché caliente.
2. Verificar que el número de escaneos de `sessions` es 0 tras la primera llamada (contador de caché).
3. Verificar que `getDayProgress` hace una sola pasada de tarjetas.

---

## 8. Criterios de aceptación antes de implementar

1. **Paridad de fallback:** `calculatePendingWorkoutSeconds(done={})` coincide con `calculateDayEstimatedDuration` para los 7 días × full/exprés × SS/NoSS, tanto con DOM como sin DOM.
2. **Sin referencias indefinidas:** todas las funciones nuevas se ejecutan en un VM mínimo sin `document`, sin `workoutState` y sin `EXERCISE_CATALOG`.
3. **Sin regresiones silenciosas:** los tests existentes pasan o se actualizan de forma justificada; `coach_mascot_test` y `duration_supersets_test` tienen una prueba explícita del camino nuevo y del fallback.
4. **Factor seguro:** con 0–2 muestras, `paceFactor=1.0`; con muestras pequeñas, desviación limitada; nunca `NaN`/`Infinity`.
5. **Datos comparables:** solo se calibra con sesiones del mismo modo y con duración medida; legacy excluido o con confianza reducida.
6. **Progreso unificado:** DOM y `workoutState.completed` se unen, no se eligen excluyentemente.
7. **Rendimiento:** caché de duración teórica y de factor; ticker sin escaneo de historial; objetivo < 5 ms por llamada en caliente.
8. **Persistencia:** `sanitizeImportedState`, `storage_format.js`, sync y reloj conservan los metadatos nuevos.
9. **PWA:** bump de `sw.js` y del registro coordinado con `coach_mascot_test`.
10. **Documentación:** dejar claro en el código qué significa “sin SS” (hipótesis) frente a “modo real” (calibración).

---

## 9. Checklist de implementación recomendado

- [ ] Definir el esquema de metadatos de sesión y actualizar `executeDayArchive`, `watch_bridge.js` y `sanitizeImportedState`.
- [ ] Implementar `getDayProgress` con unión DOM + estado y capeo por slot.
- [ ] Implementar `calculatePendingWorkoutSeconds` con ramas separadas para individual, superserie, biserie y exprés.
- [ ] Implementar `getHistoricalDayPaceFactor` con filtros de modo, fuente, duración y completitud; mediana/MAD y shrinkage.
- [ ] Implementar `getAdaptiveDayEstimatedDuration` para cabecera/chips.
- [ ] Refactorizar `getEstimatedExitTime` con guards y fallback lineal.
- [ ] Añadir cachés y invalidación por revisiones.
- [ ] Añadir tests nuevos y actualizar los tests afectados.
- [ ] Ejecutar los 29 tests existentes + nuevos.
- [ ] Medir rendimiento del ticker.
- [ ] Bump de PWA coordinado.

---

## 10. Conclusión

El plan tiene una buena intuición y una fórmula no lineal que, bien implementada, reproduce exactamente la duración teórica cuando no hay progreso. Sin embargo, **la calibración histórica es la parte más delicada y actualmente está mal especificada**: mezcla orígenes de cronómetro, modos de entrenamiento, sesiones parciales y datos estimados. Además, el plan subestima el acoplamiento con los tests y con la UI existente.

Con las correcciones B1–B5 y A1–A9, el plan puede ser robusto. Sin ellas, el riesgo de estimaciones erráticas, regresiones en la suite y jank en el ticker es alto.
