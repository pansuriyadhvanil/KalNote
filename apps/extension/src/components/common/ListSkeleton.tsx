import { Skeleton } from '@/components/ui/skeleton';

/** Mirrors the Notes layout (chips, a page group, two-line rows) so the first
 *  paint has the same shape as the loaded view. */
export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className='space-y-2 p-3' aria-busy='true' aria-label='Loading'>
      <div className='flex gap-1.5'>
        {[40, 64, 56, 44].map((w, i) => (
          <Skeleton key={i} className='h-7 rounded-md' style={{ width: w }} />
        ))}
      </div>
      <div className='overflow-hidden rounded-lg border'>
        <div className='bg-muted flex items-center gap-2 border-b px-2.5 py-2'>
          <Skeleton className='size-4 rounded-[4px]' />
          <Skeleton className='h-3 w-40' />
        </div>
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className='flex items-start gap-2.5 border-b px-2.5 py-2.5 last:border-0'>
            <Skeleton className='mt-0.5 size-4 rounded-[4px]' />
            <Skeleton className='size-10 shrink-0 rounded-md' />
            <div className='flex-1 space-y-1.5'>
              <Skeleton className='h-3 w-3/4' />
              <Skeleton className='h-3 w-1/2' />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
