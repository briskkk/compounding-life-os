'use client'

// 注册页：创建账号；带邀请码时自动加入对应家庭
import { useState, type FormEvent } from 'react'
import { AuthModeTabs } from '@/components/layout/auth-mode-tabs'

export default function RegisterPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [inviteCode, setInviteCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setPending(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, inviteCode: inviteCode || undefined }),
      })
      const data = (await res.json()) as { ok: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setError(data.error ?? '注册失败，请重试')
        return
      }
      window.location.assign('/')
    } catch {
      setError('网络错误，请重试')
    } finally {
      setPending(false)
    }
  }

  return (
    <div className="auth-card-body">
      <AuthModeTabs active="register" />

      <div className="auth-heading">
        <h1 className="auth-title">注册</h1>
      </div>

      <form onSubmit={submit} className="auth-form" noValidate>
        <div className="auth-field-group">
          <label htmlFor="register-email" className="auth-label">邮箱</label>
          <input
            id="register-email"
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
          <label htmlFor="register-password" className="auth-label">密码（至少 8 位）</label>
          <div className="auth-password-wrap">
            <input
              id="register-password"
              type={showPassword ? 'text' : 'password'}
              required
              autoComplete="new-password"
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

        <div className="auth-field-group">
          <label htmlFor="register-invite" className="auth-label">邀请码（可选）</label>
          <input
            id="register-invite"
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
            placeholder="有家庭邀请码可直接加入"
            className="auth-input num"
          />
        </div>

        {error && (
          <div role="alert" className="auth-alert">
            <span className="auth-alert-dot" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        <div className="auth-actions">
          <button type="submit" disabled={pending} className="auth-submit">
            {pending ? '注册中…' : '注册'}
          </button>
        </div>
      </form>
    </div>
  )
}
