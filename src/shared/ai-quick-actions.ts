export const AI_SIDEBAR_QUICK_ACTIONS = [
  { id: 'synonyms', label: '近义词辨析', bubbleText: '近义词辨析' },
  { id: 'etymology', label: '词根词缀', bubbleText: '词根词缀记忆法' },
  { id: 'collocations', label: '地道搭配', bubbleText: '地道搭配与避坑' },
  { id: 'examples', label: '多语境例句', bubbleText: '多语境例句' },
  { id: 'confusables', label: '形近易混', bubbleText: '形近易混词对比' }
] as const

export type AiSidebarQuickAction = (typeof AI_SIDEBAR_QUICK_ACTIONS)[number]
export type AiSidebarQuickActionId = AiSidebarQuickAction['id']

export function isAiSidebarQuickActionId(value: unknown): value is AiSidebarQuickActionId {
  return typeof value === 'string' && AI_SIDEBAR_QUICK_ACTIONS.some((action) => action.id === value)
}
