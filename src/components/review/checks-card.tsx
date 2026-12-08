"use client"

import {
  ChevronRight,
  CircleCheck,
  CircleX,
  ListChecks,
  OctagonX,
  TriangleAlert,
} from "lucide-react"
import type { ReactNode } from "react"
import { Card, SectionLabel } from "@/components/review/primitives"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { formatMoney } from "@/lib/plan"
import type { Check } from "@/lib/verify"

export function CheckRow({ check }: { check: Check }) {
  return (
    <li className="flex gap-3">
      {check.ok && check.note ? (
        <TriangleAlert
          className="mt-0.5 size-5 shrink-0 text-[var(--color-fg-warning)]"
          aria-label="Merknad"
        />
      ) : check.ok ? (
        <CircleCheck
          className="mt-0.5 size-5 shrink-0 text-[var(--color-fg-brand)]"
          aria-label="OK"
        />
      ) : (
        <CircleX
          className="mt-0.5 size-5 shrink-0 text-[var(--color-bg-danger)]"
          aria-label="Avvik"
        />
      )}
      <span className="min-w-0 text-sm">
        <span className="block leading-snug">{check.label}</span>
        <span className="mt-0.5 block text-[var(--color-fg-base)]/60 tabular-nums">
          {check.detail ?? (
            <>
              {check.source ?? "beregnet"} {formatMoney(check.expected, check.currency)} ·{" "}
              {check.reference ?? "Checkin"} {formatMoney(check.actual, check.currency)}
              {!check.ok
                ? ` · avvik ${formatMoney(check.expected - check.actual, check.currency)}`
                : ""}
            </>
          )}
        </span>
        {!check.ok && check.hint ? (
          <span className="mt-1 block text-[var(--color-bg-danger)]">{check.hint}</span>
        ) : null}
        {check.ok && check.note ? (
          <span className="mt-1 block text-[var(--color-fg-warning)]">{check.note}</span>
        ) : null}
      </span>
    </li>
  )
}

/**
 * Failed checks first, then passing ones with a note or pinned. The rest fold away; with
 * nothing left to fold there is no fold.
 */
export function ChecksCard({
  checks,
  blockers,
  subtitle,
  detailsFooter,
}: {
  checks: Check[]
  blockers: string[]
  subtitle: string
  /** Inside the folded list, e.g. Checkin's kontrolltall. */
  detailsFooter?: ReactNode
}) {
  const failed = checks.filter((c) => !c.ok)
  const kept = checks.filter((c) => c.ok && (c.note || c.pinned))
  const passed = checks.filter((c) => c.ok && !c.note && !c.pinned)
  const shown = [...failed, ...kept]
  const notes = checks.filter((c) => c.ok && c.note).length
  const fold = passed.length > 0

  return (
    <div className="flex flex-col gap-3">
      <SectionLabel>Kontroller</SectionLabel>
      {blockers.length > 0 ? (
        <Alert variant="destructive">
          <OctagonX aria-hidden />
          <AlertTitle>Kan ikke føres</AlertTitle>
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}

      <Card
        icon={<ListChecks />}
        title={
          <>
            {failed.length === 0 ? "Alt stemmer" : `${failed.length} av ${checks.length} avviker`}
            {notes > 0 ? (
              <Badge className="ml-2 bg-[var(--color-fg-warning)]/15 align-middle text-[var(--color-fg-warning)]">
                {notes} {notes === 1 ? "merknad" : "merknader"}
              </Badge>
            ) : null}
          </>
        }
        subtitle={subtitle}
      >
        {shown.length > 0 ? (
          <ul className="mt-4 flex flex-col gap-3">
            {shown.map((c) => (
              <CheckRow key={c.label} check={c} />
            ))}
          </ul>
        ) : null}

        {fold ? (
          <details className="group mt-4 border-t border-white/10 pt-3">
            <summary className="flex cursor-pointer list-none items-center gap-2 text-sm text-[var(--color-fg-base)]/70 hover:text-[var(--color-fg-base)] [&::-webkit-details-marker]:hidden">
              <ChevronRight
                className="size-4 shrink-0 transition-transform group-open:rotate-90"
                aria-hidden
              />
              {shown.length === 0
                ? `Vis de ${checks.length} kontrollene`
                : `Vis de ${passed.length} som stemmer`}
            </summary>
            <ul className="mt-3 flex flex-col gap-3">
              {passed.map((c) => (
                <CheckRow key={c.label} check={c} />
              ))}
            </ul>
            {detailsFooter}
          </details>
        ) : null}
      </Card>
    </div>
  )
}
