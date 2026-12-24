'use client';
// Why a case that passed before fails now: what is another one since then, by whom and when, each with a link to that change.
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { fmtTime } from '@/components/pipeline/ui';
import { causeText, causeTitle, changeHref, changeText, earlierText, type CaseCause as Cause } from '@/lib/case-cause';
import { linkCls } from './step-link';

type Label = (p: string) => string;
export function CauseView({ cause, label }: { cause: Cause; label?: Label }) {
  return (
    <section>
      <h3 className="m-0 mb-1 text-[14px] font-semibold text-[#161616] break-words">{causeTitle(cause, fmtTime)}</h3>
      {cause.items.length > 0 && <ul className="m-0 p-0 list-none">{cause.items.map((x, i) => (
        <li key={i} className="py-2 border-t border-[#e0e0e0] break-words text-[14px] text-[#161616]">{causeText(x, label)}
          {x.change && <div className="text-[13px] text-[#525252]"><Link href={changeHref(x.change)} className={linkCls}>{changeText(x.change, fmtTime)}</Link>{earlierText(x.change) && ` · ${earlierText(x.change)}`}</div>}
          {x.startsAt && <div className="text-[13px] text-[#525252]">Started {fmtTime(x.startsAt)}</div>}
        </li>))}</ul>}
      {cause.more > 0 && <div className="text-[13px] text-[#525252]">and {cause.more} more</div>}
    </section>
  );
}

/** Nothing for a case that passes, never passed, or holds a decision this person may not read. */
export function CaseCause({ c, label }: { c: any; label?: Label }) {
  const fails = (c.lastStatus === 'FAIL' || c.lastStatus === 'ERROR') && !c.inputHidden && !!c.projectId;
  const { data } = useQuery({ queryKey: ['case-cause', c.id, c.lastResult?.at], queryFn: () => api.get<{ cause: Cause | null }>(`/platform/tests/${c.id}/cause`), enabled: fails });
  return fails && data?.cause ? <CauseView cause={data.cause} label={label} /> : null;
}
