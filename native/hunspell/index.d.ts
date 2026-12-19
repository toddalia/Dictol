export class Hunspell {
  constructor(affPath: string, dicPath: string)
  readonly encoding: string
  analyze(word: Buffer): Buffer[]
  stem(word: Buffer): Buffer[]
  spell(word: Buffer): boolean
}
