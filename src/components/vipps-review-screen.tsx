"use client"

import { useQuery } from "@tanstack/react-query"
import { ArrowRightLeft, Banknote, CircleCheck, ReceiptText } from "lucide-react"
import { useMemo, useState } from "react"
import { AccountPicker } from "@/components/account-picker"
import { BookConfirmDialog, type BookMode } from "@/components/book-confirm-dialog"
import { ChoicePicker } from "@/components/choice-picker"
import { BookActions } from "@/components/review/book-actions"
import { ChecksCard } from "@/components/review/checks-card"
import { chosenParts, type PartOption, PartsCard } from "@/components/review/parts-card"
import {
  BookedCheckRow,
  Card,
  SectionLabel,
  StatusBadge,
  TotalsCard,
} from "@/components/review/primitives"
import { ReviewLayout } from "@/components/review/review-layout"
import { ReviewShell } from "@/components/review/review-shell"
import { useBooking } from "@/components/review/use-booking"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { config } from "@/lib/app-config"
import type { VippsConfig } from "@/lib/config"
import type { Fiken, InboxDocument, VatType } from "@/lib/fiken"
import { formatDay } from "@/lib/format"
import { pdfPageCount, renderPdfPage } from "@/lib/pdf-render"
import { formatNok } from "@/lib/plan"
import { cn } from "@/lib/utils"
import { formatDateNo, parseVippsReportPdf } from "@/lib/vipps"
import {
  bookVipps,
  describeVippsExisting,
  inspectVipps,
  prepareVipps,
  salesToBook,
  settlementsToBook,
  VIPPS_PARTS,
  type VippsBookResult,
  type VippsChoices,
  type VippsFikenState,
  type VippsPart,
  type VippsParts,
  type VippsPrepared,
  type VippsSource,
  vippsBalanceCheck,
  vippsBlockers,
  vippsBookable,
} from "@/lib/vipps-booking"

/** A perioderapport from Fiken's inbox (attached from there) or a local file (uploaded). */
export type VippsSelection = { kind: "vipps"; doc: InboxDocument } | { kind: "file"; file: File }

async function analyze(client: Fiken, vipps: VippsConfig, selection: VippsSelection) {
  const pdf =
    selection.kind === "vipps"
      ? await client.downloadInboxDocument(selection.doc)
      : new Uint8Array(await selection.file.arrayBuffer())
  const name = selection.kind === "vipps" ? selection.doc.filename : selection.file.name
  const source: VippsSource = {
    report: await parseVippsReportPdf(pdf),
    pdf,
    filename: /\.pdf$/i.test(name) ? name : `${name}.pdf`,
    doc: selection.kind === "vipps" ? selection.doc : undefined,
  }
  const [fiken, preview, pageCount] = await Promise.all([
    inspectVipps(client, vipps, source),
    // The page is only an aid for checking; the review works without it.
    renderPdfPage(pdf, 0).catch(() => undefined),
    pdfPageCount(pdf).catch(() => 1),
  ])
  return { source, fiken, pdf, preview, pageCount }
}

type Analysis = Awaited<ReturnType<typeof analyze>>

const vippsRecipe = () => {
  if (!config.vipps) throw new Error("Oppskriften har ingen Vipps-rapport")
  return config.vipps
}

const VAT_CHOICES: { value: VatType; label: string }[] = [
  { value: "HIGH", label: "25 % mva" },
  { value: "MEDIUM", label: "15 % mva (mat og drikke uten alkohol)" },
  { value: "LOW", label: "12 % mva" },
  { value: "OUTSIDE", label: "Utenfor mva" },
]
const vatLabel = (v: VatType) => VAT_CHOICES.find((c) => c.value === v)?.label ?? v

export function VippsReviewScreen({
  client,
  companyName,
  selection,
  onBack,
}: {
  client: Fiken
  companyName: string
  selection: VippsSelection
  onBack: () => void
}) {
  const vipps = vippsRecipe()
  const docName = selection.kind === "vipps" ? selection.doc.name : selection.file.name
  const analysisKey = [
    "vipps-analysis",
    client.companySlug,
    selection.kind === "vipps"
      ? `doc-${selection.doc.documentId}`
      : `file-${selection.file.name}-${selection.file.size}-${selection.file.lastModified}`,
  ]
  const analysis = useQuery({
    queryKey: analysisKey,
    queryFn: () => analyze(client, vipps, selection),
  })

  const [choices, setChoices] = useState<VippsChoices>({})
  const [picked, setPicked] = useState<Partial<VippsParts>>({})
  const [override, setOverride] = useState(false)

  const source = analysis.data?.source
  const prepared = useMemo(
    () => source && prepareVipps(source, vipps, choices),
    [source, vipps, choices],
  )
  const fiken = analysis.data?.fiken
  const parts =
    prepared && fiken && chosenParts(VIPPS_PARTS, vippsBookable(prepared, fiken), picked)

  // After writing: Fiken as it is now goes into the cache, so the screen shows what is booked.
  // Also after a failure: what got written is in Fiken.
  const booking = useBooking<Confirming, VippsBookResult, Analysis>({
    analysisKey,
    book: ({ mode, prepared, fiken, parts }, onStep) =>
      bookVipps(client, vipps, prepared, fiken, mode, parts, onStep),
    reread: async ({ prepared }) => {
      const next = await inspectVipps(client, vipps, prepared.source)
      return (old) => ({ ...old, fiken: next })
    },
    // Attaching the report marks it used in the inbox, so the Vipps tab shows it as booked.
    invalidateKeys: [["vipps-docs", client.companySlug]],
  })

  return (
    <ReviewShell
      title="Vipps"
      companyName={companyName}
      docName={docName}
      badge={selection.kind === "file" ? "Lokal fil" : selection.doc.status ? "Ført" : undefined}
      onBack={onBack}
      busy={booking.pending}
      query={analysis}
      loadingLabel="Leser rapporten og sjekker Fiken…"
      readErrorTitle="Klarte ikke å lese rapporten"
    >
      {analysis.data && prepared && fiken && parts ? (
        <VippsReview
          vipps={vipps}
          data={analysis.data}
          prepared={prepared}
          parts={parts}
          onPart={(part, on) => setPicked((p) => ({ ...p, [part]: on }))}
          onChoices={(c) => setChoices((old) => ({ ...old, ...c }))}
          override={override}
          onOverride={setOverride}
          onBook={(mode) => booking.start({ mode, prepared, fiken, parts })}
          disabled={booking.pending}
        />
      ) : null}

      {booking.confirming ? (
        <ConfirmDialog
          confirming={booking.confirming}
          companyName={companyName}
          vipps={vipps}
          run={booking.run((result) => ({
            result: (
              <>
                <BookedCheckRow
                  label="Salgene i Fiken"
                  value={result.total}
                  mismatch={(expected) => `forventet ${expected} – sjekk salgene i Fiken`}
                />
                <BookedCheckRow
                  label={`Saldo ${vipps.paymentAccount}`}
                  value={result.balance}
                  mismatch={(expected) =>
                    `Vipps har ${expected} som ikke er utbetalt – sjekk Vipps-kontoen i Fiken`
                  }
                />
              </>
            ),
          }))}
          onCancel={booking.close}
          onConfirm={booking.confirm}
        />
      ) : null}
    </ReviewShell>
  )
}

interface Confirming {
  mode: BookMode
  prepared: VippsPrepared
  fiken: VippsFikenState
  parts: VippsParts
}

const periodText = (prepared: VippsPrepared) => {
  const { from, to } = prepared.source.report
  return from && to ? `${formatDateNo(from)}–${formatDateNo(to)}` : "Perioderapport"
}

function ConfirmDialog({
  confirming: { mode, prepared, fiken, parts },
  companyName,
  vipps,
  run,
  onCancel,
  onConfirm,
}: {
  confirming: Confirming
  companyName: string
  vipps: VippsConfig
  run?: Parameters<typeof BookConfirmDialog>[0]["run"]
  onCancel: () => void
  onConfirm: () => void
}) {
  const sales = parts.sales ? salesToBook(prepared, fiken) : []
  const settlements = parts.settlements ? settlementsToBook(prepared, fiken) : []
  const count = sales.length + settlements.length
  return (
    <BookConfirmDialog
      mode={mode}
      title={{
        draft: `Lag ${count === 1 ? "utkast" : `${count} utkast`} i Fiken?`,
        create: `Bokfør ${count === 1 ? "bilaget" : `${count} bilag`} i Fiken?`,
      }}
      done={{ draft: "Utkastene ligger i Fiken", create: "Bokført i Fiken" }}
      subtitle={`${periodText(prepared)} · ${companyName}`}
      items={[
        ...sales.map((s) => ({
          icon: <ReceiptText />,
          label: `Salg ${formatDay(s.date)} (${s.msn})`,
          detail: `Konto ${s.line.account} · ${vatLabel(s.line.vatType)}`,
          amount: s.gross,
        })),
        ...settlements.map((x) => ({
          icon: <ArrowRightLeft />,
          label: `Oppgjør ${formatDay(x.date)} (${x.msn})`,
          detail: `${formatNok(x.payout)} til ${vipps.bankAccount} · gebyr ${formatNok(x.fees)} på ${vipps.feeAccount}`,
          amount: x.payout + x.fees,
        })),
      ]}
      notes={[
        sales.length > 0 &&
          `Salgene føres som ${fiken.customer ? `ekstern faktura på ${fiken.customer.name}` : "kontantsalg"}, betalt til ${vipps.paymentAccount} samme dag, så de kan avstemmes mot betalingene fra Vipps.`,
        settlements.length > 0 &&
          (mode === "draft"
            ? "Oppgjørene føres som åpne fri posteringer, som kan slettes i Fiken."
            : "Oppgjørene føres som fri posteringer, som banken matches mot."),
        "Rapporten legges ved hvert bilag.",
        mode === "create" && "Bokførte bilag kan bare rettes ved å annullere dem i Fiken.",
      ]}
      run={run}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

function VippsReview({
  vipps,
  data: { fiken, pdf, preview, pageCount },
  prepared,
  parts,
  onPart,
  onChoices,
  override,
  onOverride,
  onBook,
  disabled,
}: {
  vipps: VippsConfig
  data: Analysis
  prepared: VippsPrepared
  parts: VippsParts
  onPart: (part: VippsPart, on: boolean) => void
  onChoices: (c: VippsChoices) => void
  override: boolean
  onOverride: (v: boolean) => void
  onBook: (mode: BookMode) => void
  disabled: boolean
}) {
  const { plan, settings } = prepared
  const open = vippsBookable(prepared, fiken)
  const done = !VIPPS_PARTS.some((p) => open[p])
  const anything = VIPPS_PARTS.some((p) => parts[p])
  const checks = [...prepared.checks, vippsBalanceCheck(vipps, prepared, fiken, parts)]
  const blockers = done ? fiken.blockers : vippsBlockers(prepared, fiken, parts)
  const failed = checks.filter((c) => !c.ok).length
  const blocked = blockers.length > 0
  const canBook = !blocked && anything && (failed === 0 || override) && !disabled

  return (
    <ReviewLayout
      pdf={{ pdf, preview, pageCount }}
      pdfTitle="Rapporten"
      pdfFallback={{
        title: "Klarte ikke å vise rapporten",
        description: "Tallene er likevel lest. Åpne PDF-en ved siden av for å sammenligne.",
      }}
    >
      <TotalsCard
        subtitle={periodText(prepared)}
        status={
          done ? <Badge>Alt er ført</Badge> : <StatusBadge blocked={blocked} failed={failed} />
        }
        items={[
          { label: "Salg", value: formatNok(plan.gross) },
          { label: "Gebyr", value: formatNok(plan.fees) },
          { label: "Utbetalt", value: formatNok(plan.payouts) },
        ]}
      />

      <div className="flex flex-col gap-3">
        <SectionLabel>Salgene</SectionLabel>
        <Card
          icon={<Banknote />}
          title="Hva ble solgt?"
          subtitle="Konto og mva-sats gjelder alle salgene i rapporten."
        >
          <div className="mt-4 grid gap-3 sm:grid-cols-[auto_1fr] sm:items-center">
            <label htmlFor="vipps-account" className="text-sm text-[var(--color-fg-base)]/70">
              Konto i Fiken
            </label>
            <AccountPicker
              id="vipps-account"
              value={settings.account}
              suggested={vipps.account}
              accounts={fiken.accounts}
              onChange={(account) => onChoices({ account })}
            />
            <span className="text-sm text-[var(--color-fg-base)]/70">Mva</span>
            <ChoicePicker
              label="Mva-sats for salgene"
              value={settings.vatType}
              choices={VAT_CHOICES}
              onChange={(vatType) => onChoices({ vatType })}
            />
          </div>
        </Card>
        <Card
          icon={<ReceiptText />}
          title={`${plan.sales.length} salg`}
          subtitle={[
            fiken.customer ? `Ekstern faktura på ${fiken.customer.name}` : "Kontantsalg",
            `ett per salgssted og dag, betalt til ${vipps.paymentAccount}`,
          ].join(" · ")}
        >
          <ul className="mt-4 flex flex-col divide-y divide-white/10">
            {plan.sales.map((s) => {
              const existing = fiken.existing[s.saleNumber]
              return (
                <li key={s.saleNumber} className="flex items-start justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <span className="block font-semibold">{formatDay(s.date)}</span>
                    <span className="block text-sm text-[var(--color-fg-base)]/60">
                      Salgssted {s.msn} · {s.chargeCount} betalinger
                      {s.refundCount > 0
                        ? ` · ${s.refundCount} refundert (${formatNok(s.refunds)})`
                        : ""}
                    </span>
                    {existing ? (
                      <Badge variant="outline" className="mt-1">
                        {describeVippsExisting(existing)}
                      </Badge>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5">
                    <span className={cn("tabular", existing && "opacity-50")}>
                      {formatNok(s.gross)}
                    </span>
                    {s.line.vat ? (
                      <span className="tabular text-sm text-[var(--color-fg-base)]/60">
                        mva {formatNok(s.line.vat)}
                      </span>
                    ) : null}
                  </span>
                </li>
              )
            })}
          </ul>
        </Card>
      </div>

      {plan.settlements.length > 0 ? (
        <div className="flex flex-col gap-3">
          <SectionLabel>Oppgjørene</SectionLabel>
          <Card
            icon={<ArrowRightLeft />}
            title={`${plan.settlements.length} ${plan.settlements.length === 1 ? "utbetaling" : "utbetalinger"}`}
            subtitle={`Fri postering: utbetalingen til ${vipps.bankAccount} og gebyret på ${vipps.feeAccount}`}
          >
            <ul className="mt-4 flex flex-col divide-y divide-white/10">
              {plan.settlements.map((x) => {
                const existing = fiken.settled[x.key]
                return (
                  <li key={x.key} className="flex items-start justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block font-semibold">{formatDay(x.date)}</span>
                      <span className="block text-sm text-[var(--color-fg-base)]/60">
                        Salgssted {x.msn} · gebyr {formatNok(x.fees)}
                      </span>
                      {existing ? (
                        <Badge variant="outline" className="mt-1 whitespace-normal text-left">
                          Ført i Fiken
                          {existing.date ? ` ${formatDateNo(existing.date)}` : ""}
                          {existing.description ? ` · ${existing.description}` : ""}
                        </Badge>
                      ) : !x.complete ? (
                        <Badge variant="outline" className="mt-1">
                          Starter før rapporten, føres ikke herfra
                        </Badge>
                      ) : null}
                    </span>
                    <span className={cn("tabular shrink-0", existing && "opacity-50")}>
                      {formatNok(x.payout)}
                    </span>
                  </li>
                )
              })}
            </ul>
          </Card>
        </div>
      ) : null}

      {done ? (
        <Alert>
          <CircleCheck aria-hidden />
          <AlertTitle>Alt i rapporten er ført</AlertTitle>
          <AlertDescription>
            Salgene og oppgjørene ligger i Fiken. Det er ingenting mer å føre fra denne rapporten.
          </AlertDescription>
        </Alert>
      ) : null}

      <ChecksCard
        checks={checks}
        blockers={blockers}
        subtitle="Dagene mot totalene, oppgjørene og saldoen på Vipps-kontoen"
      />

      {done ? null : (
        <div className="flex flex-col gap-3">
          <PartsCard items={vippsPartOptions(prepared, fiken, parts)} onToggle={onPart} />
          {!blocked ? (
            <BookActions
              failed={failed}
              override={override}
              onOverride={onOverride}
              canBook={canBook}
              onBook={onBook}
              note="«Lag utkast» legger salgene som utkast og oppgjørene som åpne fri posteringer. «Bokfør» fører dem med en gang. Rapporten legges ved hvert bilag."
            />
          ) : null}
        </div>
      )}
    </ReviewLayout>
  )
}

/** Which parts to book now. A part with nothing left in Fiken can't be picked. */
function vippsPartOptions(
  prepared: VippsPrepared,
  fiken: VippsFikenState,
  parts: VippsParts,
): PartOption<VippsPart>[] {
  const open = vippsBookable(prepared, fiken)
  const sales = salesToBook(prepared, fiken)
  const settlements = settlementsToBook(prepared, fiken)
  return [
    {
      part: "sales",
      label: open.sales ? (sales.length === 1 ? "1 salg" : `${sales.length} salg`) : "Salg",
      amount: sales.reduce((s, x) => s + x.gross, 0),
      note: open.sales ? "Ett per salgssted og dag" : "Allerede ført i Fiken",
      open: open.sales,
      checked: parts.sales,
    },
    {
      part: "settlements",
      label: open.settlements
        ? settlements.length === 1
          ? "1 oppgjør"
          : `${settlements.length} oppgjør`
        : "Oppgjør",
      amount: settlements.reduce((s, x) => s + x.payout + x.fees, 0),
      note: open.settlements
        ? "Utbetaling og gebyr, som Fikens Vipps-kobling ellers fører"
        : prepared.plan.settlements.length > 0
          ? "Allerede ført i Fiken, trolig av Vipps-koblingen"
          : "Ingen utbetalinger i rapporten",
      open: open.settlements,
      checked: parts.settlements,
    },
  ]
}
