import { SUPPORT_EMAIL, supportMail } from '@/lib/support'

/** What to do with a reference: write to Veil's support. The mail opens with the reference in it, and the address is there to read for somebody without a mail app. */
export function Support({ reference }: { reference: string | null }) {
  return (
    <>
      <p className="text-[13px] leading-relaxed text-muted mb-3">
        Write to <span className="text-fg select-all">{SUPPORT_EMAIL}</span>
        {reference ? ' and give this reference.' : '.'}
      </p>
      {reference && (
        <>
          <p className="text-[12px] font-mono text-accent break-all select-all mb-3">{reference}</p>
          <a href={supportMail(reference)} className="text-[13px] text-accent underline">Write to support</a>
        </>
      )}
    </>
  )
}
