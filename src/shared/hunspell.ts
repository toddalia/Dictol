export const MAX_HUNSPELL_FORMS = 64
export const MAX_HUNSPELL_PATH_LENGTH = 4096
export const MAX_HUNSPELL_WORD_LENGTH = 80
export const MAX_HUNSPELL_PHRASE_WORDS = 5

export type HunspellSourceSetting = {
  path: string
  name: string
  enabled: boolean
  loadError?: string
}

export function isHunspellWord(word: string): boolean {
  return (
    word.length <= MAX_HUNSPELL_WORD_LENGTH &&
    /^[\p{L}\p{M}\p{Pd}'’·\u00b4\u02b9\u02ca\u02cb\u2032`]+$/u.test(word) &&
    /\p{L}/u.test(word)
  )
}

/** Two to five valid words separated by whitespace, e.g. `went on`. */
export function isHunspellPhrase(phrase: string): boolean {
  if (phrase.length > MAX_HUNSPELL_WORD_LENGTH) return false
  const tokens = phrase.trim().split(/\s+/)
  return (
    tokens.length >= 2 && tokens.length <= MAX_HUNSPELL_PHRASE_WORDS && tokens.every(isHunspellWord)
  )
}

export function isHunspellQuery(query: string): boolean {
  return isHunspellWord(query) || isHunspellPhrase(query)
}
