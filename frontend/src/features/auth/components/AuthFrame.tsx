import type { ReactNode } from 'react'
import { ArrowUpRight, Check, CircleCheck, Ellipsis } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import Brand from './Brand'

export default function AuthFrame({ children, mode = 'login' }: { children: ReactNode; mode?: 'login' | 'register' | 'reset' | 'setup' }) {
  const { state } = useLocation()
  const accountLink = mode === 'register' || mode === 'setup' ? { text: 'Already have an account?', label: 'Sign in', to: '/login' } : { text: 'New to Workday?', label: 'Create an account', to: '/register' }
  return (
    <main className={`auth-frame ${mode === 'login' ? 'auth-frame-login' : ''} ${mode === 'reset' || mode === 'setup' ? 'auth-frame-reset' : ''}`}>
      <section className="auth-story">
        <Brand />
        <div className="story-copy">
          <span className="eyebrow"><span className="eyebrow-dot" /> YOUR TEAM, IN SYNC</span>
          <p className="story-title">Make work<br /><span>flow together.</span></p>
          <p>Bring projects, people, and plans into one clear place. More focus for your team, less busywork for everyone.</p>
          <div className="story-points">
            <div><CircleCheck size={17} /><span>One connected workspace</span></div>
            <div><CircleCheck size={17} /><span>Clear progress, from start to done</span></div>
            <div><CircleCheck size={17} /><span>Built for teams that move fast</span></div>
          </div>
        </div>
        <div className="story-art" aria-hidden="true">
          <div className="art-window"><div className="art-top"><span /><span /><span /><b>Product launch</b><i><Ellipsis size={16} /></i></div><div className="art-line"><span className="art-check"><Check size={12}/></span><span>Finalize landing page</span><i className="avatar avatar-violet">AM</i><span className="art-date">Today</span></div><div className="art-line"><span className="art-check"><Check size={12}/></span><span>Review launch brief</span><i className="avatar avatar-orange">JL</i><span className="art-date">Nov 28</span></div><div className="art-line"><span className="art-empty"/><span>Share with the team</span><i className="avatar avatar-blue">SK</i><span className="art-date">Dec 02</span></div><div className="art-progress"><span>Launch readiness</span><b>72%</b><div><i/></div></div></div>
          <div className="art-float"><span className="float-icon"><Check size={14}/></span><span><b>Nice work!</b><small>Task completed</small></span><ArrowUpRight size={16}/></div>
          <div className="art-glow"/>
        </div>
        <footer className="story-footer"><span>© {new Date().getFullYear()} Workday</span><span>Work, made clearer.</span></footer>
      </section>
      <section className="auth-panel">
        <header className="auth-panel-header">
          <div className="auth-mobile-brand"><Brand /></div>
          {mode !== "login" && <div className="auth-panel-top"><span>{accountLink.text}</span><Link to={accountLink.to} state={state}>{accountLink.label} <ArrowUpRight size={14} aria-hidden="true" /></Link></div>}
        </header>
        <div className="auth-card-wrap">{children}</div>
        {mode === "login" && <p className="auth-support">Joining an existing workspace? <Link to="/account-setup">Set up your account</Link></p>}
      </section>
    </main>
  )
}
