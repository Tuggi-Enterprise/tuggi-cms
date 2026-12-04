// _shared/osmPoiName.ts
//
// BR-AUDIO-020: the tourist sees the POI name in the chosen language. When OpenStreetMap already
// has that name (`name:<lang>`, kept in `core.attractions.osm_tags` by the TP engine — contract
// `docs/contracts/motor-tp-banco.md`, row `core.attractions.osm_tags`), it is used instead of
// paying Gemini to translate. The one place that decides it; the Gemini fallback is
// `translationUtility.ts#localizePoiName`, which calls this first.
//
// Import-free, so it is testable without network or database.

/**
 * Content language (as stored in `attraction_descriptions.language`) → OSM tags, in order of
 * preference. Covers `SYSTEM_AUDIO_LOCALES` (systemAudioScripts.ts), the app's audio languages.
 *
 * `name:zh` is deliberately absent for `cmn-cn`: OSM does not say which script it is in, and in
 * Taiwan and Hong Kong it is Traditional. Only the explicit `name:zh-Hans` is Simplified.
 */
export const OSM_NAME_TAGS: Readonly<Record<string, readonly string[]>> = {
  'pt-br': ['name:pt-BR', 'name:pt'],
  'pt-pt': ['name:pt-PT', 'name:pt'],
  'en-us': ['name:en-US', 'name:en'],
  'en-gb': ['name:en-GB', 'name:en'],
  'es-es': ['name:es'],
  'fr-fr': ['name:fr'],
  'de-de': ['name:de'],
  'it-it': ['name:it'],
  'ja-jp': ['name:ja'],
  'ko-kr': ['name:ko'],
  'cmn-cn': ['name:zh-Hans'],
  'ru-ru': ['name:ru'],
};

/**
 * A tag equal to the local `name` is usually a copy, not a translation — except when the target
 * IS the POI's local language. `core.attractions` has no language column, so the local language
 * is read from the script of the name, and only where the script belongs to one language of the
 * list: Hangul is Korean, kana is Japanese, Han without kana or Hangul is Chinese (and the tag
 * itself says Simplified). Latin and Cyrillic are shared by several languages, so an equal value
 * there falls back to Gemini, as before.
 */
const LOCAL_SCRIPT: Readonly<Record<string, (name: string) => boolean>> = {
  'ko-kr': (n) => /\p{Script=Hangul}/u.test(n),
  'ja-jp': (n) => /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(n),
  'cmn-cn': (n) =>
    /\p{Script=Han}/u.test(n) && !/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(n),
};

export interface OsmPoiNameInput {
  /** `core.attractions.osm_tags`, any shape — only string values of the tags above are read. */
  osmTags: unknown;
  /** Content language code, lower case (`attraction_descriptions.language`). */
  language: string;
  /** The POI's local name, `core.attractions.name`. */
  localName: string;
  /** `attraction_descriptions.name` already stored for this language, if any. */
  curatedName?: string | null;
}

/**
 * The name OSM already has in `language`, or null when Gemini must translate. Null when a name is
 * already stored for the language (a curated name is never replaced by a tag), when the language
 * has no tag, when the tag is empty, or when it only repeats the local name in a language that is
 * not the POI's own.
 */
export function pickOsmPoiName(input: OsmPoiNameInput): string | null {
  if (typeof input.curatedName === 'string' && input.curatedName.trim()) return null;
  const tags = input.osmTags;
  if (!tags || typeof tags !== 'object') return null;
  const language = input.language.toLowerCase();
  const local = input.localName.trim();
  for (const key of OSM_NAME_TAGS[language] ?? []) {
    const raw = (tags as Record<string, unknown>)[key];
    if (typeof raw !== 'string') continue;
    const value = raw.trim();
    if (!value) continue;
    if (value !== local) return value;
    if (LOCAL_SCRIPT[language]?.(value)) return value;
  }
  return null;
}
