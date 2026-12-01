import { Eye, EyeOff } from 'lucide-react'
import { useState } from 'react'
import type { InputHTMLAttributes } from 'react'
import type { UseFormRegisterReturn } from 'react-hook-form'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'name'> & { error?: string; label: string; name: string; registration: UseFormRegisterReturn }
export default function PasswordField({ error, label, name, registration, ...inputProps }: Props) {
  const [visible, setVisible] = useState(false)
  return <div className="field"><label htmlFor={name}>{label}</label><div className={`input-shell ${error ? 'input-error' : ''}`}><input id={name} type={visible ? 'text' : 'password'} autoComplete="current-password" {...inputProps} {...registration}/><button className="icon-button" type="button" onClick={() => setVisible((value) => !value)} aria-label={visible ? 'Hide password' : 'Show password'}>{visible ? <EyeOff size={17}/> : <Eye size={17}/>}</button></div>{error && <span className="field-error">{error}</span>}</div>
}
