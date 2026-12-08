"use client"

import { FileText } from "lucide-react"
import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from "react"
import { MarkProvider } from "@/components/marks"
import { PagedPdfPreview } from "@/components/pdf-preview"
import { SectionLabel } from "@/components/review/primitives"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import type { Mark } from "@/lib/marks"
import type { PageImage } from "@/lib/pdf-render"

const NO_MARKS: Mark[] = []

const PdfPageContext = createContext<((page: number) => void) | null>(null)

/** Opens the PDF and turns to a page. Used by Utlegg's "Vis kvittering". */
export function useShowPdfPage(): (page: number) => void {
  const show = useContext(PdfPageContext)
  if (!show) throw new Error("useShowPdfPage må brukes inni ReviewLayout")
  return show
}

export interface PdfData {
  pdf: Uint8Array
  preview?: PageImage
  pageCount: number
}

/**
 * The bilag beside the cards. The PDF is first on a phone and sticky on a wide screen.
 * Checkin starts on the summary page (`preview.page`); the others render page 0, so the same
 * initial value covers both.
 */
export function ReviewLayout({
  pdf,
  marks = NO_MARKS,
  pdfTitle,
  pdfFallback,
  pdfHint,
  children,
}: {
  pdf: PdfData
  marks?: Mark[]
  pdfTitle: string
  pdfFallback: { title: string; description: string }
  pdfHint?: ReactNode
  children: ReactNode
}) {
  const [pdfOpen, setPdfOpen] = useState(true)
  const [page, setPage] = useState(pdf.preview?.page ?? 0)
  const revealPdf = useMemo(
    () => (n: number) => {
      setPdfOpen(true)
      const mark = marks.find((m) => m.n === n)
      if (mark) setPage(mark.box.page)
    },
    [marks],
  )
  const showPage = useCallback((next: number) => {
    setPdfOpen(true)
    setPage(next)
  }, [])

  return (
    <PdfPageContext.Provider value={showPage}>
      <MarkProvider marks={marks} onReveal={revealPdf}>
        <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-start lg:gap-8">
          <div className="flex min-w-0 flex-col gap-3 lg:order-2 lg:sticky lg:top-6 lg:max-h-[calc(100dvh-3rem)] lg:overflow-y-auto">
            <SectionLabel>{pdfTitle}</SectionLabel>
            {pdf.preview ? (
              <PagedPdfPreview
                pdf={pdf.pdf}
                first={pdf.preview}
                count={pdf.pageCount}
                page={page}
                onPage={setPage}
                marks={marks}
                open={pdfOpen}
                onOpenChange={setPdfOpen}
                title={pdfTitle}
              />
            ) : (
              <Alert>
                <FileText aria-hidden />
                <AlertTitle>{pdfFallback.title}</AlertTitle>
                <AlertDescription>{pdfFallback.description}</AlertDescription>
              </Alert>
            )}
            {pdfHint}
          </div>

          <div className="flex min-w-0 flex-col gap-6 lg:order-1">{children}</div>
        </div>
      </MarkProvider>
    </PdfPageContext.Provider>
  )
}
