'use client'

// 登录页：POST /api/auth/login，成功设置会话后进入应用
import { useState, type FormEvent } from 'react'
import { AuthModeTabs } from '@/components/layout/auth-mode-tabs'

export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      })
      const data = (await res.json()) as { ok: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setError(data.error ?? '登录失败，请重试')
        return
      }
      // 硬导航：登录后会话状态全局变化，避免 SPA 缓存残留旧会话视图
      window.location.assign('/')
    } catch {
      setError('网络错误，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="auth-card-body">
      <AuthModeTabs active="login" />

      <div className="auth-heading">
        <h1 className="auth-title">登录</h1>
      </div>

      <form onSubmit={submit} className="auth-form" noValidate>
        <div className="auth-field-group">
          <label htmlFor="login-email" className="auth-label">邮箱</label>
          <input
            id="login-email"
            type="email"
            required
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="auth-input"
            placeholder="you@example.com"
          />
        </div>

        <div className="auth-field-group">
          <label htmlFor="login-password" className="auth-label">密码</label>
          <div className="auth-password-wrap">
            <input
              id="login-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="auth-input auth-input-password"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              className="auth-password-toggle"
              aria-pressed={showPassword}
              title={showPassword ? '隐藏明文' : '显示明文'}
            >
              {showPassword ? '隐藏' : '显示'}
            </button>
          </div>
        </div>

        {error && (
          <div role="alert" className="auth-alert">
            <span className="auth-alert-dot" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="auth-actions">
          <button type="submit" disabled={pending} className="auth-submit">
            {pending ? '登录中…' : '登录'}
          </button>
        </div>
      </form>

      <details className="auth-cli">
        <summary className="auth-cli-summary">
          <span>首次部署或重置密码</span>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
            <path d="M3 4.5L6 7.5L9 4.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </summary>
        <div className="auth-cli-list">
          <div className="auth-cli-row">
            <span>创建初始账号</span>
            <code className="auth-cli-code">npm run db:init</code>
          </div>
          <div className="auth-cli-row">
            <span>重置已有密码</span>
            <code className="auth-cli-code">npm run auth:set-password</code>
          </div>
        </div>
      </details>
    </div>
  )
}
