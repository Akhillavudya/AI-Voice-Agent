import { Skeleton, TableSkeleton } from '@nova/ui'

export default function CallsLoading() {
  return (
    <div className="nv-page" aria-busy="true">
      <div className="nv-page__head">
        <div style={{ display: 'grid', gap: 8 }}>
          <Skeleton w={110} h={30} />
          <Skeleton w={320} h={12} />
        </div>
      </div>
      <div className="nv-filters">
        <Skeleton w={260} h={36} />
        <Skeleton w={90} h={36} />
        <Skeleton w={280} h={30} />
      </div>
      <section className="nv-card">
        <TableSkeleton rows={10} cols={6} />
      </section>
    </div>
  )
}
