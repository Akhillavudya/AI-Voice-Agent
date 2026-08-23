/**
 * Half-open interval algebra.
 *
 * Every window in `availability.ts` is built out of these four operations, so a bug
 * here is a bug in every slot the product ever offers. The touching-endpoints cases are
 * the ones worth being blunt about: back-to-back bookings are the normal case, and a
 * closed-interval reading of them would make the whole product refuse to sell 16:00
 * after a booking that ends at 16:00.
 */

import { describe, expect, it } from 'vitest'
import {
  contains,
  durationMs,
  firstEndingAfter,
  intersect,
  intersectAll,
  interval,
  isEmpty,
  mergeOverlapping,
  overlaps,
  sortByStart,
  subtract,
  subtractAll,
} from '../src/time/interval'

const at = (start: number, end: number) => interval(start, end)

describe('overlaps', () => {
  it('is false for intervals that merely touch', () => {
    // 15:00-16:00 and 16:00-17:00. If this were true, nobody could ever book two
    // appointments in a row (MASTER-PLAN 4.3).
    expect(overlaps(at(0, 10), at(10, 20))).toBe(false)
    expect(overlaps(at(10, 20), at(0, 10))).toBe(false)
  })

  it('is true for a one-unit intrusion in either direction', () => {
    expect(overlaps(at(0, 11), at(10, 20))).toBe(true)
    expect(overlaps(at(10, 20), at(0, 11))).toBe(true)
  })

  it('is true for containment', () => {
    expect(overlaps(at(0, 100), at(40, 50))).toBe(true)
    expect(overlaps(at(40, 50), at(0, 100))).toBe(true)
  })

  it('is false for an empty interval, wherever it sits', () => {
    expect(overlaps(at(10, 10), at(0, 20))).toBe(false)
  })
})

describe('intersect', () => {
  it('returns the shared part', () => {
    expect(intersect(at(0, 20), at(10, 30))).toEqual(at(10, 20))
  })

  it('returns null when they only touch', () => {
    expect(intersect(at(0, 10), at(10, 20))).toBeNull()
  })

  it('returns null when they miss', () => {
    expect(intersect(at(0, 5), at(10, 20))).toBeNull()
  })
})

describe('intersectAll', () => {
  it('crosses two split shifts into the periods both cover', () => {
    // Salon 09:00-13:00 and 16:00-20:00; stylist 11:00-18:00. Two windows survive.
    const business = [at(9, 13), at(16, 20)]
    const staff = [at(11, 18)]
    expect(intersectAll(business, staff)).toEqual([at(11, 13), at(16, 18)])
  })

  it('returns nothing when the schedules never meet', () => {
    expect(intersectAll([at(9, 12)], [at(13, 17)])).toEqual([])
  })

  it('returns results sorted by start', () => {
    expect(intersectAll([at(16, 20), at(9, 13)], [at(0, 24)])).toEqual([at(9, 13), at(16, 20)])
  })
})

describe('subtract', () => {
  it('splits an interval when the cut is in the middle', () => {
    expect(subtract(at(9, 17), at(12, 14))).toEqual([at(9, 12), at(14, 17)])
  })

  it('trims from the front', () => {
    expect(subtract(at(9, 17), at(8, 12))).toEqual([at(12, 17)])
  })

  it('trims from the back', () => {
    expect(subtract(at(9, 17), at(15, 20))).toEqual([at(9, 15)])
  })

  it('removes the interval entirely when the cut covers it', () => {
    expect(subtract(at(9, 17), at(0, 24))).toEqual([])
  })

  it('leaves the interval alone when the cut only touches it', () => {
    expect(subtract(at(9, 17), at(17, 20))).toEqual([at(9, 17)])
    expect(subtract(at(9, 17), at(5, 9))).toEqual([at(9, 17)])
  })
})

describe('subtractAll', () => {
  it('removes several cuts, splitting as it goes', () => {
    // A shift with two blocks of time off punched out of it.
    expect(subtractAll([at(9, 20)], [at(11, 12), at(15, 16)])).toEqual([
      at(9, 11),
      at(12, 15),
      at(16, 20),
    ])
  })

  it('handles cuts given out of order', () => {
    expect(subtractAll([at(9, 20)], [at(15, 16), at(11, 12)])).toEqual([
      at(9, 11),
      at(12, 15),
      at(16, 20),
    ])
  })

  it('handles overlapping cuts', () => {
    expect(subtractAll([at(9, 20)], [at(11, 15), at(13, 17)])).toEqual([at(9, 11), at(17, 20)])
  })

  it('stops early once everything is gone', () => {
    expect(subtractAll([at(9, 17)], [at(0, 24), at(10, 11)])).toEqual([])
  })

  it('returns the input sorted when there are no cuts', () => {
    expect(subtractAll([at(16, 20), at(9, 13)], [])).toEqual([at(9, 13), at(16, 20)])
  })
})

describe('mergeOverlapping', () => {
  it('coalesces overlapping intervals', () => {
    expect(mergeOverlapping([at(0, 10), at(5, 20)])).toEqual([at(0, 20)])
  })

  it('coalesces adjacent intervals too', () => {
    // Two rows for the same weekday with no actual gap are one window.
    expect(mergeOverlapping([at(0, 10), at(10, 20)])).toEqual([at(0, 20)])
  })

  it('keeps a real gap', () => {
    expect(mergeOverlapping([at(0, 10), at(11, 20)])).toEqual([at(0, 10), at(11, 20)])
  })

  it('absorbs a contained interval without shrinking the container', () => {
    expect(mergeOverlapping([at(0, 100), at(40, 50)])).toEqual([at(0, 100)])
  })

  it('sorts before merging', () => {
    expect(mergeOverlapping([at(30, 40), at(0, 10), at(5, 35)])).toEqual([at(0, 40)])
  })

  it('drops empties and copes with an empty input', () => {
    expect(mergeOverlapping([at(10, 10), at(0, 5)])).toEqual([at(0, 5)])
    expect(mergeOverlapping([])).toEqual([])
  })

  it('does not mutate its input', () => {
    const input = [at(30, 40), at(0, 10)]
    const snapshot = JSON.stringify(input)
    mergeOverlapping(input)
    expect(JSON.stringify(input)).toBe(snapshot)
  })
})

describe('firstEndingAfter', () => {
  // Precondition: disjoint and sorted. That is what `mergeOverlapping` produces, and it
  // is what makes ends monotonic and a binary search on them sound.
  const disjoint = [at(0, 10), at(20, 30), at(40, 50), at(60, 70)]

  it('finds the first interval that could still block', () => {
    expect(firstEndingAfter(disjoint, -1)).toBe(0)
    expect(firstEndingAfter(disjoint, 9)).toBe(0)
    expect(firstEndingAfter(disjoint, 10)).toBe(1)
    expect(firstEndingAfter(disjoint, 35)).toBe(2)
    expect(firstEndingAfter(disjoint, 70)).toBe(4)
    expect(firstEndingAfter(disjoint, 1_000)).toBe(4)
  })

  it('agrees with a linear scan at every boundary', () => {
    for (let probe = -5; probe <= 80; probe += 1) {
      const linear = disjoint.findIndex((entry) => entry.end > probe)
      expect(firstEndingAfter(disjoint, probe)).toBe(linear < 0 ? disjoint.length : linear)
    }
  })

  it('returns 0 for an empty list', () => {
    expect(firstEndingAfter([], 100)).toBe(0)
  })
})

describe('small helpers', () => {
  it('measures duration and emptiness', () => {
    expect(durationMs(at(10, 30))).toBe(20)
    expect(durationMs(at(30, 10))).toBe(0)
    expect(isEmpty(at(10, 10))).toBe(true)
    expect(isEmpty(at(10, 11))).toBe(false)
  })

  it('reports containment inclusively at both ends', () => {
    expect(contains(at(0, 10), at(0, 10))).toBe(true)
    expect(contains(at(0, 10), at(2, 8))).toBe(true)
    expect(contains(at(0, 10), at(0, 11))).toBe(false)
  })

  it('sorts by start then end', () => {
    expect(sortByStart([at(10, 30), at(10, 20), at(0, 5)])).toEqual([
      at(0, 5),
      at(10, 20),
      at(10, 30),
    ])
  })
})
