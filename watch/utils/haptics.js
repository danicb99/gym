/**
 * VigorexiApp Watch - Motor Háptico (@zos/sensor Vibrator)
 * Alertas táctiles silenciosas para descanso completado y feedback de botones
 */

import { Vibrator } from '@zos/sensor'

let vibratorInstance = null
let activeVibrationTimers = []

function clearVibrationTimers() {
  for (let i = 0; i < activeVibrationTimers.length; i++) {
    clearTimeout(activeVibrationTimers[i])
  }
  activeVibrationTimers = []
}

function scheduleVib(fn, delay) {
  const id = setTimeout(() => {
    activeVibrationTimers = activeVibrationTimers.filter(t => t !== id)
    fn()
  }, delay)
  activeVibrationTimers.push(id)
}

function getVibrator() {
  if (!vibratorInstance) {
    try {
      vibratorInstance = new Vibrator()
    } catch (e) {
      console.log('[Haptics] Error inicializando vibrador:', e)
    }
  }
  return vibratorInstance
}

export function stopVibration() {
  clearVibrationTimers()
  const vib = getVibrator()
  if (vib) {
    try { vib.stop() } catch (e) {}
  }
}

/**
 * Vibración corta y sutil de confirmación al pulsar un botón
 */
export function vibrateShort() {
  const vib = getVibrator()
  if (vib) {
    try {
      clearVibrationTimers()
      vib.start()
      scheduleVib(() => {
        try { vib.stop() } catch (err) {}
      }, 50)
    } catch (e) {
      console.log('[Haptics] Error vibrateShort:', e)
    }
  }
}

/**
 * Alarma de fin de descanso: Patrón potente e inconfundible en la muñeca
 * (Bip-Bip largo)
 */
export function vibrateRestFinished() {
  const vib = getVibrator()
  if (vib) {
    try {
      clearVibrationTimers()
      // Ráfaga 1
      vib.start()
      scheduleVib(() => {
        try { vib.stop() } catch (err) {}
        scheduleVib(() => {
          try {
            vib.start()
            scheduleVib(() => {
              try { vib.stop() } catch (err) {}
              scheduleVib(() => {
                try {
                  vib.start()
                  scheduleVib(() => {
                    try { vib.stop() } catch (err) {}
                  }, 400)
                } catch (err) {}
              }, 120)
            }, 300)
          } catch (err) {}
        }, 120)
      }, 300)
    } catch (e) {
      console.log('[Haptics] Error vibrateRestFinished:', e)
    }
  }
}

/**
 * Pre-aviso háptico a falta de 10 segundos para terminar el descanso
 * Doble pulso breve (80ms - 80ms - 80ms)
 */
export function vibratePreWarning() {
  const vib = getVibrator()
  if (vib) {
    try {
      clearVibrationTimers()
      vib.start()
      scheduleVib(() => {
        try { vib.stop() } catch (err) {}
        scheduleVib(() => {
          try {
            vib.start()
            scheduleVib(() => {
              try { vib.stop() } catch (err) {}
            }, 80)
          } catch (err) {}
        }, 80)
      }, 80)
    } catch (e) {
      console.log('[Haptics] Error vibratePreWarning:', e)
    }
  }
}

