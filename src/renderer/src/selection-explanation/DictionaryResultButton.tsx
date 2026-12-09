import { BookOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useReturnToDictionary } from '@/hooks/use-explanation-mode'

export function DictionaryResultButton({
  requestId,
  label = '查询词典'
}: {
  requestId: number
  label?: string
}): React.JSX.Element {
  const returnToDictionary = useReturnToDictionary()
  return (
    <Button
      aria-label={label}
      className="no-drag size-7 shrink-0"
      disabled={returnToDictionary.isPending}
      onClick={() => returnToDictionary.mutate(requestId)}
      size="icon"
      title={returnToDictionary.isError ? '打开词典失败，点击重试' : label}
      type="button"
      variant="ghost"
    >
      <BookOpen aria-hidden="true" />
    </Button>
  )
}
