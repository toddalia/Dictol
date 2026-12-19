import { LoaderCircle, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  useHunspellSources,
  useImportHunspellSource,
  useRemoveHunspellSource,
  useSetHunspellSourceEnabled
} from '@/hooks/use-hunspell-sources'

export function HunspellSourcesPage(): React.JSX.Element {
  const { data: sources = [], error, isLoading } = useHunspellSources()
  const importSource = useImportHunspellSource()
  const setEnabled = useSetHunspellSourceEnabled()
  const removeSource = useRemoveHunspellSource()
  const isUpdating = importSource.isPending || setEnabled.isPending || removeSource.isPending

  return (
    <section>
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="space-y-1 text-xs leading-5 text-muted-foreground">
          <p>
            Hunspell 根据规则还原词形，释义由本地词典提供。{' '}
            <a
              className="text-primary underline underline-offset-2"
              href="https://github.com/LibreOffice/dictionaries"
              target="_blank"
              rel="noreferrer"
            >
              下载 LibreOffice 多语种规则
            </a>
          </p>
          <p>
            选择 <code>.aff</code> 文件（同一目录下需有同名 <code>.dic</code> 文件）或{' '}
            <code>.bundle.json</code> 文件。移动文件后，请从新位置重新添加规则。
          </p>
        </div>
        <Button
          className="shrink-0"
          disabled={isUpdating}
          onClick={() =>
            importSource.mutate(undefined, {
              onError: (error) => toast.error('添加规则失败', { description: error.message })
            })
          }
          size="sm"
          type="button"
        >
          {importSource.isPending ? <LoaderCircle className="animate-spin" /> : <Plus />}
          添加规则
        </Button>
      </div>

      <div className="overflow-hidden rounded-lg border border-border bg-muted/30">
        {isLoading ? (
          <p className="bg-card px-4 py-5 text-sm text-muted-foreground">正在加载…</p>
        ) : error ? (
          <p className="bg-card px-4 py-5 text-sm text-destructive" role="alert">
            无法加载 Hunspell 规则。{error.message}
          </p>
        ) : sources.length === 0 ? (
          <p className="bg-card px-4 py-5 text-sm text-muted-foreground">
            还没有添加 Hunspell 规则。
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {sources.map((source) => (
              <li className="flex min-h-16 items-center gap-3 bg-card px-4 py-3" key={source.path}>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{source.name}</p>
                  <p className="mt-1 truncate text-xs text-muted-foreground" title={source.path}>
                    {source.path}
                  </p>
                  {source.loadError && (
                    <p className="mt-1 break-all text-xs text-destructive" role="alert">
                      加载失败，恢复文件后可重新启用。{source.loadError}
                    </p>
                  )}
                </div>
                <Switch
                  aria-label={`启用规则 ${source.name}`}
                  checked={source.enabled && !source.loadError}
                  disabled={isUpdating}
                  onCheckedChange={(enabled) =>
                    setEnabled.mutate(
                      { path: source.path, enabled },
                      {
                        onError: (error) =>
                          toast.error('保存规则状态失败', { description: error.message })
                      }
                    )
                  }
                />
                <Button
                  aria-label={`移除规则 ${source.name}`}
                  className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  disabled={isUpdating}
                  onClick={() =>
                    removeSource.mutate(source.path, {
                      onError: (error) =>
                        toast.error('移除规则失败', { description: error.message })
                    })
                  }
                  size="icon"
                  title="移除规则"
                  type="button"
                  variant="ghost"
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
