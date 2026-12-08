export type MouseNavigationDirection = 'back' | 'forward'

function getMouseNavigationDirection(button: number): MouseNavigationDirection | undefined {
  if (button === 3) return 'back'
  if (button === 4) return 'forward'
  return undefined
}

export function installMouseNavigationGuard(
  onNavigate: (direction: MouseNavigationDirection) => void,
  target: Pick<Window, 'addEventListener' | 'removeEventListener'> = window
): () => void {
  const blockNavigationButton = (event: MouseEvent): void => {
    if (getMouseNavigationDirection(event.button) === undefined) return
    event.preventDefault()
    event.stopPropagation()
  }

  const handleMouseUp = (event: MouseEvent): void => {
    const direction = getMouseNavigationDirection(event.button)
    if (direction === undefined) return
    event.preventDefault()
    event.stopPropagation()
    onNavigate(direction)
  }

  target.addEventListener('mousedown', blockNavigationButton, true)
  target.addEventListener('auxclick', blockNavigationButton, true)
  target.addEventListener('mouseup', handleMouseUp, true)

  return () => {
    target.removeEventListener('mousedown', blockNavigationButton, true)
    target.removeEventListener('auxclick', blockNavigationButton, true)
    target.removeEventListener('mouseup', handleMouseUp, true)
  }
}
