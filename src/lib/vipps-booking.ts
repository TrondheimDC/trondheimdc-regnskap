// The Vipps perioderapport flow:
//   prepareVipps()   report -> cash sales and settlements, and the checks (offline, pure)
//   inspectVipps()   read-only: the accounts, the Vipps account's balance, what is in Fiken already
//   vippsBookable()  which parts have anything left to book
//   vippsBlockers()  what stops booking with the current choices (pure)
//   bookVipps()      the chosen parts, each voucher with the report attached
// Nothing here prints or prompts; callers present the plan and ask for confirmation.
//
// Two parts, each booked on its own: the sales (always ours) and the settlements (oppgjør: payout
// to the bank and Vipps' fee). With Fiken's Vipps integration on, Fiken books the settlements and
// they show as booked here; with it off, we book them.

import { type ContactInfo, resolveContact } from "./booking.ts"
import type { VippsConfig } from "./config.ts"
import type { Account, Fiken, InboxDocument, JournalEntry, SaleResult } from "./fiken.ts"
import { formatNok } from "./plan.ts"
import { type Check, verifyVippsBalance, verifyVippsReport } from "./verify.ts"
import {
  buildVippsPlan,
  formatDateNo,
  type VippsPlan,
  type VippsReport,
  type VippsSale,
  type VippsSaleSettings,
  type VippsSettlement,
  vippsSaleNumber,
} from "./vipps.ts"

export const VIPPS_PARTS = ["sales", "settlements"] as const
export type VippsPart = (typeof VIPPS_PARTS)[number]
export type VippsParts = Record<VippsPart, boolean>

export interface VippsSource {
  report: VippsReport
  /** The PDF itself; it is uploaded and attached to every voucher, unless it is in the inbox. */
  pdf: Uint8Array
  filename: string
  /** The report in Fiken's inbox; attached instead of uploading the PDF again. */
  doc?: InboxDocument
}

/** Attaches the report: the inbox document when there is one, otherwise the PDF itself. */
function attachReport(
  client: Fiken,
  source: VippsSource,
  target: Parameters<Fiken["attachFile"]>[0],
): Promise<void> {
  return source.doc
    ? client.attachInboxDocument(target, source.doc.documentId)
    : client.attachFile(target, source.pdf, source.filename)
}

export interface VippsPrepared {
  source: VippsSource
  settings: VippsSaleSettings
  plan: VippsPlan
  checks: Check[]
}

/** The review's choices; the recipe's when left out. */
export interface VippsChoices {
  account?: string
  vatType?: VippsSaleSettings["vatType"]
}

export function prepareVipps(
  source: VippsSource,
  vipps: VippsConfig,
  choices: VippsChoices = {},
): VippsPrepared {
  const settings: VippsSaleSettings = {
    account: choices.account ?? vipps.account,
    vatType: choices.vatType ?? vipps.vatType,
    lineText: vipps.lineText,
  }
  const plan = buildVippsPlan(source.report, settings)
  return { source, settings, plan, checks: verifyVippsReport(source.report, plan) }
}

/** A sale already in Fiken: ours (same sale number), a draft of it, or one booked by hand. */
export type VippsExisting =
  | { status: "booked"; saleId: number }
  | { status: "draft"; draftId: number }
  | { status: "manual"; saleId: number; saleNumber?: string }

/** A settlement already in Fiken: the payout from the Vipps account, by us or the integration. */
export interface VippsSettlementExisting {
  journalEntryId: number
  description?: string
  date?: string
  /** Open fri postering (our draft). */
  open?: boolean
}

export interface VippsFikenState {
  company: { name: string; slug: string; testCompany?: boolean }
  /** Vipps MobilePay AS as customer on the sales, if the recipe names it. */
  customer?: ContactInfo
  /** Income accounts (3000–3999), to check and pick the account from. */
  accounts: Account[]
  /** Whether the fee account is in the chart. */
  feeAccount: boolean
  /** Sales in Fiken, by sale number. */
  existing: Record<string, VippsExisting>
  /** Settlements in Fiken, by settlement key. */
  settled: Record<string, VippsSettlementExisting>
  /** The Vipps account's balance today. */
  balance: number
  /** Reasons booking is impossible regardless of the choices in the review. */
  blockers: string[]
}

/** Vipps perioderapporter in Fiken's inbox, used (attached to something) or not. */
export async function listVippsDocuments(
  client: Fiken,
  vipps: VippsConfig,
): Promise<InboxDocument[]> {
  const needle = vipps.inboxName.toLowerCase()
  return (await client.inbox({ status: "all" })).filter((d) =>
    `${d.name} ${d.filename}`.toLowerCase().includes(needle),
  )
}

/** One of ours, for any sales unit: "Vipps 12345 2026-10-19". */
const isVippsSaleNumber = (saleNumber: string) =>
  new RegExp(`^${vippsSaleNumber("\\d+", "\\d{4}-\\d{2}-\\d{2}")}$`).test(saleNumber)

const saleGross = (sale: SaleResult) =>
  sale.lines.reduce((s, l) => s + (l.netPrice ?? 0) + (l.vat ?? 0), 0)

const paidTo = (sale: SaleResult) =>
  sale.paymentAccount ?? sale.salePayments?.find((p) => p.account)?.account ?? undefined

const isLive = (e: JournalEntry) => !e.offsetTransactionId && e.transactionType !== "Annullering"

const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

/** Fri postering text: "Vipps-oppgjør 12345 31.10.2026". */
export const settlementDescription = (x: VippsSettlement) =>
  `Vipps-oppgjør ${x.msn} ${formatDateNo(x.date)}`

/** Read-only checks against Fiken. Never writes. */
export async function inspectVipps(
  client: Fiken,
  vipps: VippsConfig,
  source: VippsSource,
  today = new Date().toISOString().slice(0, 10),
): Promise<VippsFikenState> {
  const blockers: string[] = []
  const company = await client.getCompany()

  const banks = new Set(
    (await client.bankAccounts()).filter((a) => !a.inactive).map((a) => a.accountCode),
  )
  if (!banks.has(vipps.paymentAccount))
    blockers.push(`Vipps-kontoen ${vipps.paymentAccount} finnes ikke i Fiken`)
  if (!banks.has(vipps.bankAccount))
    blockers.push(`Bankkontoen ${vipps.bankAccount} finnes ikke i Fiken`)
  if (source.report.units.some((u) => u.currency && u.currency !== "NOK"))
    blockers.push("Rapporten er ikke i NOK")

  let customer: ContactInfo | undefined
  if (vipps.customer) {
    const result = await resolveContact(client, vipps.customer, "customer")
    if (typeof result === "string") blockers.push(result)
    else customer = result
  }

  const accounts = await client.accounts("3000-3999")
  const feeAccount = (await client.accounts(`${vipps.feeAccount}-${vipps.feeAccount}`)).some(
    (a) => a.code === vipps.feeAccount,
  )
  const balance = banks.has(vipps.paymentAccount)
    ? await client.accountBalance(vipps.paymentAccount, today)
    : 0

  // Sale numbers and dates don't depend on the account or VAT chosen in the review.
  const plan = buildVippsPlan(source.report, {
    account: vipps.account,
    vatType: vipps.vatType,
    lineText: vipps.lineText,
  })
  const existing: Record<string, VippsExisting> = {}
  const settled: Record<string, VippsSettlementExisting> = {}
  const dates = [...plan.sales.map((s) => s.date), ...plan.settlements.map((x) => x.date)].sort()
  const [from, to] = [dates[0], dates.at(-1)]
  if (from && to) {
    if (plan.sales.length > 0) {
      const sales = (await client.salesBetween(from, to)).filter((s) => !s.deleted)
      const drafts = await client.saleDrafts()
      // An external invoice on Vipps has no sale number (Fiken would show it as the invoice
      // number), so a sale is recognised by its day, total and the Vipps account it was paid to.
      // Each sale in Fiken counts for one sale in the report.
      // First the exact matches for every sale, so that another sales unit's sale the same day
      // is never taken for one booked by hand. Then drafts, then anything else that day.
      const used = new Set<number>()
      const take = <T>(items: T[], id: (x: T) => number, match: (x: T) => boolean) => {
        const found = items.find((x) => !used.has(id(x)) && match(x))
        if (found) used.add(id(found))
        return found
      }
      const ours = new Map(
        plan.sales.map((sale) => [
          sale.saleNumber,
          take(
            sales,
            (s) => s.saleId,
            (s) =>
              s.saleNumber === sale.saleNumber ||
              (s.date === sale.date &&
                paidTo(s) === vipps.paymentAccount &&
                saleGross(s) === sale.gross),
          ),
        ]),
      )
      for (const sale of plan.sales) {
        const booked = ours.get(sale.saleNumber)
        if (booked) {
          existing[sale.saleNumber] = { status: "booked", saleId: booked.saleId }
          continue
        }
        const draft = drafts.find(
          (d) =>
            d.invoiceNumber === sale.saleNumber ||
            (d.invoiceIssueDate === sale.date &&
              d.lines.reduce((s, l) => s + l.gross, 0) === sale.gross),
        )
        if (draft) {
          existing[sale.saleNumber] = { status: "draft", draftId: draft.draftId }
          continue
        }
        // Any other sale paid to the Vipps account that day was most likely booked by hand from
        // the same payments.
        const manual = take(
          sales,
          (s) => s.saleId,
          (s) =>
            s.date === sale.date &&
            paidTo(s) === vipps.paymentAccount &&
            !isVippsSaleNumber(s.saleNumber ?? ""),
        )
        if (manual)
          existing[sale.saleNumber] = {
            status: "manual",
            saleId: manual.saleId,
            saleNumber: manual.saleNumber ?? undefined,
          }
      }
    }

    // A settlement is in Fiken when the payout left the Vipps account: the same amount credited to
    // it, booked on the payout's date or the days after (Fiken uses the day it reached the bank).
    if (plan.settlements.length > 0) {
      const entries = (await client.journalEntriesBetween(from, addDays(to, 14))).filter(isLive)
      const used = new Set<number>()
      for (const x of plan.settlements) {
        const entry = entries.find(
          (e) =>
            !used.has(e.journalEntryId) &&
            (e.date ?? "") >= addDays(x.date, -3) &&
            (e.date ?? "") <= addDays(x.date, 14) &&
            (e.lines ?? []).some(
              (l) => l.account === vipps.paymentAccount && l.amount === -x.payout,
            ),
        )
        if (!entry) continue
        used.add(entry.journalEntryId)
        settled[x.key] = {
          journalEntryId: entry.journalEntryId,
          description: entry.description ?? undefined,
          date: entry.date,
        }
      }
    }
  }
  return { company, customer, accounts, feeAccount, existing, settled, balance, blockers }
}

export function describeVippsExisting(e: VippsExisting): string {
  return e.status === "booked"
    ? "Bokført"
    : e.status === "draft"
      ? "Ligger som utkast"
      : `Et salg mot Vipps-kontoen er ført denne dagen${e.saleNumber ? ` («${e.saleNumber}»)` : ""}`
}

/** The sales booking would write: those not in Fiken in any form. */
export function salesToBook(prepared: VippsPrepared, fiken: VippsFikenState): VippsSale[] {
  return prepared.plan.sales.filter((s) => !fiken.existing[s.saleNumber])
}

/** The settlements booking would write: complete ones not in Fiken. */
export function settlementsToBook(
  prepared: VippsPrepared,
  fiken: VippsFikenState,
): VippsSettlement[] {
  return prepared.plan.settlements.filter((x) => x.complete && !fiken.settled[x.key])
}

/** What is left to book in each part. */
export function vippsBookable(prepared: VippsPrepared, fiken: VippsFikenState): VippsParts {
  return {
    sales: salesToBook(prepared, fiken).length > 0,
    settlements: settlementsToBook(prepared, fiken).length > 0,
  }
}

/** Everything that stops booking the chosen parts with the plan as it is now. */
export function vippsBlockers(
  prepared: VippsPrepared,
  fiken: VippsFikenState,
  parts: VippsParts,
): string[] {
  const blockers = [...fiken.blockers]
  const { plan, settings } = prepared
  if (parts.sales) {
    for (const s of salesToBook(prepared, fiken).filter((x) => x.gross < 0))
      blockers.push(
        `${formatDateNo(s.date)} (${s.msn}) ble det refundert mer enn solgt (${formatNok(s.gross)}). Før den dagen for hånd.`,
      )
    if (!fiken.accounts.some((a) => a.code === settings.account))
      blockers.push(`Konto ${settings.account} finnes ikke i kontoplanen i Fiken`)
  }
  if (parts.settlements && !fiken.feeAccount && plan.settlements.some((x) => x.fees !== 0))
    blockers.push("Gebyrkontoen finnes ikke i kontoplanen i Fiken")
  return blockers
}

/** The Vipps account after booking the chosen parts, against what Vipps hasn't paid out. */
export function vippsBalanceCheck(
  vipps: VippsConfig,
  prepared: VippsPrepared,
  fiken: VippsFikenState,
  parts: VippsParts,
): Check {
  const sales = parts.sales ? salesToBook(prepared, fiken).reduce((s, x) => s + x.gross, 0) : 0
  const settlements = parts.settlements
    ? settlementsToBook(prepared, fiken).reduce((s, x) => s + x.payout + x.fees, 0)
    : 0
  return verifyVippsBalance({
    account: vipps.paymentAccount,
    now: fiken.balance,
    after: fiken.balance + sales - settlements,
    unpaid: prepared.plan.unpaid,
  })
}

export interface VippsBookResult {
  /** What was done, in order; on failure these are what exists in Fiken. */
  steps: string[]
  /** The booked sales as Fiken has them, against the plan. */
  total?: { actual: number; expected: number }
  /** The Vipps account after a real booking, and what Vipps hasn't paid out. */
  balance?: { actual: number; expected: number }
}

/**
 * Books the chosen parts: each sale not in Fiken as a cash sale paid to the Vipps account on its
 * day, and each settlement not in Fiken as a fri postering (payout to the bank, fee to the fee
 * account). The report is attached to every voucher. Callers must have shown the plan and checks
 * and gotten confirmation. Refuses if anything blocks.
 */
export async function bookVipps(
  client: Fiken,
  vipps: VippsConfig,
  prepared: VippsPrepared,
  fiken: VippsFikenState,
  mode: "draft" | "create",
  parts: VippsParts,
  onStep: (step: string) => void = () => {},
  today = new Date().toISOString().slice(0, 10),
): Promise<VippsBookResult> {
  const blockers = vippsBlockers(prepared, fiken, parts)
  if (blockers.length > 0) throw new Error(`Kan ikke føre: ${blockers.join("; ")}`)
  const sales = parts.sales ? salesToBook(prepared, fiken) : []
  const settlements = parts.settlements ? settlementsToBook(prepared, fiken) : []
  if (sales.length + settlements.length === 0) throw new Error("Ingenting er valgt å føre")
  const { source } = prepared
  const steps: string[] = []
  const step = (s: string) => {
    steps.push(s)
    onStep(s)
  }

  let actual = 0
  for (const sale of sales) {
    const label = `${formatDateNo(sale.date)} (${sale.msn})`
    if (mode === "draft") {
      const draftId = await client.createSaleDraft({
        // An external invoice on Vipps has no invoice number of its own.
        invoiceNumber: fiken.customer ? undefined : sale.saleNumber,
        invoiceIssueDate: sale.date,
        // With Vipps as customer the draft becomes an external invoice on it.
        cash: fiken.customer === undefined,
        contactId: fiken.customer?.contactId,
        paid: true,
        currency: "NOK",
        lines: [
          {
            text: sale.line.description,
            vatType: sale.line.vatType,
            incomeAccount: sale.line.account,
            net: sale.line.netPrice,
            gross: sale.gross,
          },
        ],
        payments: [{ date: sale.date, account: vipps.paymentAccount, amount: sale.gross }],
      })
      step(`Salgsutkast ${label} laget (id ${draftId})`)
      await attachReport(client, source, { kind: "saleDraft", id: draftId })
      step(`Rapporten lagt ved utkastet ${label}`)
      continue
    }
    const saleId = await client.createSale({
      // Fiken shows the sale number as the invoice number on an external invoice; Vipps sent none.
      saleNumber: fiken.customer ? undefined : sale.saleNumber,
      date: sale.date,
      // With Vipps MobilePay AS as customer an external invoice on it, paid at once, like the
      // Checkin sale; without one a cash sale.
      kind: fiken.customer ? "external_invoice" : "cash_sale",
      customerId: fiken.customer?.contactId,
      currency: "NOK",
      lines: [sale.line],
      totalPaid: sale.gross,
      paymentAccount: vipps.paymentAccount,
      paymentDate: sale.date,
    })
    step(`Salg ${label} bokført (id ${saleId})`)
    await attachReport(client, source, { kind: "sale", id: saleId })
    step(`Rapporten lagt ved salget ${label}`)
    const booked = await client.getSale(saleId)
    actual += booked.lines.reduce((s, l) => s + (l.netPrice ?? 0) + (l.vat ?? 0), 0)
  }

  // Fiken has no drafts for fri posteringer; open entries can be deleted without a counter-entry.
  const open = mode === "draft"
  for (const x of settlements) {
    const description = settlementDescription(x)
    const entryId = await client.createGeneralJournalEntry({
      description,
      open,
      journalEntries: [
        {
          description,
          date: x.date,
          lines: [
            {
              amount: x.payout,
              debitAccount: vipps.bankAccount,
              creditAccount: vipps.paymentAccount,
            },
            ...(x.fees !== 0
              ? [
                  {
                    amount: x.fees,
                    debitAccount: vipps.feeAccount,
                    creditAccount: vipps.paymentAccount,
                  },
                ]
              : []),
          ],
        },
      ],
    })
    step(
      `Oppgjør ${formatDateNo(x.date)} (${x.msn}) ført som ${open ? "åpen " : ""}fri postering: ${formatNok(x.payout)} til ${vipps.bankAccount}, gebyr ${formatNok(x.fees)} (id ${entryId})`,
    )
    await attachReport(client, source, { kind: "journalEntry", id: entryId })
    step(`Rapporten lagt ved oppgjøret ${formatDateNo(x.date)} (${x.msn})`)
  }

  if (mode === "draft") return { steps }
  return {
    steps,
    total:
      sales.length > 0 ? { actual, expected: sales.reduce((s, x) => s + x.gross, 0) } : undefined,
    balance: {
      actual: await client.accountBalance(vipps.paymentAccount, today),
      expected: prepared.plan.unpaid,
    },
  }
}
