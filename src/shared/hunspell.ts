export const MAX_HUNSPELL_FORMS = 16
export const MAX_HUNSPELL_PATH_LENGTH = 4096
export const MAX_HUNSPELL_WORD_LENGTH = 80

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
