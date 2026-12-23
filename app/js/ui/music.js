// Main menu music: two songs in a shuffled loop while the main menu is open, fading out when a game starts.
// Music: "Arabian Cinematic Trailer" by arctsound and "Electronic Ambient Chill Mix" by DejcoArt (Pixabay).
import { prefs } from './storage.js';

const TRACKS = (typeof window !== 'undefined' && window.TE_MUSIC) || ['audio/menu-1.mp3', 'audio/menu-2.mp3'];
const VOL = 0.42;
export const music = { on: prefs.get().music !== false };
let audio = null, order = [], fadeT = null, wantPlaying = false, unlockArmed = false;

function nextTrack() {
  if (!order.length) order = TRACKS.map((_, i) => i).sort(() => Math.random() - 0.5);
  return TRACKS[order.shift()];
}
// songs are loaded whole into memory first (blob URL): this plays everywhere, including app file servers
// that can't stream media in pieces
const blobs = new Map();
function load(url) {
  if (url.startsWith('data:')) return Promise.resolve(url);
  if (!blobs.has(url)) blobs.set(url, fetch(url).then(r => r.blob()).then(b => URL.createObjectURL(b)).catch(() => url));
  return blobs.get(url);
}
let loading = null;
function setTrack(url) { loading = load(url).then(src => { audio.src = src; loading = null; }); return loading; }
function ensure() {
  if (audio) return audio;
  audio = new Audio(); audio.preload = 'auto'; audio.volume = 0;
  audio.addEventListener('ended', () => { setTrack(nextTrack()).then(() => { if (wantPlaying && music.on) audio.play().catch(() => {}); }); });
  setTrack(nextTrack());
  return audio;
}
function fadeTo(target, ms, done) {
  clearInterval(fadeT); const a = ensure(), from = a.volume, t0 = performance.now();
  fadeT = setInterval(() => {
    const k = Math.min(1, (performance.now() - t0) / ms); a.volume = Math.max(0, Math.min(1, from + (target - from) * k));
    if (k >= 1) { clearInterval(fadeT); done?.(); }
  }, 40);
}
// start (or keep) playing; browsers only allow sound after the first click or key press, so wait for one if needed
export function musicPlay() {
  wantPlaying = true; if (!music.on) return;
  const a = ensure();
  Promise.resolve(loading).then(() => a.play()).then(() => { if (wantPlaying) fadeTo(VOL, 1500); }).catch(() => {
    if (unlockArmed) return; unlockArmed = true;
    const go = () => { unlockArmed = false; window.removeEventListener('pointerdown', go, true); window.removeEventListener('keydown', go, true); if (wantPlaying && music.on) musicPlay(); };
    window.addEventListener('pointerdown', go, true); window.addEventListener('keydown', go, true);
  });
}
// fade out and pause (when a game starts)
export function musicStop(ms = 1600) {
  wantPlaying = false; if (!audio || audio.paused) return;
  fadeTo(0, ms, () => { if (!wantPlaying) audio.pause(); });
}
export function setMusic(on) {
  music.on = on; prefs.set({ music: on });
  if (on && wantPlaying) musicPlay(); else if (!on && audio) { const w = wantPlaying; musicStop(500); wantPlaying = w; }
}
// follow the main menu: music while it's open, fade out as soon as it closes
export function initMusic() {
  const menu = document.getElementById('menu'); if (!menu) return;
  const sync = () => (menu.hidden ? musicStop() : musicPlay());
  new MutationObserver(sync).observe(menu, { attributes: true, attributeFilter: ['hidden'] });
  sync();
}
export const musicState = () => ({ playing: !!audio && !audio.paused, volume: audio ? +audio.volume.toFixed(2) : 0, track: audio ? audio.src.slice(-14) : '' });
