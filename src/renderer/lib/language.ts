// Language matching for the player OSD + the Settings "default language" option.
//
// Vyla exposes no audio-language API (sources are provider streams), but its
// subtitle tracks ARE labelled by language. Users pick a preferred language by
// name in Settings; this maps names ↔ the codes/spellings that show up on track
// labels so a setting of "English" matches labels like "English", "Eng" or "en".

/** Preferred-language name → aliases (ISO codes + spellings) seen on track labels. */
export const LANG_ALIASES: Record<string, string[]> = {
  english: ['english', 'eng', 'en'],
  spanish: ['spanish', 'español', 'espa', 'esp', 'es', 'latino', 'latin'],
  french: ['french', 'français', 'fra', 'fr'],
  german: ['german', 'deutsch', 'ger', 'de'],
  italian: ['italian', 'italiano', 'ita', 'it'],
  portuguese: ['portuguese', 'português', 'por', 'pt'],
  japanese: ['japanese', 'jpn', 'ja', 'jp'],
  korean: ['korean', 'kor', 'ko'],
  chinese: ['chinese', 'chi', 'zh', 'mandarin'],
  hindi: ['hindi', 'hin', 'hi'],
  russian: ['russian', 'rus', 'ru'],
  arabic: ['arabic', 'ara', 'ar'],
};

/** Languages offered by the Settings cycle button (order = cycle order). */
export const LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'German',
  'Italian',
  'Portuguese',
  'Japanese',
  'Korean',
  'Chinese',
  'Hindi',
  'Russian',
  'Arabic',
];

/** True when `label` (a subtitle/source track label) refers to `preferred`. */
export function matchLanguage(preferred: string, label: string): boolean {
  const p = preferred.toLowerCase().trim();
  const l = label.toLowerCase().trim();
  if (!p || !l) return false;
  if (l === p) return true;
  const aliases = LANG_ALIASES[p] ?? [p];
  // exact match for short codes ("en"); substring for fuller names ("English (forced)")
  return aliases.some((a) => l === a || (a.length >= 4 && l.includes(a)));
}