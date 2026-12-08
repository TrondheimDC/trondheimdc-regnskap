// Reads Vipps MobilePay's "Perioderapport" PDF and turns it into cash sales, one per sales unit
// (salgssted) and day, paid to our Vipps account in Fiken; and settlements, one per payout.
//
// Page 1 has the header (period, organisasjonsnummer) and "Totaler for perioden": a row per sales
// unit with Belastninger (sum and count), Refusjoner, Gebyrer and Utbetaling. Then "Daglige
// totaler": per sales unit a header (Salgssted | MSN/Vippsnummer | Valuta | Utbetalingskonto) and a
// row per bokføringsdato with the same four columns. A payout gets its own row, on the day it is
// paid, with nothing sold.
//
// Each payout row closes a settlement (oppgjør): the payout and the fees of the days since the
// previous payout. Fiken's Vipps integration can book those itself; the sales are always ours.
// Everything after reading the PDF is pure, so it is unit-tested.

import { parseAmount, pdfPages } from "./checkin.ts"
import type { OrderLine, VatType } from "./fiken.ts"
import { netFromGross } from "./plan.ts"

type Pages = Awaited<ReturnType<typeof pdfPages>>

/** Amounts in øre. Refunds and fees are positive: what was paid back and what Vipps kept. */
export interface VippsAmounts {
  charges: number
  chargeCount: number
  refunds: number
  refundCount: number
  fees: number
  payout: number
}

export interface VippsDay extends VippsAmounts {
  /** Bokføringsdato, YYYY-MM-DD. */
  date: string
}

export interface VippsUnit {
  /** MSN or Vippsnummer, e.g. "12345". */
  msn: string
  /** Salgssted, e.g. "TrondheimDC". */
  name: string
  currency?: string
  /** Rows under "Daglige totaler", in the order printed. */
  days: VippsDay[]
  /** The unit's row in "Totaler for perioden". */
  total?: VippsAmounts
}

export interface VippsReport {
  /** "Periode", YYYY-MM-DD. */
  from?: string
  to?: string
  organizationNumber?: string
  units: VippsUnit[]
}

const DATE = /^(\d{2})\.(\d{2})\.(\d{4})$/
const isoDate = (text: string) => {
  const m = DATE.exec(text.trim())
  return m ? `${m[3]}-${m[2]}-${m[1]}` : undefined
}

/** "15 590,00 (22)" -> [1559000, 22] */
function sumAndCount(text: string | undefined): [number, number] | undefined {
  const m = /^(.+?)\s*\((\d+)\)$/.exec(text?.trim() ?? "")
  const sum = m ? parseAmount(m[1] ?? "") : undefined
  return m && sum !== undefined ? [sum, Number(m[2])] : undefined
}

/** The four amount columns: Belastninger, Refusjoner, Gebyrer, Utbetaling. */
function amounts(cells: string[], where: string): VippsAmounts {
  const charges = sumAndCount(cells[0])
  const refunds = sumAndCount(cells[1])
  const fees = parseAmount(cells[2] ?? "")
  const payout = parseAmount(cells[3] ?? "")
  if (!charges || !refunds || fees === undefined || payout === undefined || cells.length !== 4)
    throw new Error(`Klarte ikke å lese raden ${where} i Vipps-rapporten: «${cells.join(" | ")}»`)
  return {
    charges: charges[0],
    chargeCount: charges[1],
    refunds: Math.abs(refunds[0]),
    refundCount: refunds[1],
    fees: Math.abs(fees),
    payout,
  }
}

export function looksLikeVippsReport(pages: Pages): boolean {
  const text = pages.flat().map((row) => row.map((c) => c.text).join(" "))
  return (
    text.some((t) => t.startsWith("Perioderapport")) &&
    text.some((t) => t.includes("MSN/Vippsnummer")) &&
    text.some((t) => t.includes("Daglige totaler"))
  )
}

export function parseVippsReport(pages: Pages): VippsReport {
  const report: VippsReport = { units: [] }
  const totals = new Map<string, VippsAmounts>()
  let section: "header" | "totals" | "daily" = "header"
  let unit: VippsUnit | undefined
  let unitHeader = false
  let orgNumberNext = false

  for (const rows of pages) {
    for (const row of rows) {
      const cells = row.map((c) => c.text)
      const first = cells[0] ?? ""
      const line = cells.join(" ")

      const period = /(\d{2}\.\d{2}\.\d{4})\s*[–-]\s*(\d{2}\.\d{2}\.\d{4})/.exec(line)
      if (period && !report.from) {
        report.from = isoDate(period[1] ?? "")
        report.to = isoDate(period[2] ?? "")
      }
      if (orgNumberNext && /^\d{9}$/.test(first.trim())) report.organizationNumber = first.trim()
      orgNumberNext = first === "Organisasjonsnummer"

      if (first === "Totaler for perioden") section = "totals"
      else if (first === "Daglige totaler") section = "daily"
      else if (section === "totals" && /^\d+$/.test(first) && cells.length === 6)
        totals.set(first, amounts(cells.slice(2), `for ${first}`))
      else if (section === "daily" && cells[1] === "MSN/Vippsnummer") unitHeader = true
      else if (section === "daily" && unitHeader) {
        unitHeader = false
        unit = { name: first, msn: cells[1] ?? "", currency: cells[2], days: [] }
        report.units.push(unit)
      } else if (section === "daily" && unit && isoDate(first)) {
        const date = isoDate(first) as string
        unit.days.push({ date, ...amounts(cells.slice(1), `${first} for ${unit.msn}`) })
      }
    }
  }

  for (const u of report.units) u.total = totals.get(u.msn)
  // A unit in the totals without a daily section is kept, so a check can point it out.
  for (const [msn, total] of totals)
    if (!report.units.some((u) => u.msn === msn))
      report.units.push({ msn, name: "", days: [], total })
  if (report.units.length === 0) throw new Error("Fant ingen salgssteder i Vipps-rapporten")
  return report
}

export async function parseVippsReportPdf(data: Uint8Array): Promise<VippsReport> {
  return parseVippsReport(await pdfPages(data))
}

/** What the recipe says about Vipps sales, after choices in the review. */
export interface VippsSaleSettings {
  /** Income account, e.g. "3000". */
  account: string
  vatType: VatType
  /** Line text in Fiken, before the date and sales unit. */
  lineText: string
}

export interface VippsSale extends VippsAmounts {
  /** Sale number in Fiken, also how we find it again: "Vipps 12345 2026-10-19". */
  saleNumber: string
  msn: string
  name: string
  date: string
  /** What the customers paid that day, less refunds. The sale's gross. */
  gross: number
  line: OrderLine
}

/**
 * A payout and the fees Vipps kept from the same settlement (oppgjør): every day of the sales unit
 * since its previous payout. Booked as one fri postering, the way Fiken's Vipps integration does.
 */
export interface VippsSettlement {
  /** "12345 2026-10-31": the sales unit and the payout's bokføringsdato. */
  key: string
  msn: string
  name: string
  /** The payout row's bokføringsdato. */
  date: string
  payout: number
  fees: number
  /** Charges less refunds on the settlement's days. Equals payout + fees when complete. */
  sold: number
  /** The days in the settlement, YYYY-MM-DD. */
  days: string[]
  /**
   * False when the report starts after the settlement did, so its fees can't all be read: what was
   * sold less fees doesn't match the payout.
   */
  complete: boolean
}

export interface VippsPlan {
  sales: VippsSale[]
  settlements: VippsSettlement[]
  gross: number
  fees: number
  payouts: number
  /** Sold after each unit's last payout in the report: still at Vipps. */
  unpaid: number
}

export const vippsSaleNumber = (msn: string, date: string) => `Vipps ${msn} ${date}`

/** "2026-10-19" -> "19.10.2026" */
export const formatDateNo = (date: string) => date.split("-").reverse().join(".")

/** The period in the portal's file name, "Perioderapport_2026-01-01__2026-12-08.pdf". */
export function periodFromFilename(name: string): { from: string; to: string } | undefined {
  const m = /(\d{4}-\d{2}-\d{2})__(\d{4}-\d{2}-\d{2})/.exec(name)
  return m?.[1] && m[2] ? { from: m[1], to: m[2] } : undefined
}

/** One cash sale per sales unit and day with anything sold or refunded. */
export function buildVippsPlan(report: VippsReport, settings: VippsSaleSettings): VippsPlan {
  const sales = report.units
    .flatMap((u) =>
      u.days
        .filter((d) => d.charges !== 0 || d.refunds !== 0)
        .map((d): VippsSale => {
          const gross = d.charges - d.refunds
          const netPrice = netFromGross(gross, settings.vatType)
          return {
            ...d,
            saleNumber: vippsSaleNumber(u.msn, d.date),
            msn: u.msn,
            name: u.name,
            gross,
            line: {
              description: `${settings.lineText} ${formatDateNo(d.date)} (${u.msn})`,
              netPrice,
              vat: gross - netPrice,
              vatType: settings.vatType,
              account: settings.account,
            },
          }
        }),
    )
    .sort((a, b) => a.date.localeCompare(b.date) || a.msn.localeCompare(b.msn))
  const days = report.units.flatMap((u) => u.days)
  const settled = report.units.map(settlementsOf)
  return {
    sales,
    settlements: settled
      .flatMap((s) => s.settlements)
      .sort((a, b) => a.date.localeCompare(b.date) || a.msn.localeCompare(b.msn)),
    gross: sales.reduce((s, x) => s + x.gross, 0),
    fees: days.reduce((s, d) => s + d.fees, 0),
    payouts: days.reduce((s, d) => s + d.payout, 0),
    unpaid: settled.reduce((s, x) => s + x.unpaid, 0),
  }
}

/** A unit's days split at each payout; what is left after the last one is not paid out yet. */
function settlementsOf(unit: VippsUnit): { settlements: VippsSettlement[]; unpaid: number } {
  const settlements: VippsSettlement[] = []
  let open: VippsDay[] = []
  for (const day of [...unit.days].sort((a, b) => a.date.localeCompare(b.date))) {
    open.push(day)
    if (day.payout === 0) continue
    const sold = open.reduce((s, d) => s + d.charges - d.refunds, 0)
    const fees = open.reduce((s, d) => s + d.fees, 0)
    settlements.push({
      key: `${unit.msn} ${day.date}`,
      msn: unit.msn,
      name: unit.name,
      date: day.date,
      payout: day.payout,
      fees,
      sold,
      days: open.map((d) => d.date),
      complete: sold - fees === day.payout,
    })
    open = []
  }
  return { settlements, unpaid: open.reduce((s, d) => s + d.charges - d.refunds, 0) }
}
