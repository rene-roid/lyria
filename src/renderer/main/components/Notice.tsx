import { CircleAlert, CircleCheck, X } from 'lucide-react'
import { useEffect } from 'react'
import { create } from 'zustand'

const useNotice = create<{ message?: string; error?: boolean }>(() => ({}))

export function notify(message: string, error = false): void {
  useNotice.setState({ message, error })
}

export function Notice() {
  const notice = useNotice()
  useEffect(() => {
    if (!notice.message) return
    const timer = setTimeout(() => notify(''), notice.error ? 6500 : 3500)
    return () => clearTimeout(timer)
  }, [notice])
  if (!notice.message) return null
  const Icon = notice.error ? CircleAlert : CircleCheck
  return (
    <div role={notice.error ? 'alert' : 'status'} className="fixed bottom-24 left-1/2 z-50 flex max-w-[75vw] -translate-x-1/2 items-center gap-3 rounded-lg border border-stroke bg-surface-3 py-2 pr-2 pl-4 text-sm font-medium shadow-xl">
      <Icon size={18} className={notice.error ? 'shrink-0 text-red-300' : 'shrink-0 text-accent'} />
      <span className="truncate">{notice.message}</span>
      <button title="Dismiss" className="icon-btn h-7 w-7 shrink-0" onClick={() => notify('')}><X size={15} /></button>
    </div>
  )
}
