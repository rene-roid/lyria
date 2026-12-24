import { CircleAlert, Cloud, LoaderCircle } from 'lucide-react'
import { songStatus } from '@shared/discovery'
import type { Track } from '@shared/types'
import { usePlayerState } from './playerStore'

export function useSongStatus(track: Track | null) {
  return usePlayerState((s) => track && songStatus(track, s.saves))
}

export type Status = ReturnType<typeof useSongStatus>

export function heartLabel(status: Status, liked: boolean): string {
  if (status === 'failed') return 'Retry saving to library'
  if (status === 'saving') return 'Saving…'
  if (status === 'external') return 'Save to library'
  return liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'
}

export function SongStatus({ track, compact }: { track: Track; compact?: boolean }) {
  const status = useSongStatus(track)
  if (!status) return null
  const failed = status === 'failed'
  const saving = status === 'saving'
  const Icon = failed ? CircleAlert : saving ? LoaderCircle : Cloud
  const label = failed ? 'Save failed' : saving ? 'Saving…' : 'Not in your library'
  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1 text-[11px] font-medium ${failed ? 'text-red-300' : 'text-sky-300'}`}
      title={failed ? 'Save failed. Click the heart to retry.' : label}
      aria-label={label}
    >
      <Icon size={14} className={saving ? 'animate-spin' : ''} />
      {(!compact || failed || saving) && label}
    </span>
  )
}
