// _shared/system-audio-production.ts
//
// How one clip of system audio is made: the text of a (key, locale), then the voice,
// normalised and encoded. One implementation for the two doors that make it:
// `generate-system-audio` (the CMS, any family, any voice, with the operator's text) and
// `generate-notice-audio` (the app, #1539: a notice in the tourist's language, from the
// catalogue only, male voice only).
//
// Loudness: Google hands back either a 32 kbps MP3 or LINEAR16. We ask for LINEAR16,
// normalise to −14 LUFS with a −1 dBTP ceiling (Spotify's "Normal" target) and encode
// MP3 at 64 kbps mono, 24 kHz — the voice's native rate.

import { translateSystemAudioLine } from './translationUtility.ts';
import { synthesizeSpeech, type VoiceGender, type VoiceTier } from './ttsGenerator.ts';
import {
  decodeWavToMono,
  monoToPcm16,
  normalizeLoudness,
  SPOTIFY_CEILING_DBTP,
  SPOTIFY_TARGET_LUFS,
} from './loudness.ts';
import { DEFAULT_MP3_KBPS, encodeMp3Mono } from './mp3Encoder.ts';
import { getScript, SOURCE_LOCALE } from './systemAudioScripts.ts';

/**
 * Speaking rate for system audio. 1.0, not the 1.1 the POI narration uses: these are
 * one-line clips where clarity beats pace, and a rushed "à sua esquerda" is a cue the
 * driver has to replay in their head.
 */
export const SYSTEM_SPEAKING_RATE = 1.0;

export interface ResolvedText {
  text: string;
  /** True when Gemini produced it, i.e. no human has read this exact line. */
  translated: boolean;
}

/**
 * Text for one (key, locale).
 *
 * The editorial model is one source line in pt-BR and eleven translations of it:
 * the operator writes and approves the pt-BR once, then asks for the other languages.
 * So `override` — the operator's edit of the catalogue line — is a **source**, and it
 * gets translated for every locale that is not pt-BR.
 *
 * `finalText` is the escape hatch for fixing one bad translation: spoken verbatim. Only
 * the CMS door passes either of them; the app's door never does.
 */
export async function resolveSystemAudioText(
  key: string,
  locale: string,
  geminiApiKey: string,
  override?: string,
  finalText?: string,
): Promise<ResolvedText> {
  if (finalText && finalText.trim().length > 0) {
    return { text: finalText.trim(), translated: false };
  }

  const script = getScript(key);
  if (!script) throw new Error(`Unknown system audio key: "${key}"`);

  const source = override?.trim() || script.sourceText;
  if (!source) {
    throw new Error(`Key "${key}" has no copy yet — design has to write the line first`);
  }

  if (locale === SOURCE_LOCALE) return { text: source, translated: false };

  if (!geminiApiKey) throw new Error('GEMINI_API_KEY not configured: cannot translate copy');

  // Tradutor próprio, não o de marketing: aquele manda preservar nome de marca, e
  // com isso o "logo" de `logo à frente` virou logotipo e o inglês falou "Logo ahead".
  const translated = await translateSystemAudioLine(
    source,
    locale,
    geminiApiKey,
    script.family === 'directional' ? 'direction' : 'notice',
  );
  if (!translated || translated.trim().length === 0) {
    throw new Error(`Translation of "${key}" into ${locale} came back empty`);
  }
  return { text: translated.trim(), translated: true };
}

/**
 * Loudness target the operator may ask for, bounded. −24 is quieter than anything we
 * would ship; past −9 the limiter works hard enough to hear, and a direction cue that
 * sounds crushed is worse than one that is a decibel quieter than the music.
 */
export const clampTarget = (requested?: number): number => {
  if (typeof requested !== 'number' || !Number.isFinite(requested)) return SPOTIFY_TARGET_LUFS;
  return Math.max(-24, Math.min(-9, requested));
};

export interface SystemAudioVoiceOptions {
  tier?: VoiceTier;
  voiceName?: string;
  speakingRate?: number;
  effectsProfile?: boolean;
  targetLufs?: number;
  bitrateKbps?: number;
}

/** Synthesises `text` as LINEAR16, normalises it to the target and encodes the MP3. */
export async function produceSystemAudioMp3(
  text: string,
  locale: string,
  gender: VoiceGender,
  ttsApiKey: string,
  options: SystemAudioVoiceOptions = {},
) {
  // 1. Synthesise as LINEAR16 — the only way past Google's 32 kbps MP3 ceiling.
  const synthesis = await synthesizeSpeech(text, locale, gender, ttsApiKey, {
    tier: options.tier ?? 'legacy',
    voiceName: options.voiceName,
    speakingRate: options.speakingRate ?? SYSTEM_SPEAKING_RATE,
    audioEncoding: 'LINEAR16',
    effectsProfile: options.effectsProfile ?? true,
    // No dramatic pause: that break exists to let a POI name land, and these clips
    // have no name in them.
    dramaticPause: false,
  });

  // 2. Normalise to the Spotify target, then encode.
  const targetLufs = clampTarget(options.targetLufs);
  const bitrateKbps = options.bitrateKbps ?? DEFAULT_MP3_KBPS;
  const decoded = decodeWavToMono(new Uint8Array(synthesis.audio));
  const normalized = normalizeLoudness(decoded, targetLufs, SPOTIFY_CEILING_DBTP);
  const mp3 = encodeMp3Mono(monoToPcm16(normalized.audio), normalized.audio.sampleRate, bitrateKbps);

  return { mp3, synthesis, normalized, targetLufs, bitrateKbps };
}
