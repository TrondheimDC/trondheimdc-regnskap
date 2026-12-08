"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import {
  ArrowRight,
  ArrowRightLeft,
  CircleCheck,
  CircleX,
  Coins,
  ExternalLink,
  Landmark,
  Link2,
  OctagonX,
  ReceiptText,
} from "lucide-react"
import { type ReactNode, useMemo, useState } from "react"
import { toast } from "sonner"
import {
  BookConfirmDialog,
  type BookMode,
  type BookRun,
  type ConfirmItem,
} from "@/components/book-confirm-dialog"
import { MarkedAmount, MarkRow, useMarks, useMarksFor } from "@/components/marks"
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
import { rereadIntoCache, useBooking } from "@/components/review/use-booking"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Spinner } from "@/components/ui/spinner"
import { config } from "@/lib/app-config"
import {
  type Audit,
  auditBooked,
  type BookedVoucher,
  type BookResult,
  book,
  bookable,
  bookRounding,
  type Existing,
  type FikenState,
  inspectFiken,
  PARTS,
  type Part,
  type Parts,
  type Prepared,
  prepare,
  type ReportDocument,
  type ReportSource,
  type Transfer,
} from "@/lib/booking"
import { parseReportPdf } from "@/lib/checkin"
import type { Fiken, OrderLine } from "@/lib/fiken"
import { formatDay, formatMonth } from "@/lib/format"
import {
  bookedLineKeys,
  buildMarks,
  checkKeys,
  lineKeys,
  type Mark,
  payoutKey,
  vatKey,
} from "@/lib/marks"
import { pdfPageCount, renderPdfPage } from "@/lib/pdf-render"
import { formatNok } from "@/lib/plan"
import { cn } from "@/lib/utils"
import { explainRounding, isRoundingCheck, type RoundingCorrection } from "@/lib/verify"

export type Selection = { kind: "inbox"; doc: ReportDocument } | { kind: "file"; file: File }

async function analyze(client: Fiken, selection: Selection) {
  const pdf =
    selection.kind === "inbox"
      ? await client.downloadInboxDocument(selection.doc)
      : new Uint8Array(await selection.file.arrayBuffer())
  // parseReportPdf hands pdf.js a copy, so `pdf` stays usable for rendering.
  const source: ReportSource = {
    ...(await parseReportPdf(pdf)),
    doc: selection.kind === "inbox" ? selection.doc : undefined,
    description: selection.kind === "inbox" ? selection.doc.name : selection.file.name,
  }

  const prepared = prepare(source, config)
  const summaryPage = Math.min(...Object.values(source.boxes).map((b) => b.page))
  const [state, preview, pageCount] = await Promise.all([
    inspect(client, prepared),
    // The page is only an aid for checking; the review works without it.
    Number.isFinite(summaryPage)
      ? renderPdfPage(pdf, summaryPage).catch(() => undefined)
      : Promise.resolve(undefined),
    pdfPageCount(pdf).catch(() => 1),
  ])
  return { prepared, ...state, pdf, preview, pageCount }
}

/**
 * A month with everything booked is checked against Fiken. Otherwise what is missing can be
 * booked; drafts left in Fiken keep the month here, so they are not mistaken for booked.
 */
async function inspect(
  client: Fiken,
  prepared: Prepared,
): Promise<{ audit: Audit; fiken?: undefined } | { fiken: FikenState; audit?: undefined }> {
  const fiken = await inspectFiken(client, config, prepared, { attach: true })
  const { sale, purchase } = fiken.existing
  const vouchers = (e?: Existing) => (e?.status === "booked" ? e.vouchers : [])
  if (
    Object.values(bookable(prepared, fiken)).some(Boolean) ||
    sale?.status === "draft" ||
    purchase?.status === "draft"
  )
    return { fiken }
  return {
    audit: await auditBooked(client, config, prepared, {
      sales: vouchers(sale),
      purchases: vouchers(purchase),
    }),
  }
}

/** What a bilag reads to: the PDF, and either the plan against Fiken or the booked month. */
type Read = Awaited<ReturnType<typeof analyze>>
type Analysis = Read & { fiken: FikenState }
type AuditAnalysis = Awaited<ReturnType<typeof analyze>> & { audit: Audit }

export function ReviewScreen({
  client,
  companyName,
  selection,
  onBack,
}: {
  client: Fiken
  companyName: string
  selection: Selection
  onBack: () => void
}) {
  const key =
    selection.kind === "inbox"
      ? `inbox-${selection.doc.documentId}`
      : `file-${selection.file.name}-${selection.file.size}-${selection.file.lastModified}`
  const analysisKey = ["analysis", client.companySlug, key]
  const analysis = useQuery({
    queryKey: analysisKey,
    queryFn: () => analyze(client, selection),
  })

  const queryClient = useQueryClient()
  const [override, setOverride] = useState(false)
  const [picked, setPicked] = useState<Partial<Parts>>({})
  const parts =
    analysis.data?.fiken &&
    chosenParts(PARTS, bookable(analysis.data.prepared, analysis.data.fiken), picked)

  // After writing: Fiken as it is now goes into this bilag's cache, so the screen, and opening
  // the bilag again, shows what was booked. Only Fiken is read again, not the PDF. A failed
  // re-read leaves the screen as it is and reads again next time. Also after a failure: what
  // got written is in Fiken.
  const readFiken = (prepared: Prepared) => async () => {
    const next = await inspect(client, prepared)
    return (old: Read) => {
      const { audit: _audit, fiken: _fiken, ...rest } = old
      return { ...rest, ...next }
    }
  }
  const inboxKey = ["inbox", client.companySlug] as const

  const booking = useBooking<Confirming, BookResult, Read>({
    analysisKey,
    book: ({ mode, data, parts }, onStep) =>
      book(client, config, data.prepared, data.fiken, mode, parts, onStep),
    reread: ({ data }) => readFiken(data.prepared)(),
    invalidateKeys: [inboxKey],
  })

  // A booked month that is a few øre off: the one thing that can be booked from the audit.
  const rounding = useMutation({
    mutationFn: () => {
      const { prepared, audit } = analysis.data ?? {}
      if (!prepared || !audit) throw new Error("Bilaget er ikke lest ennå")
      return bookRounding(client, config, prepared, audit, "create")
    },
    onSuccess: () => toast.success("Øreavrunding bokført i Fiken"),
    onError: () => toast.error("Øreavrundingen ble ikke ført"),
    onSettled: () => {
      const prepared = analysis.data?.prepared
      if (!prepared) return
      return rereadIntoCache(queryClient, analysisKey, readFiken(prepared), [inboxKey])
    },
  })

  const month =
    analysis.data?.prepared.month ?? (selection.kind === "inbox" ? selection.doc.month : undefined)
  const title = month ? formatMonth(month) : "Regnskapsbilag"
  const docName = selection.kind === "inbox" ? selection.doc.name : selection.file.name

  return (
    <ReviewShell
      title={title}
      lead={
        analysis.data?.audit ? (
          <p className="mt-1 text-[var(--color-fg-base)]/80">
            Måneden er ført. Her ser du om føringen stemmer med bilaget.
          </p>
        ) : undefined
      }
      companyName={companyName}
      docName={docName}
      badge={
        selection.kind === "file"
          ? "Lokal fil"
          : selection.kind === "inbox" && selection.doc.used
            ? "Ført"
            : undefined
      }
      onBack={onBack}
      busy={booking.pending}
      query={analysis}
      loadingLabel="Leser bilaget og sjekker Fiken…"
      readErrorTitle="Klarte ikke å lese bilaget"
    >
      {analysis.data?.audit ? (
        <AuditReview
          data={{ ...analysis.data, audit: analysis.data.audit }}
          companyName={companyName}
          rounding={{
            pending: rounding.isPending,
            error: rounding.error,
            onBook: () => rounding.mutate(),
          }}
        />
      ) : null}

      {analysis.data?.fiken && parts ? (
        <Review
          data={{ ...analysis.data, fiken: analysis.data.fiken }}
          parts={parts}
          onPart={(part, on) => setPicked((p) => ({ ...p, [part]: on }))}
          override={override}
          onOverride={setOverride}
          onBook={(mode) =>
            analysis.data?.fiken &&
            booking.start({
              mode,
              data: { ...analysis.data, fiken: analysis.data.fiken },
              parts,
            })
          }
          disabled={booking.pending}
        />
      ) : null}

      {booking.confirming ? (
        <ConfirmDialog
          confirming={booking.confirming}
          title={title}
          companyName={companyName}
          run={booking.run((result, confirming) => ({
            result: (
              <BookedCheckRow
                label={`Saldo ${config.checkinAccount}`}
                value={result.balance}
                mismatch={(expected) => `forventet ${expected} – sjekk føringene i Fiken`}
              />
            ),
            footnote:
              confirming.mode === "draft" && (config.sale.accrual || config.purchase.accrual) ? (
                <p className="text-sm text-[var(--color-fg-base)]/70">
                  Utkast kan ikke periodiseres herfra. Periodiser linjene når du bokfører utkastene
                  i Fiken.
                </p>
              ) : null,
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
  data: Analysis
  parts: Parts
}

function ConfirmDialog({
  confirming: {
    mode,
    data: { prepared, fiken },
    parts,
  },
  title,
  companyName,
  run,
  onCancel,
  onConfirm,
}: {
  confirming: Confirming
  title: string
  companyName: string
  run?: BookRun
  onCancel: () => void
  onConfirm: () => void
}) {
  const { plan, reference } = prepared
  const newTransfers = fiken.transfers.filter((t) => !t.existing)
  const items: ConfirmItem[] = [
    ...(parts.sale
      ? [{ icon: <Landmark />, label: "Salg", detail: reference, amount: plan.sale.gross }]
      : []),
    ...(parts.purchase
      ? [{ icon: <ReceiptText />, label: "Kjøp", detail: reference, amount: plan.purchase.gross }]
      : []),
    ...(parts.transfers
      ? [
          {
            icon: <ArrowRightLeft />,
            label: newTransfers.length === 1 ? "Utbetaling" : `${newTransfers.length} utbetalinger`,
            detail: `${config.checkinAccount} → ${config.bankAccount}`,
            amount: newTransfers.reduce((s, t) => s + t.amount, 0),
          },
        ]
      : []),
  ]
  return (
    <BookConfirmDialog
      mode={mode}
      title={{ draft: "Lag utkast i Fiken?", create: "Bokfør i Fiken?" }}
      done={{ draft: "Utkastene ligger i Fiken", create: "Bokført i Fiken" }}
      subtitle={`${title} · ${companyName}`}
      items={items}
      notes={[
        fiken.doc && "Bilaget legges ved.",
        mode === "draft" &&
          parts.transfers &&
          "Utbetalingene blir åpne fri posteringer, som kan slettes uten motpostering.",
        mode === "create" && "Bokførte bilag kan bare rettes ved å annullere dem i Fiken.",
      ]}
      run={run}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  )
}

function Review({
  data,
  parts,
  onPart,
  override,
  onOverride,
  onBook,
  disabled,
}: {
  data: Analysis
  parts: Parts
  onPart: (part: Part, on: boolean) => void
  override: boolean
  onOverride: (v: boolean) => void
  onBook: (mode: BookMode) => void
  disabled: boolean
}) {
  const { prepared, fiken } = data
  const checks = [...prepared.checks, ...fiken.checks]
  const failed = checks.filter((c) => !c.ok).length
  const blocked = fiken.blockers.length > 0
  const anything = PARTS.some((p) => parts[p])
  const canBook = !blocked && anything && (failed === 0 || override) && !disabled

  return (
    <CheckinLayout prepared={prepared} pdf={data}>
      <Totals prepared={prepared} blocked={blocked} failed={failed} />

      <div className="flex flex-col gap-3">
        <SectionLabel>Salg og kjøp</SectionLabel>
        {prepared.plan.sale.lines.length > 0 || fiken.existing.sale ? (
          <SideCard side="sale" prepared={prepared} fiken={fiken} />
        ) : null}
        {prepared.plan.purchase.lines.length > 0 || fiken.existing.purchase ? (
          <SideCard side="purchase" prepared={prepared} fiken={fiken} />
        ) : null}
      </div>

      {fiken.transfers.length > 0 ? (
        <div className="flex flex-col gap-3">
          <SectionLabel
            aside={
              <span className="text-xs text-[var(--color-fg-base)]/60">
                {fiken.transfers.filter((t) => !t.existing).length} av {fiken.transfers.length} skal
                føres
              </span>
            }
          >
            Utbetalinger
          </SectionLabel>
          {fiken.transfers.map((t) => (
            <TransferCard key={t.voucher} transfer={t} />
          ))}
        </div>
      ) : null}

      <ChecksCard
        checks={checks}
        blockers={fiken.blockers}
        subtitle="Tallene i bilaget mot hverandre og mot Checkin-kontoen i Fiken"
        detailsFooter={<CheckinControlFigures />}
      />

      <MappingDetails prepared={prepared} />

      {!blocked ? (
        <div className="flex flex-col gap-3">
          <PartsCard items={checkinPartOptions(prepared, fiken, parts)} onToggle={onPart} />
          <BookActions
            failed={failed}
            override={override}
            onOverride={onOverride}
            canBook={canBook}
            onBook={onBook}
            note="«Lag utkast» legger det valgte i Fiken uten å bokføre, så du kan se over der først. «Bokfør» fører det med en gang."
          />
        </div>
      ) : null}
    </CheckinLayout>
  )
}

const existingText = (e: Existing) =>
  e.status === "draft" ? "Ligger som utkast i Fiken" : "Allerede bokført i Fiken"

/** Which parts of the month to book now. A part already in Fiken can't be picked. */
function checkinPartOptions(
  prepared: Prepared,
  fiken: FikenState,
  parts: Parts,
): PartOption<Part>[] {
  const open = bookable(prepared, fiken)
  const newTransfers = fiken.transfers.filter((t) => !t.existing)
  return [
    ...(prepared.plan.sale.lines.length > 0 || fiken.existing.sale
      ? [
          {
            part: "sale" as const,
            label: "Salg",
            amount: prepared.plan.sale.gross,
            note: fiken.existing.sale ? existingText(fiken.existing.sale) : undefined,
            open: open.sale,
            checked: parts.sale,
          },
        ]
      : []),
    ...(prepared.plan.purchase.lines.length > 0 || fiken.existing.purchase
      ? [
          {
            part: "purchase" as const,
            label: "Kjøp",
            amount: prepared.plan.purchase.gross,
            note: fiken.existing.purchase ? existingText(fiken.existing.purchase) : undefined,
            open: open.purchase,
            checked: parts.purchase,
          },
        ]
      : []),
    ...(fiken.transfers.length > 0
      ? [
          {
            part: "transfers" as const,
            label: newTransfers.length === 1 ? "Utbetaling" : `${newTransfers.length} utbetalinger`,
            amount: newTransfers.reduce((s, t) => s + t.amount, 0),
            note: open.transfers ? "Fri postering til bank" : "Allerede ført i Fiken",
            open: open.transfers,
            checked: parts.transfers,
          },
        ]
      : []),
  ]
}

/** The bilag with its marks beside the cards; the PDF goes first on mobile. */
function CheckinLayout({
  prepared,
  pdf,
  children,
}: {
  prepared: Prepared
  pdf: Pick<Analysis, "pdf" | "preview" | "pageCount">
  children: ReactNode
}) {
  const marks = useMemo(() => buildMarks(prepared, config), [prepared])
  return (
    <ReviewLayout
      pdf={pdf}
      marks={marks}
      pdfTitle="Bilaget"
      pdfFallback={{
        title: "Klarte ikke å vise bilaget",
        description: "Tallene er likevel lest. Åpne bilaget i Fiken for å sammenligne.",
      }}
      pdfHint={
        <p className="px-1 text-xs text-[var(--color-fg-base)]/50">
          Hvert tall har samme nummer her og i bilaget. Hold over eller trykk på et nummer for å se
          hvor det står.
        </p>
      }
    >
      {children}
    </ReviewLayout>
  )
}

interface RoundingAction {
  pending: boolean
  error: Error | null
  onBook: () => void
}

/**
 * A month already booked: what is in Fiken against the bilag. Only an øreavrunding can be
 * written from here.
 */
function AuditReview({
  data,
  companyName,
  rounding,
}: {
  data: AuditAnalysis
  companyName: string
  rounding: RoundingAction
}) {
  const { prepared, audit } = data
  const checks = [...prepared.checks, ...audit.checks]
  const failed = checks.filter((c) => !c.ok).length
  const sides = [
    ...(prepared.plan.sale.lines.length > 0 || audit.booked.sales.length > 0
      ? [{ side: "sale" as const, vouchers: audit.booked.sales }]
      : []),
    ...(prepared.plan.purchase.lines.length > 0 || audit.booked.purchases.length > 0
      ? [{ side: "purchase" as const, vouchers: audit.booked.purchases }]
      : []),
  ]

  return (
    <CheckinLayout prepared={prepared} pdf={data}>
      <Totals prepared={prepared} blocked={false} failed={failed} />

      <div className="flex flex-col gap-3">
        <SectionLabel>Salg og kjøp i Fiken</SectionLabel>
        {sides.flatMap(({ side, vouchers }) =>
          vouchers.length > 0
            ? vouchers.map((v) => (
                <BookedCard key={`${side}-${v.id}`} side={side} voucher={v} plan={prepared.plan} />
              ))
            : [<BookedCard key={side} side={side} plan={prepared.plan} />],
        )}
      </div>

      {audit.transfers.length > 0 ? (
        <div className="flex flex-col gap-3">
          <SectionLabel
            aside={
              <span className="text-xs text-[var(--color-fg-base)]/60">
                {audit.transfers.filter((t) => t.existing).length} av {audit.transfers.length} ført
              </span>
            }
          >
            Utbetalinger i Fiken
          </SectionLabel>
          {audit.transfers.map((t) => (
            <TransferCard
              key={t.voucher}
              transfer={t}
              audit
              unlinked={audit.bank?.pending.find((p) => p.date === t.date && p.amount === t.amount)}
            />
          ))}
        </div>
      ) : null}

      <ChecksCard
        checks={checks}
        blockers={[]}
        subtitle="Føringen i Fiken mot bilaget"
        detailsFooter={<CheckinControlFigures />}
      />

      {audit.rounding ? (
        <RoundingCard
          correction={audit.rounding}
          othersFailed={checks.filter((c) => !c.ok && !isRoundingCheck(c)).length}
          companyName={companyName}
          action={rounding}
        />
      ) : null}

      <MappingDetails prepared={prepared} />

      <p className="text-xs text-[var(--color-fg-base)]/50">
        {audit.rounding
          ? "Måneden er allerede ført. Øreavrundingen kan føres herfra, andre avvik retter du i Fiken."
          : "Måneden er allerede ført, så her kan du bare kontrollere. Avvik retter du i Fiken."}
      </p>
    </CheckinLayout>
  )
}

/** The fri postering that evens out a month booked with Fiken's VAT, with its own confirm. */
function RoundingCard({
  correction: r,
  othersFailed,
  companyName,
  action,
}: {
  correction: RoundingCorrection
  othersFailed: number
  companyName: string
  action: RoundingAction
}) {
  const [confirming, setConfirming] = useState(false)
  const [override, setOverride] = useState(false)
  const amount = formatNok(Math.abs(r.amount))
  const accountName = (code: string) =>
    code === config.checkinAccount ? "Checkin" : "Øreavrunding"
  const canBook = !action.pending && (othersFailed === 0 || override)

  return (
    <Card
      icon={<Coins />}
      title="Øreavrunding"
      subtitle={`${config.checkinAccount} er ${amount} for ${r.amount < 0 ? "høy" : "lav"}`}
    >
      <p className="mt-3 text-sm text-[var(--color-fg-base)]/80">
        Måneden er ført med netto fra Checkin og mva regnet av Fiken. Checkin regner mva per
        billett, så summen inkl. mva avviker med noen øre. En fri postering retter Checkin-kontoen.
      </p>

      <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
        <AccountChip code={r.creditAccount} name={accountName(r.creditAccount)} />
        <ArrowRight className="size-4 shrink-0 text-[var(--color-fg-base)]/50" aria-label="til" />
        <AccountChip code={r.debitAccount} name={accountName(r.debitAccount)} />
        <span className="ml-auto flex flex-col items-end">
          <span className="tabular text-lg leading-snug">{amount}</span>
          <span className="text-xs text-[var(--color-fg-base)]/60">{formatDay(r.date)}</span>
        </span>
      </div>
      <p className="mt-2 text-xs text-[var(--color-fg-base)]/50">«{r.description}»</p>

      {othersFailed > 0 ? (
        <div className="mt-4 flex items-start gap-3">
          <Checkbox
            id="rounding-override"
            checked={override}
            onCheckedChange={(v) => setOverride(v === true)}
            className="mt-0.5"
          />
          <Label htmlFor="rounding-override" className="font-normal leading-snug">
            Jeg har sett de andre avvikene og vil føre øreavrundingen likevel.
          </Label>
        </div>
      ) : null}

      {action.error ? (
        <Alert variant="destructive" className="mt-4">
          <OctagonX aria-hidden />
          <AlertTitle>Øreavrundingen ble ikke ført</AlertTitle>
          <AlertDescription>
            <p className="select-text break-all">{action.error.message}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      <Button disabled={!canBook} onClick={() => setConfirming(true)} className="mt-4 w-full">
        {action.pending ? (
          <Spinner className="size-5" />
        ) : (
          <CircleCheck className="size-5" aria-hidden />
        )}
        Før øreavrunding
      </Button>

      <BookConfirmDialog
        mode={confirming ? "create" : undefined}
        title={{ draft: "", create: "Bokfør øreavrunding i Fiken?" }}
        subtitle={`${formatDay(r.date)} · ${companyName}`}
        items={[
          {
            icon: <Coins />,
            label: "Øreavrunding",
            detail: `Fri postering ${r.creditAccount} → ${r.debitAccount}`,
            amount: Math.abs(r.amount),
          },
        ]}
        notes={[
          "Bilaget legges ved.",
          "Bokførte bilag kan bare rettes ved å annullere dem i Fiken.",
        ]}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          action.onBook()
        }}
      />
    </Card>
  )
}

function BookedCard({
  side,
  voucher,
  plan,
}: {
  side: "sale" | "purchase"
  voucher?: BookedVoucher
  plan: Prepared["plan"]
}) {
  const name = side === "sale" ? "Salg" : "Kjøp"
  const marks = useMarksFor([
    ...new Set(
      (voucher?.lines ?? []).flatMap((l) => {
        const { net, vat } = bookedLineKeys(config, plan, side, l)
        return [...net, vat]
      }),
    ),
  ])
  return (
    <Card
      marks={marks}
      icon={side === "sale" ? <Landmark /> : <ReceiptText />}
      title={voucher?.number ? `${name} «${voucher.number}»` : name}
      subtitle={
        voucher
          ? [voucher.date && formatDay(voucher.date), `id ${voucher.id}`]
              .filter(Boolean)
              .join(" · ")
          : `Fant ${side === "sale" ? "ikke salget" : "ikke kjøpet"} i Fiken`
      }
      aside={
        voucher ? null : (
          <Badge variant="destructive">
            <CircleX aria-hidden />
            Mangler
          </Badge>
        )
      }
      className={cn(!voucher && "bg-[var(--color-bg-surface)]/50")}
    >
      {voucher ? (
        <>
          <ul className="mt-4 flex flex-col gap-1">
            {voucher.lines.map((l, i) => (
              <BookedLine
                // biome-ignore lint/suspicious/noArrayIndexKey: order is fixed for a booked voucher
                key={i}
                line={l}
                keys={bookedLineKeys(config, plan, side, l)}
              />
            ))}
          </ul>
          <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-white/10 pt-3">
            <span className="text-sm text-[var(--color-fg-base)]/70">Sum inkl. mva</span>
            <span className="tabular text-xl">{formatNok(voucher.gross)}</span>
          </div>
        </>
      ) : null}
    </Card>
  )
}

function BookedLine({
  line,
  keys,
}: {
  line: BookedVoucher["lines"][number]
  keys: ReturnType<typeof bookedLineKeys>
}) {
  const net = useMarksFor(keys.net)
  const vat = useMarksFor([keys.vat])
  return <LineRow line={line} net={net} vat={vat} />
}

function Totals({
  prepared: { plan },
  blocked,
  failed,
}: {
  prepared: Prepared
  blocked: boolean
  failed: number
}) {
  return (
    <TotalsCard
      subtitle={`Bilagsdato ${formatDay(plan.date)}`}
      status={<StatusBadge blocked={blocked} failed={failed} />}
      items={[
        { label: "Salg", value: formatNok(plan.sale.gross) },
        { label: "Kjøp", value: formatNok(plan.purchase.gross) },
        { label: "Salg − kjøp", value: formatNok(plan.expectedPayout) },
      ]}
    />
  )
}

const vatLabel = (vatType: string) =>
  vatType === "HIGH"
    ? "25 % mva"
    : vatType === "MEDIUM"
      ? "15 % mva"
      : vatType === "LOW"
        ? "12 % mva"
        : "uten mva"

function SideCard({
  side,
  prepared,
  fiken,
}: {
  side: "sale" | "purchase"
  prepared: Prepared
  fiken: FikenState
}) {
  const { plan, adjusted } = prepared
  const { lines, gross } = plan[side]
  const contact = side === "sale" ? fiken.customer : fiken.supplier
  const notes = adjusted.filter((r) => r.side === side)
  const existing = fiken.existing[side]
  const marks = useMarksFor([
    ...new Set(
      lines.flatMap((l) => [
        ...lineKeys(config, side, l.description),
        l.vat ? vatKey(config, side, l.vatType) : undefined,
      ]),
    ),
  ])

  return (
    <Card
      marks={marks}
      icon={side === "sale" ? <Landmark /> : <ReceiptText />}
      title={side === "sale" ? "Salg" : "Kjøp"}
      subtitle={[
        side === "sale"
          ? `${contact ? "Ekstern faktura" : "Kontantsalg"} · betalt til ${config.checkinAccount}`
          : `${contact ? "Leverandørkjøp" : "Kontantkjøp"} · betalt fra ${config.checkinAccount}`,
        contact && `${contact.name}${contact.accountCode ? ` (${contact.accountCode})` : ""}`,
      ]
        .filter(Boolean)
        .join(" · ")}
    >
      <ul className="mt-4 flex flex-col gap-1">
        {lines.map((l) => (
          <SideLine key={`${l.description}-${l.vatType}`} side={side} line={l} />
        ))}
      </ul>
      {notes.length > 0 ? (
        <ul className="mt-2 space-y-1 text-xs text-[var(--color-fg-base)]/50">
          {notes.map((r) => (
            <li key={r.description}>Øreavrunding: {explainRounding(r)}</li>
          ))}
        </ul>
      ) : null}
      <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-white/10 pt-3">
        <span className="text-sm text-[var(--color-fg-base)]/70">Sum inkl. mva</span>
        <MarkedAmount marks={[]} className="text-xl">
          {formatNok(gross)}
        </MarkedAmount>
      </div>
      {existing ? (
        <Badge variant="secondary" className="mt-3 text-[var(--color-fg-base)]/80">
          <CircleCheck aria-hidden />
          {existingText(existing)}
        </Badge>
      ) : null}
    </Card>
  )
}

function SideLine({ side, line }: { side: "sale" | "purchase"; line: OrderLine }) {
  const net = useMarksFor(lineKeys(config, side, line.description))
  const vat = useMarksFor(line.vat ? [vatKey(config, side, line.vatType)] : [])
  return <LineRow line={line} net={net} vat={vat} />
}

/** A line of a sale or purchase. Hovering it emphasises its net and VAT on the PDF. */
function LineRow({
  line,
  net,
  vat,
}: {
  line: { description?: string; account: string; vatType: string; netPrice: number; vat?: number }
  net: Mark[]
  vat: Mark[]
}) {
  return (
    <MarkRow marks={[...net, ...vat]}>
      <div className="flex items-start justify-between gap-3">
        <span className="min-w-0">
          <span className="block font-semibold">{line.description ?? "Uten tekst"}</span>
          <span className="block text-sm text-[var(--color-fg-base)]/60">
            Konto {line.account} · {vatLabel(line.vatType)}
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end gap-1">
          <MarkedAmount marks={net}>{formatNok(line.netPrice)}</MarkedAmount>
          {line.vat ? (
            <MarkedAmount marks={vat} className="text-sm text-[var(--color-fg-base)]/70">
              mva {formatNok(line.vat)}
            </MarkedAmount>
          ) : null}
        </span>
      </div>
    </MarkRow>
  )
}

/**
 * A payout as a fri postering from the Checkin account to the bank. Same look as the sale and
 * purchase: one in Fiken is a full card with a badge, one missing from a booked month is muted.
 */
function TransferCard({
  transfer: t,
  audit = false,
  unlinked,
}: {
  transfer: Transfer
  audit?: boolean
  /** Booked after the day the bank account is reconciled to: link it in Fiken. */
  unlinked?: { url: string }
}) {
  const marks = useMarksFor([payoutKey(t.voucher)])
  return (
    <Card
      marks={marks}
      icon={<ArrowRightLeft />}
      title="Utbetaling"
      subtitle={`${formatDay(t.date)} · Checkin-bilag ${t.voucher}`}
      className={cn(audit && !t.existing && "bg-[var(--color-bg-surface)]/50")}
    >
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <AccountChip code={config.checkinAccount} name="Checkin" />
        <ArrowRight className="size-4 shrink-0 text-[var(--color-fg-base)]/50" aria-label="til" />
        <AccountChip code={config.bankAccount} name="Bank" />
      </div>
      <div className="mt-3 flex items-baseline justify-between gap-3 border-t border-white/10 pt-3">
        <span className="text-sm text-[var(--color-fg-base)]/70">Beløp</span>
        <MarkedAmount marks={marks} className="text-xl">
          {formatNok(t.amount)}
        </MarkedAmount>
      </div>

      {t.existing ? (
        <div className="mt-3 flex flex-col items-start gap-1.5">
          <Badge variant="secondary" className="text-[var(--color-fg-base)]/80">
            <CircleCheck aria-hidden />
            {audit ? "Ført i Fiken" : "Allerede ført i Fiken"}
          </Badge>
          {t.existing.description ? (
            <p className="text-xs text-[var(--color-fg-base)]/50">
              I Fiken: «{t.existing.description}»
            </p>
          ) : null}
          {unlinked ? (
            // Fiken's API can't see which bank lines are linked, only how far the account is
            // reconciled; so this is a pointer, not a check.
            <a
              href={unlinked.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-[var(--color-fg-brand)] underline-offset-4 hover:underline"
            >
              <Link2 className="size-4" aria-hidden />
              Koble mot banklinjen i Fiken
              <ExternalLink className="size-3.5" aria-hidden />
            </a>
          ) : null}
        </div>
      ) : audit ? (
        <Badge variant="destructive" className="mt-3">
          <CircleX aria-hidden />
          Mangler i Fiken
        </Badge>
      ) : (
        <p className="mt-3 text-xs text-[var(--color-fg-base)]/50">«{t.description}»</p>
      )}
    </Card>
  )
}

function AccountChip({ code, name }: { code: string; name: string }) {
  return (
    <span className="inline-flex items-baseline gap-1.5 rounded-lg bg-white/5 px-2.5 py-1">
      <span className="tabular font-semibold">{code}</span>
      <span className="text-[var(--color-fg-base)]/60">{name}</span>
    </span>
  )
}

function CheckinControlFigures() {
  const marks = useMarksFor(checkKeys(config).map((f) => f.key))
  if (marks.length === 0) return null
  return (
    <div className="mt-4 border-t border-white/10 pt-3">
      <p className="mb-1 text-xs tracking-[0.15em] text-[var(--color-fg-base)]/50 uppercase">
        Kontrolltall i bilaget
      </p>
      <ul className="flex flex-col text-sm">
        {marks.map((m) => (
          <MarkRow key={m.n} marks={[m]} className="py-1">
            <div className="flex items-center justify-between gap-3">
              <span className="text-[var(--color-fg-base)]/70">Checkin {m.label}</span>
              <MarkedAmount marks={[m]}>{formatNok(m.amount)}</MarkedAmount>
            </div>
          </MarkRow>
        ))}
      </ul>
    </div>
  )
}

function MappingDetails({ prepared }: { prepared: Prepared }) {
  const { byKey } = useMarks()
  return (
    <details className="group rounded-xl bg-[var(--color-bg-surface)]/60 p-4 text-sm sm:p-5">
      <summary className="cursor-pointer font-semibold text-[var(--color-fg-base)]/80">
        Slik er bilaget lest
      </summary>
      <p className="mt-2 text-xs text-[var(--color-fg-base)]/50">
        Netto endring per konto i Checkins bilag, og hvor beløpet føres hos oss. Checkins kontonumre
        brukes ikke i Fiken.
      </p>
      <ul className="mt-3 flex flex-col">
        {prepared.mapping.map((row) => {
          const mark = byKey.get(`result:${row.checkinAccount}`)
          return (
            <MarkRow key={row.checkinAccount} marks={mark ? [mark] : []} className="py-1">
              <div className="flex items-center justify-between gap-3">
                <span>
                  {row.checkinAccount}{" "}
                  <span className="text-[var(--color-fg-base)]/50">
                    {row.target === "ignored"
                      ? "føres ikke"
                      : row.target === "unmapped"
                        ? "mangler i oppskriften"
                        : `→ ${row.target.account} «${row.target.description}»`}
                  </span>
                </span>
                <MarkedAmount marks={mark ? [mark] : []}>{formatNok(row.net)}</MarkedAmount>
              </div>
            </MarkRow>
          )
        })}
      </ul>
    </details>
  )
}
