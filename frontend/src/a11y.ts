import type { Prefs } from "./types";

const PREFS_KEY = "relay.prefs";

export const LANGUAGES: { code: string; name: string }[] = [
  { code: "en", name: "English" },
  { code: "es", name: "Español" },
  { code: "fr", name: "Français" },
  { code: "pt", name: "Português" },
  { code: "de", name: "Deutsch" },
  { code: "it", name: "Italiano" },
  { code: "ar", name: "العربية" },
  { code: "pl", name: "Polski" },
  { code: "zh", name: "中文" },
  { code: "ja", name: "日本語" },
];

export function loadPrefs(): Prefs {
  const defaults: Prefs = { captions: true, audio: false, calm: false, vibrate: true, lang: "en", onboarded: false };
  try {
    return { ...defaults, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") };
  } catch {
    return defaults;
  }
}

export function savePrefs(p: Prefs) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}

// ---------- screen reader announcements
export function announce(text: string, urgent = false) {
  const el = document.getElementById(urgent ? "sr-assertive" : "sr-polite");
  if (!el || !text) return;
  el.textContent = "";
  setTimeout(() => (el.textContent = text), 50);
}

// ---------- haptics (Android Chrome; iOS Safari ignores navigator.vibrate)
export const HAPTICS = {
  newCheck: [300, 120, 300],
  stage: [180],
  decisionSoon: [80, 80, 80],
  decision: [600, 150, 600],
};

export function buzz(prefs: Prefs, pattern: number[]) {
  if (prefs.vibrate && "vibrate" in navigator) navigator.vibrate(pattern);
}

// ---------- speech (browser TTS)
let voicesReady = false;
if ("speechSynthesis" in window) {
  speechSynthesis.onvoiceschanged = () => (voicesReady = true);
}

export function speak(prefs: Prefs, text: string, interrupt = false) {
  if (!prefs.audio || !text || !("speechSynthesis" in window)) return;
  if (interrupt) speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = prefs.lang;
  u.rate = prefs.calm ? 0.9 : 1.0;
  if (voicesReady) {
    const v = speechSynthesis.getVoices().find((v) => v.lang.toLowerCase().startsWith(prefs.lang));
    if (v) u.voice = v;
  }
  speechSynthesis.speak(u);
}

// ---------- translation via Mistral (cached)
const cache = new Map<string, string>();

export async function translateMany(texts: string[], lang: string): Promise<string[]> {
  if (lang === "en") return texts;
  const missing = [...new Set(texts.filter((t) => t && !cache.has(`${lang}|${t}`)))];
  if (missing.length) {
    try {
      const r = await fetch("/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lang, texts: missing }),
      });
      const { texts: out } = await r.json();
      missing.forEach((t, i) => cache.set(`${lang}|${t}`, out[i] ?? t));
    } catch {
      /* keep English on failure */
    }
  }
  return texts.map((t) => cache.get(`${lang}|${t}`) ?? t);
}

export function tr(text: string, lang: string): string {
  return lang === "en" ? text : cache.get(`${lang}|${text}`) ?? text;
}
