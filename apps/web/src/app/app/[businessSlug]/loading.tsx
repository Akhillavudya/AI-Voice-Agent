/**
 * The overview skeleton. It matches the final layout tile for tile and row for row,
 * so nothing moves when the data lands — a skeleton that is the wrong shape is worse
 * than no skeleton, because the page jumps under a thumb that is already moving.
 */

import { Skeleton, TableSkeleton, TileSkeleton } from '@nova/ui'

export default function OverviewLoading() {
  return (
    <div className="nv-page" aria-busy="true">
      <div className="nv-page__head">
        <div style={{ display: 'grid', gap: 8 }}>
          <Skeleton w={220} h={30} />
          <Skeleton w={280} h={12} />
        </div>
      </div>

      <TileSkeleton count={4} />

      <div className="nv-cols nv-cols--21">
        <section className="nv-card">
          <div className="nv-card__head">
            <Skeleton w={120} h={13} />
          </div>
          <TableSkeleton rows={5} cols={5} />
        </section>
        <section className="nv-card">
          <div className="nv-card__head">
            <Skeleton w={100} h={13} />
          </div>
          <TableSkeleton rows={5} cols={3} />
        </section>
      </div>

      <section className="nv-card">
        <div className="nv-card__body" style={{ display: 'grid', gap: 12 }}>
          <Skeleton w={180} h={13} />
          <Skeleton h={180} />
        </div>
      </section>
    </div>
  )
}
