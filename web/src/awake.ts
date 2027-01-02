import { native } from "./phone/native.ts";

let wanted = false, lock: WakeLockSentinel | null = null;
/** Browsers let go of the screen whenever the page is hidden, so it's asked for again each time the page comes back. */
async function hold() {
  if (!wanted || lock || document.hidden) return;
  const l = await navigator.wakeLock?.request("screen").catch(() => null);
  if (!l) return;
  if (!wanted || lock) return void l.release();
  lock = l;
  l.addEventListener("release", () => { if (lock === l) lock = null; });
}
/** Keeps the screen on, for as long as someone is steering by it. */
export function keepAwake(on: boolean) {
  if (PHONE && !IPHONE) return void native("screen.awake", { on }).catch(() => {});
  if (on && !wanted) document.addEventListener("visibilitychange", hold);
  if (!on) document.removeEventListener("visibilitychange", hold);
  wanted = on;
  if (on) return void hold();
  void lock?.release();
  lock = null;
}

let audio: AudioContext | null = null;
/** Browsers allow sound only once the page has been pressed, so this is called from a button. */
export function readySound() {
  try {
    audio ??= new AudioContext();
    if (audio.state !== "running") void audio.resume().catch(() => {});
  } catch {
    // No sound here. The words on the screen still change.
  }
}
/** Beeps, and shakes a phone that can. */
export function alarm(times: number) {
  navigator.vibrate?.(Array.from({ length: times * 2 - 1 }, (_, i) => (i % 2 ? 150 : 350)));
  readySound();
  if (!audio) return;
  for (let i = 0; i < times; i++) {
    const at = audio.currentTime + 0.05 + i * 0.5, tone = audio.createOscillator(), level = audio.createGain();
    tone.type = "square";
    tone.frequency.value = 1900;
    level.gain.setValueAtTime(0.0001, at);
    level.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
    level.gain.setValueAtTime(0.35, at + 0.3);
    level.gain.exponentialRampToValueAtTime(0.0001, at + 0.34);
    tone.connect(level).connect(audio.destination);
    tone.start(at);
    tone.stop(at + 0.36);
  }
}
