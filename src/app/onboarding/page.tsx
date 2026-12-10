'use client'

// 引导页：已登录但未加入任何家庭 —— 凭邀请码加入家庭，或创建新家庭
import { useState, type FormEvent } from 'react'
import { useRouter } from 'next/navigation'
import { cx } from '@/lib/format'

export default function OnboardingPage() {
  const router = useRouter()
  const [code, setCode] = useState('')
  const [familyName, setFamilyName] = useState('')
  const [pending, setPending] = useState<'join' | 'create' | null>(null)
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null)

  async function joinFamily(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending('join')
    setNotice(null)
    try {
      const res = await fetch('/api/family/join', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
      })
      const data = (await res.json()) as { ok: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error ?? '加入失败，请重试' })
        return
      }
      window.location.assign('/')
    } catch {
      setNotice({ ok: false, text: '网络错误，请重试' })
    } finally {
      setPending(null)
    }
  }

  async function createFamily(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setPending('create')
    setNotice(null)
    try {
      const res = await fetch('/api/family', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: familyName }),
      })
      const data = (await res.json()) as { ok: boolean; error?: string }
      if (!res.ok || !data.ok) {
        setNotice({ ok: false, text: data.error ?? '创建失败，请重试' })
        return
      }
      window.location.assign('/')
    } catch {
      setNotice({ ok: false, text: '网络错误，请重试' })
    } finally {
      setPending(null)
    }
  }

  async function logout() {
    await fetch('/api/auth/logout', { method: 'POST' })
    router.push('/login')
  }

  return (
    <div className="auth-card-body">
      <div className="auth-heading">
        <h1 className="auth-title">加入你的家庭</h1>
        <p className="auth-subtitle">凭邀请码加入家庭，或创建自己的家庭</p>
      </div>

      <form onSubmit={joinFamily} className="auth-form" noValidate>
        <div className="auth-field-group">
          <label htmlFor="onboarding-code" className="auth-label">邀请码</label>
          <input
            id="onboarding-code"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            placeholder="8 位邀请码"
            className="auth-input num"
          />
        </div>
        <button type="submit" disabled={pending != null} className="auth-submit">
          {pending === 'join' ? '加入中…' : '加入家庭'}
        </button>
      </form>

      <div className="auth-divider">
        <span />
        <span>或者</span>
        <span />
      </div>

      <form onSubmit={createFamily} className="auth-form" noValidate>
        <div className="auth-field-group">
          <label htmlFor="onboarding-family" className="auth-label">家庭名称</label>
          <input
            id="onboarding-family"
            value={familyName}
            maxLength={30}
            onChange={(e) => setFamilyName(e.target.value)}
            placeholder="如：我的家庭空间"
            className="auth-input"
          />
        </div>
        <button type="submit" disabled={pending != null} className="auth-submit">
          {pending === 'create' ? '创建中…' : '创建家庭（你将成为 OWNER）'}
        </button>
      </form>

      {notice && (
        <div role="alert" className={cx('auth-alert', notice.ok && 'is-ok')}>
          <span className="auth-alert-dot" aria-hidden="true" />
          <span>{notice.text}</span>
        </div>
      )}

      <button type="button" onClick={logout} className="auth-ghost">
        切换账号（登出）
      </button>
    </div>
  )
}
