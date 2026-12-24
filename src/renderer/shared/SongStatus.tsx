import { CircleAlert, Cloud, FileQuestion, LoaderCircle } from 'lucide-react'
import { songStatus } from '@shared/discovery'
import type { Track } from '@shared/types'
import { usePlayerState } from './playerStore'

export function useSongStatus(track: Track | null) {
  return usePlayerState((s) => track && songStatus(track, s.saves))
}

export type Status = ReturnType<typeof useSongStatus>

export function heartLabel(status: Status, liked: boolean): string {
  if (status === 'held') return 'Save it anyway'
  if (status === 'failed') return 'Retry saving to library'
  if (status === 'saving') return 'Saving…'
  if (status === 'external') return 'Save to library'
  return liked ? 'Remove from Liked Songs' : 'Save to Liked Songs'
}

const badges = {
  external: { icon: Cloud, label: 'Not in your library', color: 'text-sky-300' },
  saving: { icon: LoaderCircle, label: 'Saving…', color: 'text-sky-300' },
  held: { icon: FileQuestion, label: "Couldn't verify this version", color: 'text-amber-300' },
  failed: { icon: CircleAlert, label: 'Save failed', color: 'text-red-300' }
}

export function SongStatus({ track, compact }: { track: Track; compact?: boolean }) {
  const status = useSongStatus(track)
  if (!status) return null
  const { icon: Icon, label, color } = badges[status]
  const hint = status === 'held' ? 'Click the heart to save it anyway.' : status === 'failed' ? 'Click the heart to retry.' : ''
  return (
    <span
      className={`inline-flex max-w-full shrink-0 items-center gap-1 text-[11px] font-medium ${color}`}
      title={hint ? `${label}. ${hint}` : label}
      aria-label={label}
    >
      <Icon size={14} className={status === 'saving' ? 'animate-spin' : 'shrink-0'} />
      {(!compact || status !== 'external') && (
        <span className={compact && status === 'held' ? 'hidden @2xl/tracks:block' : 'truncate'}>{label}</span>
      )}
    </span>
  )
}
