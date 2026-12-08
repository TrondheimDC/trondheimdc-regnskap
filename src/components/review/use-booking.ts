"use client"

import { type QueryClient, type QueryKey, useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import type { BookRun } from "@/components/book-confirm-dialog"

/**
 * After a write: put Fiken as it is now into this bilag's cache, including when the write
 * failed part-way. Then refresh the lists the caller names. A failed re-read drops the cache
 * entry's freshness so the next open reads Fiken again, without wiping what is on screen.
 */
export async function rereadIntoCache<Analysis>(
  queryClient: QueryClient,
  analysisKey: QueryKey,
  read: () => Promise<(old: Analysis) => Analysis>,
  invalidateKeys: QueryKey[] = [],
): Promise<void> {
  try {
    const update = await read()
    queryClient.setQueryData<Analysis>(analysisKey, (old) => (old ? update(old) : old))
  } catch {
    await queryClient.invalidateQueries({ queryKey: analysisKey, refetchType: "none" })
  }
  for (const queryKey of invalidateKeys) {
    void queryClient.invalidateQueries({ queryKey, refetchType: "all" })
  }
}

export interface UseBookingOptions<Confirming, Result, Analysis> {
  analysisKey: QueryKey
  book: (confirming: Confirming, onStep: (step: string) => void) => Promise<Result>
  /** Re-reads Fiken for the confirmed snapshot and returns how to merge it into the cache. */
  reread: (confirming: Confirming) => Promise<(old: Analysis) => Analysis>
  invalidateKeys?: QueryKey[]
}

export interface BookingState<Confirming, Result> {
  confirming: Confirming | undefined
  start: (confirming: Confirming) => void
  /** Books the snapshot the user confirmed, not whatever the screen has changed to since. */
  confirm: () => void
  close: () => void
  pending: boolean
  /**
   * Undefined until the user confirms. `render` runs once there is a result, so the rows and
   * the footnote see the booked result and the snapshot.
   */
  run: (
    render?: (data: Result, confirming: Confirming) => Pick<BookRun, "result" | "footnote">,
  ) => BookRun | undefined
}

export function useBooking<Confirming, Result, Analysis>(
  options: UseBookingOptions<Confirming, Result, Analysis>,
): BookingState<Confirming, Result> {
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState<Confirming>()
  const [progress, setProgress] = useState<string[]>([])

  const booking = useMutation<Result, Error, Confirming>({
    mutationFn: async (snapshot) => {
      setProgress([])
      try {
        return await options.book(snapshot, (step) => setProgress((p) => [...p, step]))
      } finally {
        await rereadIntoCache(
          queryClient,
          options.analysisKey,
          () => options.reread(snapshot),
          options.invalidateKeys,
        )
      }
    },
  })

  return {
    confirming,
    start: setConfirming,
    confirm: () => {
      if (confirming) booking.mutate(confirming)
    },
    close: () => {
      setConfirming(undefined)
      booking.reset()
    },
    pending: booking.isPending,
    run: (render) => {
      if (booking.isIdle) return undefined
      const extra =
        render && booking.data !== undefined && confirming
          ? render(booking.data, confirming)
          : undefined
      return {
        progress,
        pending: booking.isPending,
        error: booking.error,
        result: extra?.result ?? null,
        footnote: extra?.footnote,
      }
    },
  }
}
