// Short tones for what should be heard without looking: off until switched on in the notification log.
import type { Level } from "./notify";

const KEY = "ex-sound";
let ctx: AudioContext | null = null;
export const soundOn = () => localStorage.getItem(KEY) === "on";

// rising for good news, two low notes for trouble
const TUNES: Record<Level, number[]> = { ok: [660, 880], info: [620], warn: [520, 520], error: [330, 247] };

export function play(level: Level, force = false) {
  if (!force && !soundOn()) return;
  try {
    ctx ??= new AudioContext();
    void ctx.resume();
    TUNES[level].forEach((hz, i) => {
      const tone = ctx!.createOscillator(), vol = ctx!.createGain();
      const t = ctx!.currentTime + i * 0.13;
      tone.type = "sine"; tone.frequency.value = hz;
      vol.gain.setValueAtTime(0.0001, t);
      vol.gain.exponentialRampToValueAtTime(0.16, t + 0.015);
      vol.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
      tone.connect(vol).connect(ctx!.destination);
      tone.start(t); tone.stop(t + 0.13);
    });
  } catch { /* no sound device: the pop-up still shows */ }
}

export function setSound(on: boolean) {
  localStorage.setItem(KEY, on ? "on" : "off");
  if (on) play("ok", true); // a browser only allows sound after a click, so this also unlocks it
}
