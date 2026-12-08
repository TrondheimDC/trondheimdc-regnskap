"use client"

import { ListChecks } from "lucide-react"
import { Card } from "@/components/review/primitives"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { formatNok } from "@/lib/plan"
import { cn } from "@/lib/utils"

/** What is left to book, minus what the user unticked. A closed part stays off. */
export function chosenParts<P extends string>(
  keys: readonly P[],
  open: Record<P, boolean>,
  picked: Partial<Record<P, boolean>>,
): Record<P, boolean> {
  return Object.fromEntries(keys.map((p) => [p, open[p] && (picked[p] ?? true)])) as Record<
    P,
    boolean
  >
}

export interface PartOption<P extends string = string> {
  part: P
  label: string
  note?: string
  /** Shown only while the part can still be booked. */
  amount?: number
  open: boolean
  checked: boolean
}

export function PartsCard<P extends string>({
  items,
  onToggle,
}: {
  items: PartOption<P>[]
  onToggle: (part: P, checked: boolean) => void
}) {
  return (
    <Card
      icon={<ListChecks />}
      title="Dette føres"
      subtitle="Fjern haken for det du vil føre senere."
    >
      <ul className="mt-4 flex flex-col gap-1">
        {items.map(({ part, label, amount, note, open, checked }) => (
          <li key={part}>
            <Label
              htmlFor={`part-${part}`}
              className={cn(
                "flex items-start gap-3 rounded-lg px-1 py-2 font-normal",
                !open && "opacity-60",
              )}
            >
              <Checkbox
                id={`part-${part}`}
                checked={checked}
                disabled={!open}
                onCheckedChange={(v) => onToggle(part, v === true)}
                className="mt-0.5"
              />
              <span className="min-w-0 flex-1">
                <span className="block font-semibold">{label}</span>
                {note ? (
                  <span className="block text-sm text-[var(--color-fg-base)]/60">{note}</span>
                ) : null}
              </span>
              {open && amount !== undefined ? (
                <span className="tabular shrink-0">{formatNok(amount)}</span>
              ) : null}
            </Label>
          </li>
        ))}
      </ul>
    </Card>
  )
}
