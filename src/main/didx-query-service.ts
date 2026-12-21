export interface DidxMatch {
  keyText: string
  normalizedKey: string
  locator: Buffer
  keyOrdinal: bigint
  matchKind: string
  distance?: number
}

export interface DidxCancelTokenLike {
  cancel(): void
  readonly isCancelled?: boolean
}

export interface DidxQueryOptions {
  signal?: AbortSignal
  cancelToken?: DidxCancelTokenLike
}

export interface DidxIndex {
  exact(
    query: string,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  exactMany(
    queries: string[],
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[][]>
  loose(
    query: string,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  prefix(
    query: string,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  normalCandidates(
    query: string,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  fuzzy(
    query: string,
    distance?: number | null,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  wildcard(
    pattern: string,
    limit?: number | null,
    cancelToken?: DidxCancelTokenLike | null
  ): Promise<DidxMatch[]>
  candidates(query: string, limit?: number): Promise<DidxMatch[]>
}

export function isDidxCancelledError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'Cancelled'
  )
}

export async function withDidxAbortSignal<T>(
  signal: AbortSignal | undefined,
  createToken: () => DidxCancelTokenLike,
  run: (options?: DidxQueryOptions) => Promise<T>
): Promise<T> {
  if (!signal) return run(undefined)
  const cancelToken = createToken()
  if (signal.aborted) {
    cancelToken.cancel()
    return run({ signal, cancelToken })
  }
  const onAbort = (): void => {
    cancelToken.cancel()
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await run({ signal, cancelToken })
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

export interface EnabledDidxIndex {
  dictionaryId: number
  index: DidxIndex
}

export type DictionaryDidxMatch = DidxMatch & {
  dictionaryId: number
}

// Exact queries may rank the spelling typed by the user first. The smallest
// ordinal is stable for the whole set, even when its first spelling changes.
export function exactMatchOrdinal(matches: readonly DidxMatch[]): bigint {
  return matches.reduce((first, match) => (match.keyOrdinal < first.keyOrdinal ? match : first))
    .keyOrdinal
}

export type DidxCandidate = DictionaryDidxMatch & {
  dictionaryIds: number[]
  isBaseForm?: boolean
}

const DEFAULT_LIMIT = 50
const DEFAULT_QUERY_CONCURRENCY = 8

export class DidxQueryService {
  constructor(
    private readonly dictionaries: readonly EnabledDidxIndex[],
    private readonly queryConcurrency = DEFAULT_QUERY_CONCURRENCY
  ) {
    if (!Number.isSafeInteger(queryConcurrency) || queryConcurrency < 1) {
      throw new Error('查询并发数必须是大于 0 的整数')
    }
  }

  async exact(query: string, options?: DidxQueryOptions): Promise<DictionaryDidxMatch[]> {
    const isCancelled = createCancellationCheck(options)
    if (isCancelled()) return []
    return this.queryEach(
      (index) => index.exact(query, undefined, options?.cancelToken),
      isCancelled
    )
  }

  async exactMany(
    queries: readonly string[],
    options?: DidxQueryOptions
  ): Promise<DictionaryDidxMatch[][]> {
    const empty = (): DictionaryDidxMatch[][] => queries.map(() => [])
    if (queries.length === 0) return []
    const isCancelled = createCancellationCheck(options)
    if (isCancelled()) return empty()
    const cancelToken = options?.cancelToken
    const perDictionary = await mapWithConcurrency(
      this.dictionaries,
      this.queryConcurrency,
      async ({ dictionaryId, index }) => {
        if (isCancelled()) return empty()
        try {
          const lists =
            typeof index.exactMany === 'function'
              ? await index.exactMany([...queries], undefined, cancelToken)
              : await Promise.all(
                  queries.map((query) => index.exact(query, undefined, cancelToken))
                )
          if (isCancelled()) return empty()
          return lists.map((matches) => matches.map((match) => ({ ...match, dictionaryId })))
        } catch (error) {
          if (isDidxCancelledError(error) || isCancelled()) return empty()
          throw error
        }
      },
      isCancelled
    )
    if (isCancelled()) return empty()
    return queries.map((_, queryIndex) => perDictionary.flatMap((lists) => lists[queryIndex] ?? []))
  }

  async candidate(
    query: string,
    limit = DEFAULT_LIMIT,
    options?: DidxQueryOptions,
    baseForms?: Promise<DictionaryDidxMatch[][]>
  ): Promise<DidxCandidate[]> {
    limit = boundedLimit(limit)
    const isCancelled = createCancellationCheck(options)
    if (isCancelled()) return []
    const cancelToken = options?.cancelToken
    const wildcard = isSupportedWildcardPattern(query)
    const ordinary = wildcard
      ? this.queryEach((index) => index.wildcard(query, limit, cancelToken), isCancelled)
      : this.normalCandidates(query, limit, cancelToken, isCancelled)
    const [matches, forms] = await Promise.all([ordinary, baseForms])
    if (isCancelled()) return []
    if (forms?.length) {
      const candidates = this.mergeCandidates(matches, matches.length, query)
      return rankWithBaseForms(query, candidates, forms).slice(0, limit)
    }
    let candidates = this.mergeCandidates(matches, limit, query)
    if (!wildcard && candidates.length === 0) {
      if (isCancelled()) return []
      const fuzzy = await this.queryEach(
        (index) => index.fuzzy(query, undefined, limit, cancelToken),
        isCancelled
      )
      if (isCancelled()) return []
      candidates = this.mergeFuzzyCandidates(fuzzy, limit, query)
    }
    return candidates
  }

  private mergeCandidates(
    matches: DictionaryDidxMatch[],
    limit: number,
    query: string
  ): DidxCandidate[] {
    const grouped = new Map<string, DidxCandidate>()
    for (const match of sortCandidates(matches, query)) {
      if (match.matchKind === 'fuzzy' && sharedPrefixLength(query, match.keyText) === 0) {
        continue
      }
      const candidateKey = match.keyText.toLowerCase()
      const existing = grouped.get(candidateKey)
      if (existing) {
        if (!existing.dictionaryIds.includes(match.dictionaryId)) {
          existing.dictionaryIds.push(match.dictionaryId)
        }
      } else {
        grouped.set(candidateKey, { ...match, dictionaryIds: [match.dictionaryId] })
      }
    }
    return [...grouped.values()].slice(0, limit)
  }

  private mergeFuzzyCandidates(
    matches: DictionaryDidxMatch[],
    limit: number,
    query: string
  ): DidxCandidate[] {
    let bestDistance: number | undefined
    for (const match of matches) {
      if (
        match.matchKind === 'fuzzy' &&
        match.distance !== undefined &&
        (bestDistance === undefined || match.distance < bestDistance)
      ) {
        bestDistance = match.distance
      }
    }
    if (bestDistance === undefined) return []
    return this.mergeCandidates(
      matches.filter((match) => match.matchKind === 'fuzzy' && match.distance === bestDistance),
      limit,
      query
    )
  }

  private async normalCandidates(
    query: string,
    limit: number,
    cancelToken: DidxCancelTokenLike | undefined,
    isCancelled: () => boolean
  ): Promise<DictionaryDidxMatch[]> {
    return this.queryEach((index) => index.normalCandidates(query, limit, cancelToken), isCancelled)
  }

  private async queryEach(
    query: (index: DidxIndex) => Promise<DidxMatch[]>,
    isCancelled: () => boolean
  ): Promise<DictionaryDidxMatch[]> {
    const groups = await mapWithConcurrency(
      this.dictionaries,
      this.queryConcurrency,
      async ({ dictionaryId, index }) => {
        if (isCancelled()) return []
        try {
          const matches = await query(index)
          if (isCancelled()) return []
          return matches.map((match) => ({ ...match, dictionaryId }))
        } catch (error) {
          if (isDidxCancelledError(error) || isCancelled()) return []
          throw error
        }
      },
      isCancelled
    )
    if (isCancelled()) return []
    return groups.flat()
  }
}

function rankWithBaseForms(
  query: string,
  candidates: DidxCandidate[],
  forms: DictionaryDidxMatch[][]
): DidxCandidate[] {
  const original: DidxCandidate[] = []
  const phrases: DidxCandidate[] = []
  const prefixes: DidxCandidate[] = []
  const loose: DidxCandidate[] = []
  const input = query.normalize('NFC').toLowerCase()
  for (const candidate of candidates) {
    const key = candidate.keyText.normalize('NFC').toLowerCase()
    if (candidate.matchKind === 'exact' || candidate.matchKind === 'case-insensitive')
      original.push(candidate)
    else if (key.startsWith(input + ' ')) phrases.push(candidate)
    else if (candidate.matchKind === 'prefix') prefixes.push(candidate)
    else loose.push(candidate)
  }
  const related = forms.map((matches) => ({
    ...matches[0],
    isBaseForm: true,
    dictionaryIds: [...new Set(matches.map((match) => match.dictionaryId))]
  }))
  const ranked = new Map<string, DidxCandidate>()
  for (const candidate of [...original, ...related, ...phrases, ...prefixes, ...loose]) {
    const key = candidate.keyText.normalize('NFC').toLowerCase()
    if (!ranked.has(key)) ranked.set(key, candidate)
  }
  return [...ranked.values()]
}

function createCancellationCheck(options?: DidxQueryOptions): () => boolean {
  if (!options?.signal && !options?.cancelToken) return () => false
  return () => Boolean(options.signal?.aborted || options.cancelToken?.isCancelled)
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  mapper: (value: T) => Promise<R>,
  shouldStop: () => boolean
): Promise<R[]> {
  const results: R[] = []
  let nextIndex = 0
  const worker = async (): Promise<void> => {
    while (true) {
      if (shouldStop()) return
      const index = nextIndex++
      if (index >= values.length) return
      results[index] = await mapper(values[index])
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, () => worker()))
  return results.filter((entry): entry is R => entry !== undefined)
}

function isSupportedWildcardPattern(query: string): boolean {
  if (!query.includes('*') && !query.includes('?')) return false
  const term = query.trimStart()
  return !term.startsWith('*') && !term.startsWith('?')
}

function boundedLimit(limit: number): number {
  if (!Number.isFinite(limit)) throw new RangeError('DIDX limit must be finite')
  return Math.max(0, Math.min(10_000, Math.floor(limit)))
}

function sortCandidates(matches: DictionaryDidxMatch[], query: string): DictionaryDidxMatch[] {
  const dictionaryOrder = new Map(
    matches.map(({ dictionaryId }) => dictionaryId).map((id, index) => [id, index])
  )
  return matches.sort((left, right) => {
    const rankDifference = candidateRank(left) - candidateRank(right)
    if (rankDifference !== 0) return rankDifference

    if (left.matchKind === 'prefix') {
      const lengthDifference = Array.from(left.keyText).length - Array.from(right.keyText).length
      if (lengthDifference !== 0) return lengthDifference
    }

    if (left.matchKind === 'fuzzy' && right.matchKind === 'fuzzy') {
      const distanceDifference = (left.distance ?? 0) - (right.distance ?? 0)
      if (distanceDifference !== 0) return distanceDifference

      const sharedPrefixDifference =
        sharedPrefixLength(query, right.keyText) - sharedPrefixLength(query, left.keyText)
      if (sharedPrefixDifference !== 0) return sharedPrefixDifference

      const queryLength = fuzzyComparisonKey(query).length
      const lengthDifference =
        Math.abs(fuzzyComparisonKey(left.keyText).length - queryLength) -
        Math.abs(fuzzyComparisonKey(right.keyText).length - queryLength)
      if (lengthDifference !== 0) return lengthDifference
    } else {
      const distanceDifference = (left.distance ?? 0) - (right.distance ?? 0)
      if (distanceDifference !== 0) return distanceDifference
    }

    const normalizedDifference = compareKeys(left.normalizedKey, right.normalizedKey)
    if (normalizedDifference !== 0) return normalizedDifference

    const displayDifference = compareKeys(left.keyText, right.keyText)
    if (displayDifference !== 0) return displayDifference

    const dictionaryDifference =
      (dictionaryOrder.get(left.dictionaryId) ?? 0) - (dictionaryOrder.get(right.dictionaryId) ?? 0)
    if (dictionaryDifference !== 0) return dictionaryDifference

    return left.keyOrdinal < right.keyOrdinal ? -1 : left.keyOrdinal > right.keyOrdinal ? 1 : 0
  })
}

// Match Rust's UTF-8 ordering so per-dictionary Top-K remains valid after merging.
function compareKeys(left: string, right: string): number {
  return Buffer.compare(Buffer.from(left), Buffer.from(right))
}

function fuzzyComparisonKey(value: string): string {
  return value
    .trim()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase()
}

function sharedPrefixLength(left: string, right: string): number {
  const leftChars = Array.from(fuzzyComparisonKey(left))
  const rightChars = Array.from(fuzzyComparisonKey(right))
  let length = 0
  while (length < leftChars.length && leftChars[length] === rightChars[length]) length += 1
  return length
}

function candidateRank(match: DidxMatch): number {
  if (match.matchKind === 'exact') return 0
  if (match.matchKind === 'case-insensitive') return 1
  if (match.matchKind === 'loose') return 2
  if (match.matchKind === 'prefix') return 3
  if (match.matchKind === 'fuzzy') return 4
  return 5
}
