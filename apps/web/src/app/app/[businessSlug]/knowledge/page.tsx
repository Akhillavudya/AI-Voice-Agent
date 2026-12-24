/**
 * The knowledge base. Everything Nova is allowed to say that is not a price, a time or
 * an availability — and, by omission, everything it will refuse to guess at.
 */

import { withTenant } from '@nova/db'
import { Badge, ConfirmAction, EmptyState } from '@nova/ui'
import { requireBusiness, canManage } from '@/lib/business'
import { PageHeader } from '@/components/app/bits'
import { KnowledgeForm } from '@/components/app/knowledge-form'
import { deleteKnowledgeAction, saveKnowledgeAction, seedKnowledgeAction } from './actions'
import { industryOr } from '@/lib/industries'
import { humanise, truncate } from '@/lib/format'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface PageProps {
  params: Promise<{ businessSlug: string }>
}

export default async function KnowledgePage({ params }: PageProps) {
  const { businessSlug } = await params
  const context = await requireBusiness(businessSlug)
  const manage = canManage(context.role)
  const industry = industryOr(context.industry)

  const entries = await withTenant(context.businessId, async (tx) =>
    tx.knowledgeEntry.findMany({
      orderBy: [{ isActive: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        kind: true,
        question: true,
        answer: true,
        isActive: true,
      },
    }),
  )

  return (
    <div className="nv-page">
      <PageHeader
        title="Knowledge"
        description="The answers Nova gives to everything that is not a price or a time."
      />

      <div className="nv-alert nv-alert--info">
        <div>
          Nova will not invent an answer. If a caller asks something that is not here, it
          says so and offers to take a message — which is better than a confident wrong
          answer, and is why this page is worth ten minutes.
        </div>
      </div>

      <section className="nv-card">
        <header className="nv-card__head">
          <h2 className="nv-card__title">{entries.length} answers</h2>
        </header>

        {entries.length === 0 ? (
          <EmptyState
            title="Nothing here yet"
            body={`Start with the questions your callers actually ask. For a ${industry.name.toLowerCase()} that is usually parking, payment and whether you take walk-ins.`}
            action={
              manage && industry.faqs.length > 0 ? (
                <form action={seedKnowledgeAction}>
                  <input type="hidden" name="businessSlug" value={context.slug} />
                  <button className="nv-btn nv-btn--primary" type="submit">
                    Add the {industry.faqs.length} starter answers
                  </button>
                </form>
              ) : undefined
            }
          />
        ) : (
          <div className="nv-tablewrap">
            <table className="nv-table">
              <caption className="nv-visually-hidden">Knowledge entries</caption>
              <thead>
                <tr>
                  <th scope="col">Question</th>
                  <th scope="col">Answer</th>
                  <th scope="col">Kind</th>
                  <th scope="col">Live</th>
                  {manage ? <th scope="col" /> : null}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>{entry.question ?? <span className="nv-muted">—</span>}</td>
                    <td style={{ whiteSpace: 'normal', paddingTop: 8, paddingBottom: 8 }}>
                      {truncate(entry.answer, 120)}
                    </td>
                    <td>
                      <Badge tone={entry.kind === 'faq' ? 'info' : 'neutral'}>
                        {humanise(entry.kind)}
                      </Badge>
                    </td>
                    <td>
                      {entry.isActive ? (
                        <Badge tone="ok">Yes</Badge>
                      ) : (
                        <Badge tone="neutral">Paused</Badge>
                      )}
                    </td>
                    {manage ? (
                      <td>
                        <ConfirmAction
                          action={deleteKnowledgeAction}
                          fields={{ businessSlug: context.slug, entryId: entry.id }}
                          label="Delete"
                          verb="Delete"
                          name={truncate(entry.question ?? entry.answer, 50)}
                          description="Nova stops answering this question and will tell callers it does not know instead."
                          confirmLabel="Delete answer"
                        />
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {manage
        ? entries.map((entry) => (
            <section className="nv-card" key={entry.id}>
              <details>
                <summary className="nv-card__head" style={{ cursor: 'pointer', listStyle: 'none' }}>
                  <span className="nv-card__title">
                    Edit {truncate(entry.question ?? entry.answer, 60)}
                  </span>
                </summary>
                <div className="nv-card__body">
                  <KnowledgeForm
                    businessSlug={context.slug}
                    idPrefix={`kb-${entry.id}`}
                    submitLabel="Save answer"
                    action={saveKnowledgeAction}
                    draft={{
                      id: entry.id,
                      kind: entry.kind,
                      question: entry.question ?? '',
                      answer: entry.answer,
                      isActive: entry.isActive,
                    }}
                  />
                </div>
              </details>
            </section>
          ))
        : null}

      {manage ? (
        <section className="nv-card" id="add-knowledge">
          <header className="nv-card__head">
            <h2 className="nv-card__title">Add an answer</h2>
          </header>
          <div className="nv-card__body">
            <KnowledgeForm
              businessSlug={context.slug}
              idPrefix="kb-new"
              submitLabel="Add answer"
              action={saveKnowledgeAction}
              draft={{ kind: 'faq', question: '', answer: '', isActive: true }}
            />
          </div>
        </section>
      ) : null}
    </div>
  )
}
