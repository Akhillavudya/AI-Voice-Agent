import { Skeleton, TileSkeleton } from '@nova/ui'

export default function CallDetailLoading() {
  return (
    <div className="nv-page" aria-busy="true">
      <div className="nv-page__head">
        <div style={{ display: 'grid', gap: 8 }}>
          <Skeleton w={200} h={30} />
          <Skeleton w={300} h={12} />
        </div>
      </div>
      <TileSkeleton count={4} />
      <div className="nv-cols nv-cols--32">
        <section className="nv-card">
          <div className="nv-card__head">
            <Skeleton w={100} h={13} />
          </div>
          <div style={{ display: 'grid', gap: 14, padding: 'var(--sp-4)' }}>
            {[70, 55, 80, 45, 65, 50].map((w, i) => (
              <Skeleton key={i} w={`${w}%`} h={38} />
            ))}
          </div>
        </section>
        <div className="nv-stack">
          <section className="nv-card">
            <div className="nv-card__head">
              <Skeleton w={140} h={13} />
            </div>
            <div style={{ display: 'grid', gap: 10, padding: 'var(--sp-5)' }}>
              <Skeleton h={12} />
              <Skeleton w="80%" h={12} />
              <Skeleton w="60%" h={12} />
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}
