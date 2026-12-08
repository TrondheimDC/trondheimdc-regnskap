// Vipps' perioderapport: reading the PDF, the sales, the checks and booking against an in-memory
// fake of the Fiken client. The PDF is generated (test/pdf-fixture.ts) with made-up numbers.

import { readFile } from "node:fs/promises"
import { describe, expect, test } from "vitest"
import { Config } from "../src/lib/config.ts"
import type {
  DraftRequest,
  Fiken,
  GeneralJournalEntryRequest,
  JournalEntry,
  SaleRequest,
  SaleResult,
} from "../src/lib/fiken.ts"
import { buildVippsPlan, parseVippsReportPdf, periodFromFilename } from "../src/lib/vipps.ts"
import {
  bookVipps,
  inspectVipps,
  listVippsDocuments,
  prepareVipps,
  salesToBook,
  settlementsToBook,
  type VippsParts,
  type VippsSource,
  vippsBalanceCheck,
  vippsBlockers,
  vippsBookable,
} from "../src/lib/vipps-booking.ts"
import { VIPPS_REPORT, vippsReportPdf } from "./pdf-fixture.ts"

const config = Config.parse(
  JSON.parse(await readFile(new URL("../regnskap.config.json", import.meta.url), "utf8")),
)
if (!config.vipps) throw new Error("regnskap.config.json has no vipps recipe")
const vipps = config.vipps
const report = await parseVippsReportPdf(VIPPS_REPORT)
const source: VippsSource = { report, pdf: VIPPS_REPORT, filename: "Perioderapport.pdf" }

describe("reading the perioderapport", () => {
  test("period, org. number and each sales unit's days", () => {
    expect(report.from).toBe("2030-01-01")
    expect(report.to).toBe("2030-11-30")
    expect(report.organizationNumber).toBe("999999999")
    expect(report.units.map((u) => [u.msn, u.days.length])).toEqual([
      ["1234567", 3],
      ["54321", 1],
    ])
    expect(report.units[1]?.days[0]).toEqual({
      date: "2030-10-18",
      charges: 250000,
      chargeCount: 10,
      refunds: 25000,
      refundCount: 1,
      fees: 4375,
      payout: 220625,
    })
    expect(report.units[0]?.total).toMatchObject({ charges: 1000000, fees: 17500, payout: 982500 })
  })
})

describe("the sales", () => {
  const plan = buildVippsPlan(report, { account: "3000", vatType: "HIGH", lineText: "Vipps-salg" })

  test("one cash sale per sales unit and day with sales, refunds taken off", () => {
    expect(plan.sales.map((s) => [s.saleNumber, s.gross])).toEqual([
      ["Vipps 1234567 2030-10-17", 600000],
      ["Vipps 1234567 2030-10-18", 400000],
      ["Vipps 54321 2030-10-18", 225000],
    ])
    expect(plan.gross).toBe(1225000)
    expect(plan.fees).toBe(21875)
    expect(plan.payouts).toBe(1203125)
  })

  test("a settlement per payout: the payout and the fees of the days since the last one", () => {
    expect(plan.settlements.map((x) => [x.key, x.payout, x.fees, x.days, x.complete])).toEqual([
      ["54321 2030-10-18", 220625, 4375, ["2030-10-18"], true],
      ["1234567 2030-10-31", 982500, 17500, ["2030-10-17", "2030-10-18", "2030-10-31"], true],
    ])
    expect(plan.unpaid).toBe(0)
  })

  test("the line is the gross split into net and VAT", () => {
    expect(plan.sales[2]?.line).toEqual({
      description: "Vipps-salg 18.10.2030 (54321)",
      netPrice: 180000,
      vat: 45000,
      vatType: "HIGH",
      account: "3000",
    })
  })

  test("outside VAT, the whole amount is income", () => {
    const outside = buildVippsPlan(report, {
      account: "3100",
      vatType: "OUTSIDE",
      lineText: "Vipps-salg",
    })
    expect(outside.sales[0]?.line).toMatchObject({ netPrice: 600000, vat: 0, account: "3100" })
  })
})

describe("checks", () => {
  test("the report adds up", () => {
    const { checks } = prepareVipps(source, vipps)
    expect(checks.filter((c) => !c.ok)).toEqual([])
    expect(checks.filter((c) => c.note)).toEqual([])
  })

  test("a misread day doesn't match the totals", async () => {
    const pdf = vippsReportPdf({
      period: "01.01.2030 - 30.11.2030",
      organizationNumber: "999999999",
      units: [
        {
          msn: "54321",
          name: "Foreningen",
          total: ["2 500,00 (10)", "0,00 (0)", "-43,75", "0,00"],
          days: [
            {
              date: "18.10.2030",
              charges: "2 000,00 (9)",
              refunds: "0,00 (0)",
              fees: "-43,75",
              payout: "0,00",
            },
          ],
        },
      ],
    })
    const misread = await parseVippsReportPdf(pdf)
    const { checks } = prepareVipps({ ...source, report: misread }, vipps)
    expect(checks.filter((c) => !c.ok).map((c) => c.label)).toEqual([
      "Belastninger 54321: dagene mot totalen",
      "Antall betalinger 54321",
      "Salgene mot belastninger minus refusjoner",
    ])
    // Not paid out yet is worth a look, not an error.
    expect(checks.find((c) => c.note)?.note).toMatch(/^1\s956,25\skr er ikke utbetalt/)
  })
})

const ALL: VippsParts = { sales: true, settlements: true }

/** Vipps MobilePay AS as a customer in Fiken. */
const VIPPS_CONTACT = {
  contactId: 55,
  name: "Vipps MobilePay AS",
  organizationNumber: vipps.customer?.organizationNumber,
  customer: true,
  supplier: false,
  customerAccountCode: "1500:10055",
  inactive: false,
}
const TODAY = "2030-12-08"

type Client = Pick<
  Fiken,
  | "getCompany"
  | "contacts"
  | "getContact"
  | "bankAccounts"
  | "accounts"
  | "accountBalance"
  | "salesBetween"
  | "saleDrafts"
  | "journalEntriesBetween"
  | "createSale"
  | "createSaleDraft"
  | "createGeneralJournalEntry"
  | "getSale"
  | "attachFile"
  | "attachInboxDocument"
>

/** Fiken with our Vipps account; `integration` books the settlements the way Fiken's Vipps integration does. */
function fakeFiken(
  state: { sales?: SaleResult[]; vippsAccount?: string; integration?: boolean } = {},
) {
  const calls: { method: string; args: unknown[] }[] = []
  const sales = [...(state.sales ?? [])]
  const entries: JournalEntry[] = state.integration
    ? [
        // Booked on the day the money reached the bank, a few days after Vipps' date.
        {
          journalEntryId: 1,
          date: "2030-10-21",
          description: "Intern overføring av oppgjør 1 til bankkonto",
          lines: [
            { account: "1920:10001", amount: 220625 },
            { account: vipps.paymentAccount, amount: -220625 },
          ],
        },
        {
          journalEntryId: 2,
          date: "2030-10-21",
          description: "Gebyr til Vipps for oppgjør 1",
          lines: [
            { account: "7770", amount: 4375 },
            { account: vipps.paymentAccount, amount: -4375 },
          ],
        },
        {
          journalEntryId: 3,
          date: "2030-11-03",
          description: "Intern overføring av oppgjør 1 til bankkonto",
          lines: [
            { account: "1920:10001", amount: 982500 },
            { account: vipps.paymentAccount, amount: -982500 },
          ],
        },
        {
          journalEntryId: 4,
          date: "2030-11-03",
          description: "Gebyr til Vipps for oppgjør 1",
          lines: [
            { account: "7770", amount: 17500 },
            { account: vipps.paymentAccount, amount: -17500 },
          ],
        },
      ]
    : []
  const log = (method: string, ...args: unknown[]) => calls.push({ method, args })
  const balance = () =>
    sales.reduce((s, x) => s + (x.salePayments?.[0]?.amount ?? 0), 0) +
    entries
      .flatMap((e) => e.lines ?? [])
      .filter((l) => l.account === vipps.paymentAccount)
      .reduce((s, l) => s + l.amount, 0)
  const client: Client = {
    getCompany: async () => ({ name: "Test AS", slug: "test-as", testCompany: true }),
    contacts: async ({ organizationNumber } = {}) =>
      [VIPPS_CONTACT].filter((c) => c.organizationNumber === organizationNumber),
    getContact: async () => VIPPS_CONTACT,
    bankAccounts: async () =>
      [state.vippsAccount ?? vipps.paymentAccount, vipps.bankAccount].map((accountCode, i) => ({
        bankAccountId: i,
        name: accountCode,
        accountCode,
        type: "normal",
        inactive: false,
      })),
    accounts: async (range) =>
      range?.startsWith("3")
        ? [
            { code: "3000", name: "Salgsinntekt" },
            { code: "3100", name: "Salgsinntekt, avgiftsfri" },
          ]
        : [{ code: "7770", name: "Bank- og kortgebyrer" }],
    accountBalance: async () => balance(),
    salesBetween: async () => sales,
    saleDrafts: async () => [],
    journalEntriesBetween: async () => entries,
    createSale: async (s: SaleRequest) => {
      log("createSale", s)
      const saleId = 700 + sales.length
      sales.push({
        saleId,
        saleNumber: s.saleNumber,
        date: s.date,
        lines: s.lines,
        paymentAccount: s.paymentAccount,
        salePayments: [{ account: s.paymentAccount, amount: s.totalPaid }],
      })
      return saleId
    },
    createSaleDraft: async (d: DraftRequest) => {
      log("createSaleDraft", d)
      return 800
    },
    createGeneralJournalEntry: async (e: GeneralJournalEntryRequest) => {
      log("createGeneralJournalEntry", e)
      const journalEntryId = 900 + entries.length
      for (const je of e.journalEntries)
        entries.push({
          journalEntryId,
          date: je.date,
          description: je.description,
          lines: je.lines.flatMap((l) => [
            { account: l.debitAccount, amount: l.amount },
            { account: l.creditAccount, amount: -l.amount },
          ]),
        })
      return journalEntryId
    },
    getSale: async (id: number) => {
      const s = sales.find((x) => x.saleId === id)
      if (!s) throw new Error("not found")
      return s
    },
    attachFile: async (target, _data, filename) => {
      log("attachFile", target, filename)
    },
    attachInboxDocument: async (target, id) => {
      log("attachInboxDocument", target, id)
    },
  }
  return { client: client as Fiken, calls }
}

const inspect = (client: Fiken) => inspectVipps(client, vipps, source, TODAY)

describe("Fiken without the Vipps integration", () => {
  test("books the sales and the settlements, each with the report attached", async () => {
    const { client, calls } = fakeFiken()
    const prepared = prepareVipps(source, vipps)
    const fiken = await inspect(client)
    expect(vippsBookable(prepared, fiken)).toEqual(ALL)
    expect(vippsBlockers(prepared, fiken, ALL)).toEqual([])

    const result = await bookVipps(client, vipps, prepared, fiken, "create", ALL, () => {}, TODAY)
    const created = calls.filter((c) => c.method === "createSale").map((c) => c.args[0])
    expect(created).toHaveLength(3)
    // An external invoice on Vipps MobilePay AS, paid at once, like the Checkin sale. No sale
    // number: Fiken would show it as an invoice number Vipps never sent.
    expect(created[0]).toMatchObject({
      saleNumber: undefined,
      date: "2030-10-17",
      kind: "external_invoice",
      customerId: 55,
      totalPaid: 600000,
      paymentAccount: vipps.paymentAccount,
      paymentDate: "2030-10-17",
    })
    const settlements = calls
      .filter((c) => c.method === "createGeneralJournalEntry")
      .map((c) => c.args[0])
    expect(settlements[1]).toEqual({
      description: "Vipps-oppgjør 1234567 31.10.2030",
      open: false,
      journalEntries: [
        {
          description: "Vipps-oppgjør 1234567 31.10.2030",
          date: "2030-10-31",
          lines: [
            {
              amount: 982500,
              debitAccount: vipps.bankAccount,
              creditAccount: vipps.paymentAccount,
            },
            { amount: 17500, debitAccount: vipps.feeAccount, creditAccount: vipps.paymentAccount },
          ],
        },
      ],
    })
    expect(calls.filter((c) => c.method === "attachFile")).toHaveLength(5)
    expect(result.total).toEqual({ actual: 1225000, expected: 1225000 })
    // Everything sold is paid out, so the Vipps account is back at zero.
    expect(result.balance).toEqual({ actual: 0, expected: 0 })
  })

  test("the settlements alone", async () => {
    const { client, calls } = fakeFiken()
    const prepared = prepareVipps(source, vipps)
    const fiken = await inspect(client)
    const parts = { sales: false, settlements: true }
    // Paying out sales that aren't booked leaves the account short by just that.
    expect(vippsBalanceCheck(vipps, prepared, fiken, parts)).toMatchObject({
      expected: -1225000,
      actual: 0,
      ok: true,
      note: expect.stringMatching(/går ikke opp/),
    })
    await bookVipps(client, vipps, prepared, fiken, "draft", parts, () => {}, TODAY)
    expect(calls.map((c) => c.method)).not.toContain("createSale")
    expect(calls.find((c) => c.method === "createGeneralJournalEntry")?.args[0]).toMatchObject({
      open: true,
    })
  })

  test("a settlement starting before the report can't be booked from it", async () => {
    const pdf = vippsReportPdf({
      period: "18.10.2030 - 30.11.2030",
      organizationNumber: "999999999",
      units: [
        {
          msn: "1234567",
          name: "Foreningen",
          total: ["4 000,00 (8)", "0,00 (0)", "-70,00", "9 825,00"],
          days: [
            {
              date: "18.10.2030",
              charges: "4 000,00 (8)",
              refunds: "0,00 (0)",
              fees: "-70,00",
              payout: "0,00",
            },
            {
              date: "31.10.2030",
              charges: "0,00 (0)",
              refunds: "0,00 (0)",
              fees: "0,00",
              payout: "9 825,00",
            },
          ],
        },
      ],
    })
    const late = { ...source, report: await parseVippsReportPdf(pdf) }
    const { client } = fakeFiken()
    const prepared = prepareVipps(late, vipps)
    expect(prepared.plan.settlements[0]?.complete).toBe(false)
    expect(settlementsToBook(prepared, await inspectVipps(client, vipps, late, TODAY))).toEqual([])
    expect(prepared.checks.map((c) => c.note).filter(Boolean)).toEqual([
      expect.stringMatching(/^Utbetalt er 5\s895,00\skr mer .* midt i et oppgjør/),
      expect.stringMatching(/^Rapporten starter etter at oppgjøret begynte/),
    ])
  })
})

describe("Fiken with the Vipps integration", () => {
  test("its settlements count as booked, so only the sales are left", async () => {
    const { client, calls } = fakeFiken({ integration: true })
    const prepared = prepareVipps(source, vipps)
    const fiken = await inspect(client)
    expect(fiken.settled["54321 2030-10-18"]).toMatchObject({
      journalEntryId: 1,
      date: "2030-10-21",
    })
    expect(fiken.settled["1234567 2030-10-31"]).toMatchObject({ journalEntryId: 3 })
    expect(vippsBookable(prepared, fiken)).toEqual({ sales: true, settlements: false })
    // The integration's payouts and fees leave the account short of the sales; booking them evens it.
    expect(fiken.balance).toBe(-1225000)
    expect(vippsBalanceCheck(vipps, prepared, fiken, ALL)).toMatchObject({ expected: 0, actual: 0 })

    const result = await bookVipps(client, vipps, prepared, fiken, "create", ALL, () => {}, TODAY)
    expect(calls.map((c) => c.method)).not.toContain("createGeneralJournalEntry")
    expect(result.balance).toEqual({ actual: 0, expected: 0 })
    expect(vippsBookable(prepared, await inspect(client))).toEqual({
      sales: false,
      settlements: false,
    })
  })
})

describe("sales already in Fiken", () => {
  test("a sale we booked is not booked again", async () => {
    const { client, calls } = fakeFiken({
      sales: [{ saleId: 1, saleNumber: "Vipps 54321 2030-10-18", date: "2030-10-18", lines: [] }],
    })
    const prepared = prepareVipps(source, vipps)
    const fiken = await inspect(client)
    expect(fiken.existing["Vipps 54321 2030-10-18"]).toEqual({ status: "booked", saleId: 1 })
    // Our own sale for the other unit that day is not mistaken for one booked by hand.
    expect(fiken.existing["Vipps 1234567 2030-10-18"]).toBeUndefined()
    expect(salesToBook(prepared, fiken).map((s) => s.saleNumber)).toEqual([
      "Vipps 1234567 2030-10-17",
      "Vipps 1234567 2030-10-18",
    ])
    await bookVipps(client, vipps, prepared, fiken, "create", ALL, () => {}, TODAY)
    expect(calls.filter((c) => c.method === "createSale")).toHaveLength(2)
  })

  test("a sale without a number is recognised by its day, total and the Vipps account", async () => {
    const { client } = fakeFiken({
      sales: [
        {
          saleId: 3,
          date: "2030-10-18",
          lines: [{ netPrice: 180000, vat: 45000 }],
          paymentAccount: vipps.paymentAccount,
        },
      ],
    })
    const fiken = await inspect(client)
    // 2 250,00 kr that day is unit 54321's sale; unit 1234567's 4 000,00 kr that day is not booked.
    expect(fiken.existing["Vipps 54321 2030-10-18"]).toEqual({ status: "booked", saleId: 3 })
    expect(fiken.existing["Vipps 1234567 2030-10-18"]).toBeUndefined()
    expect(fiken.existing["Vipps 1234567 2030-10-17"]).toBeUndefined()
  })

  test("a sale booked by hand to the Vipps account that day counts as booked", async () => {
    const { client } = fakeFiken({
      sales: [
        {
          saleId: 2,
          saleNumber: "Kiosk",
          date: "2030-10-17",
          lines: [],
          paymentAccount: vipps.paymentAccount,
        },
      ],
    })
    const fiken = await inspect(client)
    expect(fiken.existing["Vipps 1234567 2030-10-17"]).toMatchObject({ status: "manual" })
  })
})

describe("blockers", () => {
  test("no Vipps account in Fiken", async () => {
    const { client } = fakeFiken({ vippsAccount: "1960:10009" })
    const fiken = await inspect(client)
    expect(vippsBlockers(prepareVipps(source, vipps), fiken, ALL)[0]).toMatch(
      /Vipps-kontoen 1960:10002 finnes ikke/,
    )
  })

  test("an income account not in the chart, only when booking the sales", async () => {
    const { client } = fakeFiken()
    const fiken = await inspect(client)
    const prepared = prepareVipps(source, vipps, { account: "3900" })
    expect(vippsBlockers(prepared, fiken, ALL)).toEqual([
      "Konto 3900 finnes ikke i kontoplanen i Fiken",
    ])
    expect(vippsBlockers(prepared, fiken, { sales: false, settlements: true })).toEqual([])
  })

  test("the report in the inbox is attached instead of uploaded", async () => {
    const { client, calls } = fakeFiken({ integration: true })
    const doc = {
      documentId: 42,
      name: "Perioderapport.pdf",
      filename: "Perioderapport.pdf",
      status: false,
      createdAt: "2030-12-08T12:00:00Z",
      documentUrl: "https://api.fiken.no/api/v2/x",
    }
    const inInbox = { ...source, doc }
    const prepared = prepareVipps(inInbox, vipps)
    await bookVipps(client, vipps, prepared, await inspect(client), "create", ALL, () => {}, TODAY)
    expect(calls.filter((c) => c.method === "attachFile")).toEqual([])
    expect(calls.filter((c) => c.method === "attachInboxDocument").map((c) => c.args[1])).toEqual([
      42, 42, 42,
    ])
  })

  test("without Vipps as customer in the recipe, cash sales", async () => {
    const { client, calls } = fakeFiken()
    const plain = { ...vipps, customer: undefined }
    const prepared = prepareVipps(source, plain)
    const fiken = await inspectVipps(client, plain, source, TODAY)
    await bookVipps(client, plain, prepared, fiken, "create", ALL, () => {}, TODAY)
    expect(calls.find((c) => c.method === "createSale")?.args[0]).toMatchObject({
      kind: "cash_sale",
      customerId: undefined,
    })
  })

  test("Vipps missing as customer in Fiken blocks", async () => {
    const { client } = fakeFiken()
    const other = { ...vipps, customer: { organizationNumber: "999999999" } }
    const fiken = await inspectVipps(client, other, source, TODAY)
    expect(vippsBlockers(prepareVipps(source, other), fiken, ALL)[0]).toMatch(/finnes ikke i Fiken/)
  })

  test("drafts carry the payment to the Vipps account", async () => {
    const { client, calls } = fakeFiken()
    const prepared = prepareVipps(source, vipps)
    await bookVipps(client, vipps, prepared, await inspect(client), "draft", ALL, () => {}, TODAY)
    const draft = calls.find((c) => c.method === "createSaleDraft")?.args[0] as DraftRequest
    expect(draft).toMatchObject({
      invoiceNumber: undefined,
      cash: false,
      contactId: 55,
      payments: [{ date: "2030-10-17", account: vipps.paymentAccount, amount: 600000 }],
    })
  })
})

describe("the Vipps tab", () => {
  test("lists perioderapporter from the inbox by name, used or not", async () => {
    const doc = (documentId: number, name: string, status: boolean) => ({
      documentId,
      name,
      filename: name,
      status,
      createdAt: "2030-12-01T10:00:00Z",
      documentUrl: "https://api.fiken.no/api/v2/x",
    })
    const client = {
      inbox: async () => [
        doc(1, "Perioderapport_2030-01-01__2030-11-30.pdf", false),
        doc(2, "2030-11-06-kari-testesen-expense-report.pdf", false),
        doc(3, "perioderapport oktober.pdf", true),
      ],
    } as Pick<Fiken, "inbox"> as Fiken
    expect((await listVippsDocuments(client, vipps)).map((d) => d.documentId)).toEqual([1, 3])
  })

  test("the period in the portal's file name", () => {
    expect(periodFromFilename("Perioderapport_2030-01-01__2030-11-30.pdf")).toEqual({
      from: "2030-01-01",
      to: "2030-11-30",
    })
    expect(periodFromFilename("perioderapport oktober.pdf")).toBeUndefined()
  })
})
