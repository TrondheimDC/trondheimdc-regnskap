"use client"

import { ArrowLeft, OctagonX, RefreshCw } from "lucide-react"
import type { ReactNode } from "react"
import { toast } from "sonner"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

export interface ReviewQuery {
  isPending: boolean
  isFetching: boolean
  isError: boolean
  error: { message: string } | null
  data: unknown
  refetch: () => Promise<{ isSuccess: boolean }>
}

/**
 * The page around a review: back, refresh, title, and the loading or error state. Children stay
 * mounted when a refresh fails, with the error above them.
 */
export function ReviewShell({
  title,
  lead,
  companyName,
  docName,
  badge,
  onBack,
  busy,
  query,
  loadingLabel,
  readErrorTitle,
  children,
}: {
  title: string
  /** Line under the title, e.g. Checkin's audit note. */
  lead?: ReactNode
  companyName: string
  docName: string
  /** Outline badge after the document name, e.g. "Lokal fil". */
  badge?: string
  onBack: () => void
  /** A write is in progress: Tilbake is disabled and Oppdater is hidden. */
  busy: boolean
  query: ReviewQuery
  loadingLabel: string
  /** First-read failure. A failed refresh (data already on screen) has its own title. */
  readErrorTitle: string
  children: ReactNode
}) {
  const refresh = () =>
    query.refetch().then((r) => {
      if (r.isSuccess) toast.success("Oppdatert fra Fiken")
    })

  return (
    <main className="attendee-reveal mx-auto flex min-h-dvh w-full max-w-7xl flex-col gap-6 p-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] sm:p-6 lg:px-8">
      <header className="shrink-0 pt-2">
        <div className="flex min-h-9 items-center justify-between gap-3">
          {/* -ml-3 lines the arrow up with the title below. */}
          <Button variant="ghost" size="sm" onClick={onBack} disabled={busy} className="-ml-3">
            <ArrowLeft className="size-4" aria-hidden />
            Tilbake
          </Button>
          {busy ? null : (
            <Button
              variant="ghost"
              size="sm"
              onClick={refresh}
              disabled={query.isFetching}
              className="-mr-3 text-[var(--color-fg-base)]/70"
            >
              <RefreshCw className={cn("size-4", query.isFetching && "animate-spin")} aria-hidden />
              Oppdater
            </Button>
          )}
        </div>
        <h1 className="mt-2 text-4xl">{title}</h1>
        {lead}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-[var(--color-fg-base)]/60">
          <span>{companyName}</span>
          <span aria-hidden>·</span>
          <span className="break-all">{docName}</span>
          {badge ? <Badge variant="outline">{badge}</Badge> : null}
        </p>
      </header>

      {query.isPending ? (
        <div
          className="flex min-h-[60svh] flex-col items-center justify-center gap-3 rounded-xl bg-[var(--color-bg-surface)]/50 text-sm text-[var(--color-fg-base)]/70"
          aria-busy="true"
        >
          <Spinner className="size-6" />
          {loadingLabel}
        </div>
      ) : null}

      {query.isError ? (
        <Alert variant="destructive">
          <OctagonX aria-hidden />
          <AlertTitle>
            {query.data ? "Klarte ikke å oppdatere fra Fiken" : readErrorTitle}
          </AlertTitle>
          <AlertDescription>{query.error?.message}</AlertDescription>
        </Alert>
      ) : null}

      {children}
    </main>
  )
}
