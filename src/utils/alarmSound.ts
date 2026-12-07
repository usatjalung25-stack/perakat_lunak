let sharedAudioCtx: AudioContext | null = null;
let alarmOscillatorA: OscillatorNode | null = null;
let alarmOscillatorB: OscillatorNode | null = null;
let alarmIntervalId: number | null = null;
let alarmAutoStopId: number | null = null;

function ensureAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Call during a user gesture (e.g. clicking "Mulai Kerjakan Pre-test")
 * so subsequent background/blur alarm triggers play loudly without browser autoplay blocks.
 */
export function unlockAlarmAudio(): void {
  const ctx = ensureAudioContext();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.02);
  } catch {
    // Ignore audio unlock error on restricted headless browsers
  }
}

export function stopLoudAlarmSiren(): void {
  if (alarmIntervalId !== null) {
    window.clearInterval(alarmIntervalId);
    alarmIntervalId = null;
  }
  if (alarmAutoStopId !== null) {
    window.clearTimeout(alarmAutoStopId);
    alarmAutoStopId = null;
  }
  try {
    alarmOscillatorA?.stop();
    alarmOscillatorA?.disconnect();
  } catch {
    // Ignore stop error
  }
  try {
    alarmOscillatorB?.stop();
    alarmOscillatorB?.disconnect();
  } catch {
    // Ignore stop error
  }
  alarmOscillatorA = null;
  alarmOscillatorB = null;
}

export function startLoudAlarmSiren(durationMs: number = 4500): boolean {
  stopLoudAlarmSiren();
  try {
    navigator.vibrate?.([350, 120, 350, 120, 450]);
  } catch {
    // Ignore vibration errors
  }

  const ctx = ensureAudioContext();
  if (!ctx) return false;

  try {
    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.85, ctx.currentTime);
    masterGain.connect(ctx.destination);

    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    oscA.type = 'sawtooth';
    oscB.type = 'square';
    oscA.frequency.setValueAtTime(980, ctx.currentTime);
    oscB.frequency.setValueAtTime(1460, ctx.currentTime);

    const subGain = ctx.createGain();
    subGain.gain.setValueAtTime(0.45, ctx.currentTime);
    oscB.connect(subGain);
    oscA.connect(masterGain);
    subGain.connect(masterGain);

    oscA.start();
    oscB.start();
    alarmOscillatorA = oscA;
    alarmOscillatorB = oscB;

    let high = true;
    alarmIntervalId = window.setInterval(() => {
      high = !high;
      const now = ctx.currentTime;
      oscA.frequency.setValueAtTime(high ? 1180 : 780, now);
      oscB.frequency.setValueAtTime(high ? 1680 : 980, now);
    }, 180);

    alarmAutoStopId = window.setTimeout(() => {
      stopLoudAlarmSiren();
    }, durationMs);
    return true;
  } catch {
    return false;
  }
}
