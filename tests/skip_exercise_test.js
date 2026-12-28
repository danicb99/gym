const fs = require('fs');
const assert = require('assert');
const vm = require('vm');

console.log('====================================================');
console.log('🧪 VigorexiApp - Test de Saltar Ejercicio (1 toque + Undo)');
console.log('====================================================');

const html = fs.readFileSync('index.html', 'utf8');
const bridge = fs.readFileSync('watch_bridge.js', 'utf8');
const watchApp = fs.readFileSync('watch/app.js', 'utf8');
const watchOptions = fs.readFileSync('watch/page/options/index.js', 'utf8');
const watchSide = fs.readFileSync('watch/app-side/index.js', 'utf8');
const watchSync = fs.readFileSync('watch/utils/sync_bridge.js', 'utf8');

const rMatch = html.match(/const ROUTINE_SLOTS = ({[\s\S]*?});/);
const eMatch = html.match(/const EXERCISE_CATALOG = ({[\s\S]*?});/);
assert(rMatch && eMatch, 'ROUTINE_SLOTS o EXERCISE_CATALOG no encontrados');
const ROUTINE_SLOTS = JSON.parse(rMatch[1]);
const EXERCISE_CATALOG = JSON.parse(eMatch[1]);

function extractFn(name) {
  const m = html.match(new RegExp(`function\\s+${name}\\s*\\([\\s\\S]*?\\n    \\}`));
  if (!m) throw new Error('Función no encontrada: ' + name);
  return m[0];
}

// 1. Verificar markup/estilos/hooks estáticos
assert(html.includes('function skipExercise('), 'index.html debe definir skipExercise');
assert(html.includes('function unskipExercise('), 'index.html debe definir unskipExercise');
assert(html.includes('function ensureSkipButtons('), 'index.html debe definir ensureSkipButtons');
assert(html.includes('function showToastWithUndo('), 'index.html debe definir showToastWithUndo');
assert(html.includes('.exercise-card.exercise-skipped'), 'index.html debe estilizar tarjetas saltadas');
assert(html.includes('skippedExercises'), 'index.html debe persistir y mostrar skippedExercises');
assert(html.includes('session-skipped-box'), 'openSessionDetailModal debe renderizar la caja de saltados');
assert(bridge.includes('handleExerciseSkippedFromWatch'), 'watch_bridge.js debe manejar EXERCISE_SKIPPED');
assert(bridge.includes('skippedSlots: daySkippedSlots'), 'watch_bridge.js debe enviar skippedSlots al reloj');
assert(watchApp.includes('skipCurrentExercise()'), 'watch/app.js debe definir skipCurrentExercise');
assert(watchOptions.includes('app.skipCurrentExercise'), 'watch/page/options/index.js debe usar app.skipCurrentExercise');
assert(watchSide.includes("req.method === 'EXERCISE_SKIPPED'"), 'watch/app-side/index.js debe reenviar EXERCISE_SKIPPED');
assert(watchSync.includes('enqueueExerciseSkippedEvent'), 'watch/utils/sync_bridge.js debe encolar EXERCISE_SKIPPED');
console.log('  ✓ Integración estática completa en PWA, bridge, side-service y reloj');

// 2. Sandbox VM para lógica pura de progreso, tiempo restante y exclusión del paceFactor
const ctx = {
  console, Math, Date, String, Number, Array, Set, Map, Object, parseInt, parseFloat, isNaN,
  isExpressMode: false,
  ROUTINE_SLOTS,
  EXERCISE_CATALOG,
  workoutState: {
    sessions: [],
    completed: [],
    skippedSlots: {},
    sessionStartTime: {},
    tempSlots: {},
    customSlots: {}
  },
  getSlotExerciseId: (slotId) => null,
  saveWorkoutState: () => {},
  updateProgress: () => {},
  showToast: () => {},
  showToastWithUndo: () => {}
};
vm.createContext(ctx);
vm.runInContext([
  extractFn('isSlotSkipped'),
  extractFn('getSkippedSlotIdsForDay'),
  extractFn('skipExercise'),
  extractFn('unskipExercise'),
  extractFn('getDayTotalSets'),
  extractFn('getDayCompletedSets'),
  extractFn('getWarmupSeconds'),
  extractFn('getDayProgress'),
  extractFn('resolveSlotEffectiveExId'),
  extractFn('getSlotWorkSeconds'),
  extractFn('getSlotRestSeconds'),
  extractFn('calculatePendingWorkoutSeconds'),
  extractFn('getHistoricalDayPaceFactor'),
  extractFn('calculateDayEstimatedDuration'),
  extractFn('getEstimatedExitTime')
].join('\n;\n'), ctx);

// 2a. Saltar y deshacer
const basePending = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });
assert.strictEqual(ctx.skipExercise('fullbodyA_1', { silent: true }), true);
assert.strictEqual(ctx.isSlotSkipped('fullbodyA_1'), true);
assert.strictEqual(ctx.workoutState.completed.length, 0, 'Saltar NO debe añadir entradas a completed');

const afterSkipPending = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });
assert(afterSkipPending < basePending, 'El tiempo pendiente debe bajar al saltar Sentadilla');

const prog = ctx.getDayProgress('fullbodyA', false);
assert.strictEqual(prog.done, 0, 'done debe seguir siendo 0');
assert.strictEqual(prog.skippedBySlot.has('fullbodyA_1'), true, 'skippedBySlot debe incluir fullbodyA_1');
assert.strictEqual(prog.total, ctx.getDayTotalSets('fullbodyA', false) - 3, 'total pendiente excluye las 3 series saltadas');

// 2b. Deshacer (restaurar)
assert.strictEqual(ctx.unskipExercise('fullbodyA_1', { silent: true }), true);
assert.strictEqual(ctx.isSlotSkipped('fullbodyA_1'), false);
assert.strictEqual(ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false }), basePending, 'Al restaurar debe volver el tiempo original');
console.log('  ✓ Saltar / deshacer actualiza skippedSlots, progreso y tiempo pendiente sin tocar completed');

// 2c. Saltar la pareja de una superserie NO salta al compañero y lo deja pendiente como individual
ctx.skipExercise('fullbodyA_2', { silent: true }); // Banca (pareja de fullbodyA_3 Jalón)
const progSS = ctx.getDayProgress('fullbodyA', false);
assert.strictEqual(progSS.skippedBySlot.has('fullbodyA_2'), true);
assert.strictEqual(progSS.skippedBySlot.has('fullbodyA_3'), false, 'El compañero de superserie NO debe saltarse');
const pendingWithSkippedPair = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });
assert(pendingWithSkippedPair > 0 && pendingWithSkippedPair < basePending);
ctx.unskipExercise('fullbodyA_2', { silent: true });
console.log('  ✓ Pareja de superserie saltada: el compañero sigue activo y se estima en solitario');

// 2d. Sesiones con ejercicios saltados NO contaminan el paceFactor
ctx.workoutState.sessions = [
  { dayId: 'fullbodyA', durationMinutes: 25, completedSets: 19, durationSource: 'measured', mode: 'full', skippedExercises: [{ slotId: 'fullbodyA_1', exId: 'squat', name: 'Sentadilla' }], date: '2026-10-05T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 24, completedSets: 19, durationSource: 'measured', mode: 'full', skippedExercises: [{ slotId: 'fullbodyA_1', exId: 'squat', name: 'Sentadilla' }], date: '2026-10-04T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 26, completedSets: 19, durationSource: 'measured', mode: 'full', skippedExercises: [{ slotId: 'fullbodyA_1', exId: 'squat', name: 'Sentadilla' }], date: '2026-10-03T10:00:00Z' }
];
const pace = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
assert.strictEqual(pace.sampleSize, 0, 'Sesiones con ejercicios saltados no deben entrar en la calibración de ritmo');
assert.strictEqual(pace.paceFactor, 1.0);
console.log('  ✓ Sesiones con ejercicios saltados excluidas del cálculo de paceFactor');

// 3. Sanitización de copias con skippedSlots y skippedExercises
const sanFn = extractFn('sanitizeImportedState');
const sanCtx = {
  Object, Array, String, Number, Date, Math, RegExp, isFinite,
  ROUTINE_SLOTS,
  EXERCISE_CATALOG,
  COACH_PERSONALITIES: ['sargento', 'ciencia', 'gymbro'],
  isPlainObject: (v) => !!v && typeof v === 'object' && !Array.isArray(v)
};
vm.createContext(sanCtx);
vm.runInContext(sanFn, sanCtx);
const now = Date.now();
const cleaned = sanCtx.sanitizeImportedState({
  skippedSlots: { fullbodyA_1: now, badKey$: now },
  sessions: [{
    id: 'ses_1',
    date: new Date(now).toISOString(),
    dayId: 'fullbodyA',
    durationMinutes: 35,
    exercises: [],
    skippedExercises: [{ slotId: 'fullbodyA_1', exId: 'squat', name: 'Sentadilla' }]
  }]
});
assert.strictEqual(cleaned.skippedSlots.fullbodyA_1, now);
assert.strictEqual(cleaned.skippedSlots['badKey$'], undefined);
assert.strictEqual(cleaned.sessions[0].skippedExercises.length, 1);
assert.strictEqual(cleaned.sessions[0].skippedExercises[0].exId, 'squat');
console.log('  ✓ sanitizeImportedState valida skippedSlots y skippedExercises');

console.log('====================================================');
console.log('✅ PRUEBA DE SALTAR EJERCICIO SUPERADA');
console.log('====================================================');
