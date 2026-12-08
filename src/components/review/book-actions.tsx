"use client"

import { CircleCheck, FilePen } from "lucide-react"
import type { ReactNode } from "react"
import type { BookMode } from "@/components/book-confirm-dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"

/** Override, Bokfør and Lag utkast. The note under the buttons is the screen's own blurb. */
export function BookActions({
  failed,
  override,
  onOverride,
  canBook,
  onBook,
  note,
}: {
  failed: number
  override: boolean
  onOverride: (v: boolean) => void
  canBook: boolean
  onBook: (mode: BookMode) => void
  note: ReactNode
}) {
  return (
    <div className="flex flex-col gap-3">
      {failed > 0 ? (
        <div className="flex items-start gap-3 rounded-xl bg-[var(--color-bg-surface)] px-4 py-3.5">
          <Checkbox
            id="override"
            checked={override}
            onCheckedChange={(v) => onOverride(v === true)}
            className="mt-0.5"
          />
          <Label htmlFor="override" className="font-normal leading-snug">
            Jeg har sett avvikene og vil føre likevel.
          </Label>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Button disabled={!canBook} onClick={() => onBook("create")} className="w-full sm:order-2">
          <CircleCheck className="size-5" aria-hidden />
          Bokfør
        </Button>
        <Button
          variant="surface"
          disabled={!canBook}
          onClick={() => onBook("draft")}
          className="w-full"
        >
          <FilePen className="size-5" aria-hidden />
          Lag utkast
        </Button>
      </div>
      <p className="text-xs text-[var(--color-fg-base)]/50">{note}</p>
    </div>
  )
}
