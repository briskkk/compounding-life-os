'use client'

import Link, { useLinkStatus } from 'next/link'
import type { ComponentProps } from 'react'
import { cx } from '@/lib/format'

function PendingIndicator() {
  const { pending } = useLinkStatus()
  return (
    <span role="status" className="pointer-events-none absolute right-1 top-1">
      {pending && <>
        <span className="sr-only">正在加载页面</span>
        <span aria-hidden="true" className="block size-2 rounded-full border border-current border-t-transparent motion-safe:animate-spin" />
      </>}
    </span>
  )
}

export function PendingNavLink({ className, children, ...props }: Omit<ComponentProps<typeof Link>, 'prefetch'>) {
  return (
    <Link {...props} prefetch={false} className={cx('relative', className)}>
      {children}
      <PendingIndicator />
    </Link>
  )
}
