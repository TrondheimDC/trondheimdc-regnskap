"use client"

import { type ComponentProps, type ReactNode } from "react"
import { StepRow } from "@/components/book-confirm-dialog"
import { MarkScope, useMarkArea } from "@/components/marks"
import { Badge } from "@/components/ui/badge"
import type { Mark } from "@/lib/marks"
import { formatMoney } from "@/lib/plan"
import { cn } from "@/lib/utils"

export function SectionLabel({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="text-sm tracking-wide text-[var(--color-fg-brand)]">{children}</p>
      {aside}
    </div>
  )
}

/**
 * A card on the review screen. With `marks` (a sale, purchase or payout), hovering the card
 * emphasises all its numbers on the PDF; a line inside narrows it to its own.
 */
export function Card({
  icon,
  title,
  subtitle,
  aside,
  marks = [],
  className,
  children,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  icon: ReactNode
  title: ReactNode
  subtitle?: ReactNode
  aside?: ReactNode
  marks?: Mark[]
}) {
  const { on, props: hover, scope } = useMarkArea(marks)
  return (
    <section
      {...props}
      {...hover}
      className={cn(
        "rounded-xl bg-[var(--color-bg-surface)] p-4 transition-colors duration-150 sm:p-5",
        className,
        on && "bg-[color-mix(in_srgb,var(--color-bg-surface)_88%,var(--color-white-1))]",
      )}
    >
      <MarkScope marks={scope}>
        <header className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--color-fg-brand)]/15 text-[var(--color-fg-brand)] [&_svg]:size-[1.125rem]">
            {icon}
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-xl leading-tight">{title}</h2>
            {subtitle ? (
              <p className="mt-0.5 text-sm text-[var(--color-fg-base)]/60">{subtitle}</p>
            ) : null}
          </div>
          {aside}
        </header>
        {children}
      </MarkScope>
    </section>
  )
}

export function StatusBadge({ blocked, failed }: { blocked: boolean; failed: number }) {
  return (
    <Badge variant={failed === 0 && !blocked ? "default" : "destructive"}>
      {blocked ? "Kan ikke føres" : failed === 0 ? "Alt stemmer" : `${failed} avvik`}
    </Badge>
  )
}

/** The summary strip: a line of context, a status badge, and two or three figures. */
export function TotalsCard({
  subtitle,
  status,
  items,
}: {
  subtitle: ReactNode
  status: ReactNode
  items: { label: string; value: string }[]
}) {
  return (
    <section className="@container flex flex-col gap-3 rounded-xl bg-[var(--color-bg-surface)] p-4 sm:p-5">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-[var(--color-fg-base)]/60">{subtitle}</p>
        {status}
      </div>
      <dl
        className={
          items.length === 2
            ? "grid gap-x-4 gap-y-2 @xl:grid-cols-2"
            : "grid gap-x-4 gap-y-2 @xl:grid-cols-3"
        }
      >
        {items.map((item) => (
          <div
            key={item.label}
            className="flex items-baseline justify-between gap-3 @xl:flex-col @xl:items-start @xl:gap-0.5"
          >
            <dt className="text-sm text-[var(--color-fg-base)]/60">{item.label}</dt>
            <dd className="tabular text-lg">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  )
}

/**
 * One row after booking: what Fiken has against what the plan said. Nothing when that figure
 * was not read back.
 */
export function BookedCheckRow({
  label,
  value,
  mismatch,
}: {
  label: string
  value?: { actual: number; expected: number; currency?: string }
  mismatch: (expectedFormatted: string) => string
}) {
  if (!value) return null
  const { actual, expected, currency } = value
  const ok = actual === expected
  return (
    <StepRow ok={ok}>
      {label}: <span className="tabular">{formatMoney(actual, currency)}</span>
      {ok ? "" : ` (${mismatch(formatMoney(expected, currency))})`}
    </StepRow>
  )
}

/** The purchase as Fiken booked it, against the total on the PDF. */
export function BookedTotal({
  result,
}: {
  result: { total?: { actual: number; expected: number; currency?: string } }
}) {
  return (
    <BookedCheckRow
      label="Kjøpet i Fiken"
      value={result.total}
      mismatch={(expected) => `forventet ${expected} – sjekk kjøpet i Fiken`}
    />
  )
}
