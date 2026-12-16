'use client'

import { useEffect, useState } from 'react'
import { AlertCircle, Check, LayoutGrid, Loader2, Mail, Save } from 'lucide-react'
import { cn } from '@/lib/utils'
import {
  CHECKBOX,
  FIELD_ERROR,
  FIELD_HINT,
  FIELD_INPUT,
  FIELD_INPUT_INVALID,
  FIELD_LABEL,
  SAVE_ACTION,
  SECONDARY_ACTION,
  SECTION_CARD,
  SECTION_TITLE,
} from '@/components/ui/page-shell'
import { CmsUser } from '@/lib/supabase'
import { Client } from '@/types/clients'
import { TOGGLEABLE_MODULES, MODULES, MODULE_MIN_ROLES, type ModuleId } from '@/lib/modules'
import { CMS_PASSWORD_MIN_LENGTH } from '@/lib/roles'

const MODULE_LABELS: Record<string, string> = {
  [MODULES.EVENTS]: 'Events',
  [MODULES.PLACES]: 'Places',
  [MODULES.FINANCE]: 'Financeiro',
  [MODULES.CREATOR_ACTIVATION]: 'Ativação de criadores',
}

interface UserFormAdminProps {
  user?: CmsUser
  onSubmit?: (user: CmsUser) => void
  onCancel?: () => void
  isLoading?: boolean
}

export function UserFormAdmin({ user, onSubmit, onCancel, isLoading = false }: UserFormAdminProps) {
  const [formData, setFormData] = useState({
    email: user?.email || '',
    full_name: user?.full_name || '',
    password: '', // Only for new users: an existing one gets the password link (#969)
    role: user?.role || 'viewer',
    is_active: user?.is_active ?? true,
    client_id: user?.client_id || '',
    enabled_modules: (user?.enabled_modules || []) as string[]
  })

  /**
   * Os módulos que a role escolhida ALCANÇA. `MODULE_MIN_ROLES` é o mesmo piso que
   * `isModuleEnabled` aplica no middleware e nas API routes: a tela não oferece o que o portão
   * vai recusar, e o PATCH não recebe o que a tela não ofereceu.
   *
   * A segunda metade importa tanto quanto a primeira. Um `client` que já tenha `finance` gravado
   * de antes desta regra continuaria mandando o valor no payload — e o admin tomaria 400 ao
   * editar o nome dele, sem checkbox nenhuma para desmarcar. Filtrando no envio, o primeiro save
   * limpa o entitlement órfão em vez de travar a tela.
   */
  const reachableModules: ModuleId[] = TOGGLEABLE_MODULES.filter((mod) => {
    if (formData.role === 'admin') return true
    const minRoles: readonly string[] | undefined = MODULE_MIN_ROLES[mod]
    return !minRoles || minRoles.includes(formData.role)
  })

  const [clients, setClients] = useState<Client[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [showSuccess, setShowSuccess] = useState(false)
  const [loadingClients, setLoadingClients] = useState(false)
  const [passwordLink, setPasswordLink] = useState<
    { state: 'idle' | 'sending' } | { state: 'sent'; email: string } | { state: 'error'; message: string }
  >({ state: 'idle' })

  /**
   * The admin never types someone else's password (#969): the route e-mails the set-password
   * link to the address on the row, and only its owner can use it.
   */
  const sendPasswordLink = async () => {
    if (!user) return
    setPasswordLink({ state: 'sending' })
    try {
      const response = await fetch(`/api/admin/users/${user.id}/password-link`, { method: 'POST' })
      const body = await response.json().catch(() => null)
      if (!response.ok) {
        setPasswordLink({ state: 'error', message: body?.error || `HTTP ${response.status}` })
        return
      }
      setPasswordLink({ state: 'sent', email: body?.email || user.email })
    } catch {
      setPasswordLink({ state: 'error', message: 'Network error' })
    }
  }

  useEffect(() => {
    // Load clients if role is client
    if (formData.role === 'client') {
      fetchClients()
    }
  }, [formData.role])

  const fetchClients = async () => {
    try {
      setLoadingClients(true)
      const response = await fetch('/api/admin/clients?status=approved&limit=100')
      if (response.ok) {
        const data = await response.json()
        setClients(data.clients || [])
      }
    } catch (err) {
      console.error('Failed to load clients:', err)
    } finally {
      setLoadingClients(false)
    }
  }

  const validateForm = () => {
    const newErrors: Record<string, string> = {}

    if (!formData.email.trim()) newErrors.email = 'Email is required'
    if (formData.email && !formData.email.includes('@')) newErrors.email = 'Invalid email format'
    if (!formData.full_name.trim()) newErrors.full_name = 'Full name is required'

    // If creating new user, password is required
    if (!user && !formData.password) newErrors.password = 'Password is required for new users'
    if (formData.password && formData.password.length < CMS_PASSWORD_MIN_LENGTH) {
      newErrors.password = `Password must be at least ${CMS_PASSWORD_MIN_LENGTH} characters`
    }

    // If role is client, client_id is required
    if (formData.role === 'client' && !formData.client_id) {
      newErrors.client_id = 'Client is required for client role'
    }

    setErrors(newErrors)
    return Object.keys(newErrors).length === 0
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!validateForm()) return

    try {
      const endpoint = user
        ? `/api/admin/users/${user.id}`
        : '/api/admin/users'

      const method = user ? 'PATCH' : 'POST'

      // Prepare payload - don't send immutable fields if updating
      // The e-mail is fixed after creation (#969): changing it is inviting the new address.
      const payload = user ? {
        full_name: formData.full_name,
        is_active: formData.is_active,
        enabled_modules: formData.enabled_modules.filter((mod) =>
          (reachableModules as string[]).includes(mod)
        ),
      } : formData

      const response = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      })

      if (!response.ok) {
        const error = await response.json()
        setErrors({ submit: error.error || 'Failed to save user' })
        return
      }

      const data = await response.json()
      setShowSuccess(true)
      setTimeout(() => {
        onSubmit?.(data.user)
        setShowSuccess(false)
      }, 1500)
    } catch {
      setErrors({ submit: 'An error occurred' })
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
    const { name, value } = e.target
    const checked = (e.target as any).checked

    setFormData(prev => ({
      ...prev,
      [name]: name === 'is_active' ? checked : value
    }))

    // Clear error for this field
    if (errors[name]) {
      setErrors(prev => ({ ...prev, [name]: '' }))
    }
  }

  const toggleModule = (mod: string) => {
    setFormData(prev => {
      const has = prev.enabled_modules.includes(mod)
      return {
        ...prev,
        enabled_modules: has
          ? prev.enabled_modules.filter(m => m !== mod)
          : [...prev.enabled_modules, mod],
      }
    })
  }

  /** A field of the record: the pattern classes, and the invalid look added with `cn`. */
  const fieldClass = (name: string) =>
    cn(FIELD_INPUT, 'disabled:cursor-not-allowed disabled:opacity-60', errors[name] && FIELD_INPUT_INVALID)
  const errorProps = (name: string) =>
    errors[name] ? { 'aria-invalid': true, 'aria-describedby': `cms-user-${name}-error` } : {}
  const fieldError = (name: string) =>
    errors[name] ? <p id={`cms-user-${name}-error`} className={FIELD_ERROR}>{errors[name]}</p> : null

  return (
    // The body scrolls and the footer stays (padrao-paginas-cms section 2, Corpo and Salvar).
    <form onSubmit={handleSubmit} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex-1 overflow-y-auto p-4 lg:p-8">
        <div className="space-y-6">
          {errors.submit && (
            <div role="alert" className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-xl text-red-700 dark:text-red-400 text-sm">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              {errors.submit}
            </div>
          )}

          <section className={SECTION_CARD}>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              <div>
                <label htmlFor="cms-user-email" className={FIELD_LABEL}>Email *</label>
                <input
                  id="cms-user-email"
                  type="email"
                  name="email"
                  value={formData.email}
                  onChange={handleChange}
                  className={fieldClass('email')}
                  disabled={isLoading || !!user}
                  readOnly={!!user}
                  {...errorProps('email')}
                />
                {fieldError('email')}
              </div>

              <div>
                <label htmlFor="cms-user-full_name" className={FIELD_LABEL}>Full Name *</label>
                <input
                  id="cms-user-full_name"
                  type="text"
                  name="full_name"
                  value={formData.full_name}
                  onChange={handleChange}
                  className={fieldClass('full_name')}
                  disabled={isLoading}
                  {...errorProps('full_name')}
                />
                {fieldError('full_name')}
              </div>

              {/* Password: typed only on creation; an existing user gets the link */}
              {user ? (
                <div>
                  <span className={FIELD_LABEL}>Password</span>
                  <button
                    type="button"
                    onClick={sendPasswordLink}
                    disabled={isLoading || passwordLink.state === 'sending'}
                    className={cn(SECONDARY_ACTION, 'inline-flex items-center gap-2 disabled:cursor-not-allowed disabled:opacity-50')}
                  >
                    <Mail className="h-4 w-4" aria-hidden="true" />
                    {passwordLink.state === 'sending' ? 'Enviando...' : 'Enviar link para definir senha'}
                  </button>
                  <div aria-live="polite">
                    {passwordLink.state === 'sent' && (
                      <p className="mt-1 ml-1 text-xs text-green-700 dark:text-green-400">Link enviado para {passwordLink.email}</p>
                    )}
                    {passwordLink.state === 'error' && <p className={FIELD_ERROR}>{passwordLink.message}</p>}
                  </div>
                </div>
              ) : (
                <div>
                  <label htmlFor="cms-user-password" className={FIELD_LABEL}>Password *</label>
                  <input
                    id="cms-user-password"
                    type="password"
                    name="password"
                    value={formData.password}
                    onChange={handleChange}
                    placeholder={`At least ${CMS_PASSWORD_MIN_LENGTH} characters`}
                    className={fieldClass('password')}
                    disabled={isLoading}
                    {...errorProps('password')}
                  />
                  {fieldError('password')}
                </div>
              )}

              <div>
                <label htmlFor="cms-user-role" className={FIELD_LABEL}>Role {user && '(immutable)'}</label>
                <select
                  id="cms-user-role"
                  name="role"
                  value={formData.role}
                  onChange={handleChange}
                  className={fieldClass('role')}
                  disabled={isLoading || !!user}
                >
                  <option value="admin">Admin</option>
                  <option value="client">Client</option>
                  <option value="editor">Editor</option>
                  <option value="viewer">Viewer</option>
                </select>
              </div>

              {/* Client (only if role is client) */}
              {formData.role === 'client' && (
                <div>
                  <label htmlFor="cms-user-client_id" className={FIELD_LABEL}>Client {user && '(immutable)'}</label>
                  <select
                    id="cms-user-client_id"
                    name="client_id"
                    value={formData.client_id}
                    onChange={handleChange}
                    className={fieldClass('client_id')}
                    disabled={isLoading || !!user || loadingClients}
                    {...errorProps('client_id')}
                  >
                    <option value="">Select a client...</option>
                    {clients.map(client => (
                      <option key={client.id} value={client.id}>
                        {client.name}
                      </option>
                    ))}
                  </select>
                  {fieldError('client_id')}
                </div>
              )}

              <div className="flex items-end pb-3">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    name="is_active"
                    checked={formData.is_active}
                    onChange={handleChange}
                    className={CHECKBOX}
                    disabled={isLoading}
                  />
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">Active User</span>
                </label>
              </div>
            </div>
          </section>

          {/* Modules (per-user entitlements). Admins have all modules automatically. */}
          <section className={SECTION_CARD} aria-labelledby="cms-user-modules">
            <h2 id="cms-user-modules" className={SECTION_TITLE}>
              <LayoutGrid className="h-4 w-4 text-tuggi-blue" aria-hidden="true" />
              Modules
            </h2>
            <p className={cn(FIELD_HINT, 'mb-4')}>
              Enable CMS sections for this user. Admins have access to all modules automatically.
            </p>
            <div className="flex flex-wrap gap-6">
              {reachableModules.map((mod) => (
                <label key={mod} className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={formData.role === 'admin' || formData.enabled_modules.includes(mod)}
                    onChange={() => toggleModule(mod)}
                    className={CHECKBOX}
                    disabled={isLoading || formData.role === 'admin'}
                  />
                  <span className="text-sm font-medium text-gray-700 dark:text-gray-200">{MODULE_LABELS[mod] || mod}</span>
                </label>
              ))}
            </div>
          </section>
        </div>
      </div>

      {/* The footer of the record: the state of the save on the left, Cancel and Save on the right. */}
      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-100 dark:border-gray-800 px-4 py-4 lg:px-8 lg:py-5">
        <div aria-live="polite" className="min-w-0 text-sm">
          {showSuccess ? (
            <span className="inline-flex items-center gap-2 text-green-700 dark:text-green-400">
              <Check className="h-4 w-4" aria-hidden="true" />
              Saved successfully!
            </span>
          ) : errors.submit ? (
            <span className="text-red-700 dark:text-red-400">{errors.submit}</span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {onCancel && (
            <button type="button" onClick={onCancel} disabled={isLoading} className={cn(SECONDARY_ACTION, 'disabled:opacity-50')}>
              Cancel
            </button>
          )}
          <button type="submit" disabled={isLoading} className={SAVE_ACTION}>
            {isLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            {isLoading ? 'Saving...' : user ? 'Update User' : 'Create User'}
          </button>
        </div>
      </footer>
    </form>
  )
}
