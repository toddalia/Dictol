export type HunspellWork =
  | { action: 'open'; path: string }
  | { action: 'forget'; path: string }
  | { action: 'lookup'; paths: string[]; word: string }

export type HunspellResult =
  | { action: 'open'; path: string; name: string }
  | { action: 'forget' }
  | { action: 'lookup'; forms: string[] }

export type HunspellRequest = HunspellWork & { id: number }
export type HunspellResponse = { id: number } & ({ result: HunspellResult } | { error: string })
