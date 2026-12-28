const fs = require('fs');
const assert = require('assert');
const vm = require('vm');

console.log('================================================================');
console.log('🧪 VigorexiApp - Test de Cálculo Adaptativo de Tiempo Restante');
console.log('================================================================');

const html = fs.readFileSync('index.html', 'utf8');

// Extraer ROUTINE_SLOTS y EXERCISE_CATALOG mediante JSON.parse
const rMatch = html.match(/const ROUTINE_SLOTS = ({[\s\S]*?});/);
const eMatch = html.match(/const EXERCISE_CATALOG = ({[\s\S]*?});/);
assert(rMatch && eMatch, 'No se pudo extraer ROUTINE_SLOTS o EXERCISE_CATALOG');

const ROUTINE_SLOTS = JSON.parse(rMatch[1]);
const EXERCISE_CATALOG = JSON.parse(eMatch[1]);

function extractFn(name) {
  const m = html.match(new RegExp(`function\\s+${name}\\s*\\([\\s\\S]*?\\n    \\}`));
  if (!m) throw new Error('Función no encontrada: ' + name);
  return m[0];
}

// Configurar contexto VM
const ctx = {
  console: console,
  Math: Math,
  Date: Date,
  String: String,
  Number: Number,
  Array: Array,
  Set: Set,
  Map: Map,
  parseInt: parseInt,
  parseFloat: parseFloat,
  isNaN: isNaN,
  isExpressMode: false,
  ROUTINE_SLOTS: ROUTINE_SLOTS,
  EXERCISE_CATALOG: EXERCISE_CATALOG,
  workoutState: {
    sessions: [],
    completed: [],
    sessionStartTime: {},
    tempSlots: {},
    customSlots: {}
  }
};

vm.createContext(ctx);

// Ejecutar dependencias en el sandbox
vm.runInContext([
  extractFn('calculateDayEstimatedDuration'),
  extractFn('getDayTotalSets'),
  extractFn('getDayCompletedSets'),
  extractFn('getWarmupSeconds'),
  extractFn('getDayProgress'),
  extractFn('resolveSlotEffectiveExId'),
  extractFn('getSlotWorkSeconds'),
  extractFn('getSlotRestSeconds'),
  extractFn('calculatePendingWorkoutSeconds'),
  extractFn('getHistoricalDayPaceFactor'),
  extractFn('getAdaptiveDayEstimatedDuration'),
  extractFn('getEstimatedExitTime')
].join('\n;\n'), ctx);

// ================================================================
// 1. Paridad Teórica con 0 series completadas
// ================================================================
console.log('\n📐 1. Paridad Teórica con Sesión en Reposo (0 series hechas):');
const days = ['fullbodyA', 'fullbodyB', 'fullbodyC', 'torsoA', 'piernaA', 'torsoB', 'piernaB'];

days.forEach(dayId => {
  const durSS = ctx.calculateDayEstimatedDuration(dayId, false, false);
  const durNoSS = ctx.calculateDayEstimatedDuration(dayId, false, true);

  const warmup = ctx.getWarmupSeconds(dayId);
  const pendingSS = ctx.calculatePendingWorkoutSeconds(dayId, { isExpress: false, withoutSupersets: false });
  const pendingNoSS = ctx.calculatePendingWorkoutSeconds(dayId, { isExpress: false, withoutSupersets: true });

  const totalMinSS = Math.round((warmup + pendingSS) / 60);
  const totalMinNoSS = Math.round((warmup + pendingNoSS) / 60);

  assert.strictEqual(totalMinSS, durSS, `Paridad SS falló en ${dayId}: teórica=${durSS}, analítica=${totalMinSS}`);
  assert.strictEqual(totalMinNoSS, durNoSS, `Paridad NoSS falló en ${dayId}: teórica=${durNoSS}, analítica=${totalMinNoSS}`);
  console.log(`  ✓ ${dayId.padEnd(10)}: SS = ${totalMinSS}m (teórico ${durSS}m) | sin SS = ${totalMinNoSS}m (teórico ${durNoSS}m)`);
});

// ================================================================
// 2. No Linealidad: Descenso Específico por Tipo de Ejercicio
// ================================================================
console.log('\n⚡ 2. Prueba de No Linealidad (Sentadilla vs Accesorio de 3 series):');
// En Full Body A:
// Slot 1: Sentadilla (3 series de básico pesado, descanso 135s -> coste ~7.5m)
// Slot 5: Biserie brazos curl bíceps (3 series)
const initialFB = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });

// Simular Sentadilla terminada (3 series completas)
ctx.workoutState.completed = ['fullbodyA_1_0', 'fullbodyA_1_1', 'fullbodyA_1_2'];
const afterSquat = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });
const dropSquatSec = initialFB - afterSquat;
const dropSquatMin = Math.round(dropSquatSec / 60);

// Simular solo curl de bíceps terminado (3 series de accesorio ligero en slot 5)
ctx.workoutState.completed = ['fullbodyA_5_0', 'fullbodyA_5_1', 'fullbodyA_5_2'];
const afterBiceps = ctx.calculatePendingWorkoutSeconds('fullbodyA', { isExpress: false });
const dropBicepsSec = initialFB - afterBiceps;
const dropBicepsMin = Math.round(dropBicepsSec / 60);

console.log(`  ✓ 3 series de Sentadilla reducen: ${dropSquatSec}s (~${dropSquatMin} min)`);
console.log(`  ✓ 3 series de Bíceps reducen:     ${dropBicepsSec}s (~${dropBicepsMin} min)`);
assert(dropSquatSec > dropBicepsSec * 1.35, `La Sentadilla debe reducir significativamente más tiempo que el bíceps (${dropSquatSec}s vs ${dropBicepsSec}s)`);

// ================================================================
// 3. Motor Estadístico y Filtrado de Outliers
// ================================================================
console.log('\n🛡️ 3. Filtrado Robusto de Outliers en Historial (Mediana, MAD y Shrinkage):');

// Escenario A: Menos de 3 sesiones válidas -> factor seguro 1.0
ctx.workoutState.sessions = [
  { dayId: 'fullbodyA', durationMinutes: 44, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-01T10:00:00Z' }
];
const factor1 = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
assert.strictEqual(factor1.paceFactor, 1.0, 'Con 1 sesión el factor debe ser 1.0');
assert.strictEqual(factor1.source, 'insufficient');
console.log('  ✓ 1 sesión: Fallback seguro a factor 1.0 (insuficiente)');

// Escenario B: Sesión anómala / olvidada de 115 min junto a 4 sesiones normales de ~48-52 min
// Base teórica Full Body A = 43m (o 42m en VM)
ctx.workoutState.sessions = [
  { dayId: 'fullbodyA', durationMinutes: 50, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-05T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 48, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-04T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 52, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-03T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 49, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-02T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 115, completedSets: 22, durationSource: 'measured', mode: 'full', date: '2026-10-01T10:00:00Z' } // Outlier extremo
];

const factorOutlier = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
console.log(`  ✓ Historial [50, 48, 52, 49, 115m (olvidada)]:`);
console.log(`    - Pace factor resultante: ${factorOutlier.paceFactor}`);
console.log(`    - Mediana calculada: ${factorOutlier.median}`);
// El factor resultante debe reflejar las sesiones de ~50 min (+15% aprox), NUNCA inflarse por la sesión de 115m
assert(factorOutlier.paceFactor >= 1.05 && factorOutlier.paceFactor <= 1.25, `El factor debe estar acotado cerca de ~1.15, obtenido: ${factorOutlier.paceFactor}`);
assert(factorOutlier.paceFactor < 1.35, 'El outlier de 115m no debe inflar el factor por encima de límites seguros');

// Escenario C: Descarte de sesiones incompletas (ej. 3 de 22 series)
ctx.workoutState.sessions.unshift({
  dayId: 'fullbodyA',
  durationMinutes: 15,
  completedSets: 3, // Incompleta
  durationSource: 'measured',
  mode: 'full',
  date: '2026-10-06T10:00:00Z'
});
const factorIncomplete = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
assert.strictEqual(factorIncomplete.sampleSize, factorOutlier.sampleSize, 'La sesión de 3 series debe ser descartada del cómputo');
console.log('  ✓ Sesión incompleta (3/22 series) descartada automáticamente');

// Escenario D: Descarte de sesiones con duración estimada (no medida)
ctx.workoutState.sessions.unshift({
  dayId: 'fullbodyA',
  durationMinutes: 45,
  completedSets: 22,
  durationSource: 'estimated', // Estimada por fallback
  mode: 'full',
  date: '2026-10-07T10:00:00Z'
});
const factorEst = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
assert.strictEqual(factorEst.sampleSize, factorOutlier.sampleSize, 'Las sesiones con durationSource=estimated deben ignorarse');
console.log('  ✓ Sesión con durationSource="estimated" ignorada para la calibración');

// Escenario E: Aislamiento estricto de Modo Exprés
ctx.workoutState.sessions = [
  { dayId: 'fullbodyA', durationMinutes: 32, completedSets: 15, durationSource: 'measured', mode: 'express', date: '2026-10-03T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 31, completedSets: 15, durationSource: 'measured', mode: 'express', date: '2026-10-02T10:00:00Z' },
  { dayId: 'fullbodyA', durationMinutes: 33, completedSets: 15, durationSource: 'measured', mode: 'express', date: '2026-10-01T10:00:00Z' }
];
const factorConsultFull = ctx.getHistoricalDayPaceFactor('fullbodyA', 'full');
assert.strictEqual(factorConsultFull.sampleSize, 0, 'Consultar modo full no debe admitir sesiones exprés');
assert.strictEqual(factorConsultFull.paceFactor, 1.0, 'Fallback a 1.0 en modo full');

const factorConsultExpress = ctx.getHistoricalDayPaceFactor('fullbodyA', 'express');
assert.strictEqual(factorConsultExpress.sampleSize, 3, 'Modo exprés reconoce sus 3 sesiones');
assert(factorConsultExpress.paceFactor >= 0.90 && factorConsultExpress.paceFactor <= 1.10, 'Factor exprés calibrado');
console.log('  ✓ Aislamiento completo entre sesiones de Modo Exprés y Modo Completo');

// ================================================================
// 4. Salida en Vivo getEstimatedExitTime
// ================================================================
console.log('\n⏱️ 4. Estimación de Salida en Vivo (getEstimatedExitTime):');

ctx.workoutState.completed = ['fullbodyA_1_0', 'fullbodyA_1_1', 'fullbodyA_1_2', 'fullbodyA_2_0'];
const now = new Date(2026, 9, 30, 10, 15, 0).getTime();
ctx.workoutState.sessionStartTime = { fullbodyA: now - 15 * 60000 };

const exitActive = ctx.getEstimatedExitTime('fullbodyA', now);
assert(exitActive !== null, 'Debe devolver objeto exitInfo');
assert.strictEqual(exitActive.inProgress, true, 'Sesión debe estar inProgress');
assert.strictEqual(exitActive.isComplete, false, 'Sesión no debe estar isComplete');
assert(exitActive.remainingMin > 0, `remainingMin debe ser positivo: ${exitActive.remainingMin}`);
assert(exitActive.remainingMinSS <= exitActive.remainingMinNoSS, 'Tiempo con SS debe ser <= sin SS');
assert.strictEqual(typeof exitActive.clock, 'string');
assert.strictEqual(exitActive.clock.length, 5);
console.log(`  ✓ Sesión activa en Full Body A: ${exitActive.remainingMin}m restantes (fin ~${exitActive.clock}) | sin SS: ${exitActive.remainingMinNoSS}m`);

// Sesión completada al 100%
const totalSetsFB = ctx.getDayTotalSets('fullbodyA');
const allCompleted = [];
for (let s = 1; s <= 7; s++) {
  for (let r = 0; r < 5; r++) allCompleted.push(`fullbodyA_${s}_${r}`);
}
ctx.workoutState.completed = allCompleted;

const exitDone = ctx.getEstimatedExitTime('fullbodyA', now);
assert.strictEqual(exitDone.remainingMin, 0, 'Al terminar todo, remainingMin debe ser 0');
assert.strictEqual(exitDone.isComplete, true, 'isComplete debe ser true');
assert.strictEqual(exitDone.label, 'Completado');
console.log('  ✓ Sesión completada al 100%: remainingMin = 0, label = "Completado"');

console.log('\n================================================================');
console.log('🎉 TODAS LAS VERIFICACIONES DEL CÁLCULO ADAPTATIVO APROBADAS');
console.log('================================================================\n');
