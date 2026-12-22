import type { DictionaryRecordRequest } from '@dictol/mdict-native'
import type { DidxIndex, DidxMatch } from './didx-query-service'

const MAX_SENSES_PER_WORD = 10

export type RecordRequests = { requests: DictionaryRecordRequest[]; isTruncated: boolean }

export async function collectRecordRequests(
  index: Pick<DidxIndex, 'exactBatch'>,
  headwords: readonly string[]
): Promise<RecordRequests> {
  return buildRecordRequests(await index.exactBatch([...headwords]))
}

/** 按查询优先级展开词头，只在同一词头内按 MDX 原始 Key 顺序排序和截断。 */
export function buildRecordRequests(groups: readonly (readonly DidxMatch[])[]): RecordRequests {
  const requests: DictionaryRecordRequest[] = []
  let isTruncated = false
  for (const matches of groups) {
    const ordered = matches.toSorted((a, b) =>
      a.keyOrdinal < b.keyOrdinal ? -1 : a.keyOrdinal > b.keyOrdinal ? 1 : 0
    )
    isTruncated ||= matches.length > MAX_SENSES_PER_WORD
    for (const { keyText, locator } of ordered.slice(0, MAX_SENSES_PER_WORD)) {
      requests.push({ headword: keyText, locator })
    }
  }
  return { requests, isTruncated }
}
