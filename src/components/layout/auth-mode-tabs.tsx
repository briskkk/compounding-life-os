import Link from 'next/link'

export function AuthModeTabs({ active }: { active: 'login' | 'register' }) {
  return (
    <nav className="auth-tabs" aria-label="账号入口">
      <Link
        href="/login"
        className={`auth-tab${active === 'login' ? ' is-active' : ''}`}
        aria-current={active === 'login' ? 'page' : undefined}
      >
        登录
      </Link>
      <Link
        href="/register"
        className={`auth-tab${active === 'register' ? ' is-active' : ''}`}
        aria-current={active === 'register' ? 'page' : undefined}
      >
        注册
      </Link>
    </nav>
  )
}
