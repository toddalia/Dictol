import { useState } from 'react'
import { ExternalLink, Globe2, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerHeader,
  DrawerTitle
} from '@/components/ui/drawer'
import type { ResolvedOnlineDictionaryLink } from './api'

function OnlineDictionaryFavicon({ faviconUrl }: { faviconUrl: string }): React.JSX.Element {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const showImage = Boolean(faviconUrl && failedUrl !== faviconUrl)

  return (
    <span className="relative flex size-7 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-background">
      {showImage ? (
        <img
          alt=""
          className="size-full bg-white object-cover"
          loading="lazy"
          onError={() => setFailedUrl(faviconUrl)}
          referrerPolicy="no-referrer"
          src={faviconUrl}
        />
      ) : (
        <Globe2 aria-hidden="true" className="size-3.5 text-muted-foreground" />
      )}
    </span>
  )
}

type OnlineDictionaryDrawerProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  term: string
  links: readonly ResolvedOnlineDictionaryLink[]
}

export function OnlineDictionaryDrawer({
  open,
  onOpenChange,
  term,
  links
}: OnlineDictionaryDrawerProps): React.JSX.Element | null {
  if (links.length === 0) return null

  return (
    <Drawer open={open} onOpenChange={onOpenChange} showSwipeHandle>
      <DrawerContent
        className="mx-auto max-w-[540px] rounded-t-2xl border-t border-border bg-card shadow-2xl sm:border-x"
        finalFocus={(closeType) => closeType === 'keyboard'}
      >
        <div className="mx-auto mt-2 h-1 w-9 shrink-0 rounded-full bg-[var(--border-strong)]" />
        <DrawerHeader className="flex flex-row items-center justify-between gap-2 border-b border-border px-4 pb-3 pt-2">
          <div className="flex min-w-0 items-baseline gap-2">
            <DrawerTitle className="shrink-0 text-sm font-semibold">在线词典</DrawerTitle>
            <span className="truncate text-xs text-muted-foreground">查询「{term}」</span>
          </div>
          <DrawerClose
            render={
              <Button
                aria-label="关闭在线词典"
                className="size-8 shrink-0 rounded-lg text-muted-foreground hover:text-foreground"
                size="icon"
                type="button"
                variant="ghost"
              >
                <X className="size-4" />
              </Button>
            }
          />
        </DrawerHeader>

        <ul className="max-h-[60dvh] overflow-y-auto overscroll-contain px-2 py-2 pb-[calc(1rem+env(safe-area-inset-bottom))]">
          {links.map(({ dictionary, href, host }) => (
            <li key={dictionary.id}>
              <a
                className="flex min-h-12 w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm text-foreground transition-colors hover:bg-[var(--surface-hover)] active:bg-[var(--surface-pressed)]"
                href={href}
                onClick={() => onOpenChange(false)}
                rel="noopener noreferrer"
                target="_blank"
              >
                <OnlineDictionaryFavicon faviconUrl={dictionary.faviconUrl} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">
                    {dictionary.name}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">{host}</span>
                </span>
                <ExternalLink
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              </a>
            </li>
          ))}
        </ul>
      </DrawerContent>
    </Drawer>
  )
}
