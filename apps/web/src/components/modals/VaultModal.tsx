import { useCallback, useEffect, useState } from 'react';
import type { AgentRecord, ApprovalGrantRecord, VaultHandleRecord, VaultKind } from '@command-center/shared';
import { Clock, KeyRound, Lock, Plus, ShieldCheck, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api.js';

interface VaultModalProps {
  open: boolean;
  agents: AgentRecord[];
  onClose: () => void;
}

export function VaultModal({ open, agents, onClose }: VaultModalProps) {
  const [handles, setHandles] = useState<VaultHandleRecord[]>([]);
  const [grants, setGrants] = useState<ApprovalGrantRecord[]>([]);
  const [keySource, setKeySource] = useState('');
  const [adding, setAdding] = useState(false);
  const [quickGrantHandle, setQuickGrantHandle] = useState<string | null>(null);
  const [quickGrantAgentId, setQuickGrantAgentId] = useState<string>('');
  const [quickGrantDuration, setQuickGrantDuration] = useState<'24' | '168' | '720' | '2160' | 'forever'>('720');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [handle, setHandle] = useState('');
  const [label, setLabel] = useState('');
  const [kind, setKind] = useState<VaultKind>('login');
  const [domainScope, setDomainScope] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [totpSecret, setTotpSecret] = useState('');
  const [secretValue, setSecretValue] = useState('');
  const [cardholderName, setCardholderName] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [cardExpMonth, setCardExpMonth] = useState('');
  const [cardExpYear, setCardExpYear] = useState('');
  const [cardCvv, setCardCvv] = useState('');
  const [billingZip, setBillingZip] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [addressLine1, setAddressLine1] = useState('');
  const [city, setCity] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [postalCode, setPostalCode] = useState('');
  const [country, setCountry] = useState('');
  const [allowedAgentIds, setAllowedAgentIds] = useState<string[]>([]);

  const loadHandles = useCallback(async () => {
    const [res, gr] = await Promise.all([api.listVaultHandles(), api.listApprovalGrants()]);
    setHandles(res.handles);
    setGrants(gr);
    setKeySource(res.keySource);
  }, []);

  const handleGrantAutoLogin = async (item: VaultHandleRecord) => {
    setError(null);
    if (!item.domainScope) {
      setError(`vault://${item.handle} needs a domainScope before enabling auto-login.`);
      return;
    }
    const agentId = quickGrantAgentId || item.allowedAgentIds[0] || agents[0]?.id || '';
    if (!agentId) {
      setError('Select an authorized agent for auto-login.');
      return;
    }
    const durationHours = quickGrantDuration === 'forever' ? null : Number(quickGrantDuration);
    try {
      await api.createApprovalGrant({
        agentId,
        toolName: 'vault_fill_login',
        vaultHandle: item.handle,
        domainScope: item.domainScope,
        durationHours,
        label: `Auto-login vault://${item.handle} @ ${item.domainScope}`,
      });
      await api.createApprovalGrant({
        agentId,
        toolName: 'browser_vault_fill',
        vaultHandle: item.handle,
        domainScope: item.domainScope,
        durationHours,
        label: `Auto-login vault://${item.handle} @ ${item.domainScope}`,
      });
      if (item.hasTotp) {
        await api.createApprovalGrant({
          agentId,
          toolName: 'vault_fill_totp',
          vaultHandle: item.handle,
          domainScope: item.domainScope,
          durationHours,
          label: `Auto-TOTP vault://${item.handle} @ ${item.domainScope}`,
        });
      }
      setQuickGrantHandle(null);
      await loadHandles();
      setNotice(`Auto-login standing approval enabled for vault://${item.handle} on ${item.domainScope}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleRevokeGrant = async (id: string) => {
    await api.revokeApprovalGrant(id);
    await loadHandles();
  };

  useEffect(() => {
    if (!open) return;
    setError(null);
    setNotice(null);
    void loadHandles();
  }, [open, loadHandles]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api.createVaultEntry({
        handle: handle.trim().toLowerCase(),
        label: label.trim(),
        kind,
        domainScope: domainScope.trim() || null,
        username: username.trim() || undefined,
        password: password || undefined,
        totpSecret: totpSecret.trim() || undefined,
        secretValue: secretValue || undefined,
        cardholderName: cardholderName.trim() || undefined,
        cardNumber: cardNumber.trim() || undefined,
        cardExpMonth: cardExpMonth.trim() || undefined,
        cardExpYear: cardExpYear.trim() || undefined,
        cardCvv: cardCvv.trim() || undefined,
        billingZip: billingZip.trim() || undefined,
        fullName: fullName.trim() || undefined,
        email: email.trim() || undefined,
        phone: phone.trim() || undefined,
        addressLine1: addressLine1.trim() || undefined,
        city: city.trim() || undefined,
        state: stateCode.trim() || undefined,
        postalCode: postalCode.trim() || undefined,
        country: country.trim() || undefined,
        allowedAgentIds,
      });
      setAdding(false);
      setHandle('');
      setLabel('');
      setDomainScope('');
      setUsername('');
      setPassword('');
      setTotpSecret('');
      setSecretValue('');
      setCardholderName('');
      setCardNumber('');
      setCardExpMonth('');
      setCardExpYear('');
      setCardCvv('');
      setBillingZip('');
      setFullName('');
      setEmail('');
      setPhone('');
      setAddressLine1('');
      setCity('');
      setStateCode('');
      setPostalCode('');
      setCountry('');
      setAllowedAgentIds([]);
      await loadHandles();
      setNotice('Secret sealed into encrypted vault.enc (AES-256-GCM).');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (h: string) => {
    await api.deleteVaultEntry(h);
    await loadHandles();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 cc-backdrop-in"
      style={{ backgroundColor: 'var(--backdrop-bg)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Encrypted Local Vault"
        className="w-full max-w-3xl max-h-[88vh] flex flex-col border panel-radius overflow-hidden cc-modal-in"
        style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-default)', boxShadow: 'var(--shadow-modal)' }}
      >
        <div
          className="shrink-0 px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{ backgroundColor: 'var(--bg-surface)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div
              className="w-8 h-8 rounded-lg flex items-center justify-center border shrink-0"
              style={{ backgroundColor: 'var(--bg-panel)', borderColor: 'var(--border-subtle)', color: 'var(--accent-primary)', boxShadow: 'var(--highlight-top)' }}
            >
              <KeyRound className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold tracking-[-0.015em]" style={{ color: 'var(--text-primary)' }}>
                Encrypted Vault
              </h2>
              <p className="text-[12px] truncate" style={{ color: 'var(--text-muted)' }}>
                AES-256-GCM · <code className="font-mono-tech text-[11px]">{keySource || 'loading…'}</code> · Plaintext never enters LLM context
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close vault modal"
            onClick={onClose}
            className="w-7 h-7 rounded-md flex items-center justify-center cursor-pointer cc-hover-surface shrink-0"
            style={{ color: 'var(--text-muted)' }}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3.5 text-xs">
          {error && (
            <div className="p-2 border" style={{ backgroundColor: 'var(--status-danger-bg)', borderColor: 'var(--status-danger)', color: 'var(--status-danger-text)' }}>
              {error}
            </div>
          )}
          {notice && (
            <div className="p-2 border font-mono-tech" style={{ backgroundColor: 'var(--status-success-bg)', borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
              ✓ {notice}
            </div>
          )}

          {!adding ? (
            <>
              {handles.length === 0 ? (
                <div className="p-6 text-center border font-mono-tech text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  Vault is empty. Add logins, API keys, or TOTP seeds to inject securely via handles.
                </div>
              ) : (
                <div className="space-y-2">
                  {handles.map((item) => {
                    const itemGrants = grants.filter((g) => g.vaultHandle === item.handle && !g.revokedAt);
                    const isLoginKind = item.kind === 'login' || item.kind === 'totp';
                    const isCardKind = item.kind === 'card';
                    return (
                    <div key={item.id} className="p-3 border control-radius space-y-2" style={{ backgroundColor: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <Lock className="w-3.5 h-3.5" style={{ color: 'var(--status-success)' }} />
                            <code className="font-mono-tech text-[11px] font-semibold" style={{ color: 'var(--accent-primary)' }}>
                              vault://{item.handle}
                            </code>
                            <span className="font-mono-tech text-[9px] px-1.5 py-0.5 border uppercase" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>
                              {item.kind}
                            </span>
                            {item.domainScope && (
                              <span className="font-mono-tech text-[9px] px-1.5 py-0.5 border" style={{ borderColor: 'var(--status-success-muted)', color: 'var(--status-success)' }}>
                                {item.domainScope}
                              </span>
                            )}
                            {isCardKind && (
                              <span className="font-mono-tech text-[9px] px-1.5 py-0.5 border" style={{ borderColor: 'var(--status-danger)', backgroundColor: 'var(--status-danger-bg)', color: 'var(--status-danger-text)' }}>
                                HARD PAYMENT GATE (MANUAL ONLY)
                              </span>
                            )}
                          </div>
                          <div className="text-[11px]" style={{ color: 'var(--text-secondary)' }}>
                            {item.label}
                            {item.cardLast4 ? ` · ${item.cardBrand ?? 'Card'} •••• ${item.cardLast4}${item.cardExp ? ` (${item.cardExp})` : ''}` : ''}
                            {item.contactSummary ? ` · ${item.contactSummary}` : ''}
                            {item.usernameHint ? ` · user: ${item.usernameHint}` : ''}
                            {item.hasPassword ? ' · [PASS]' : ''}
                            {item.hasTotp ? ' · [TOTP]' : ''}
                            {item.hasSecretValue ? ' · [SECRET]' : ''}
                          </div>
                          <div className="font-mono-tech text-[9.5px]" style={{ color: 'var(--text-muted)' }}>
                            ALLOWED AGENTS:{' '}
                            {item.allowedAgentIds.length > 0
                              ? item.allowedAgentIds.map((id) => agents.find((a) => a.id === id)?.name ?? id).join(', ')
                              : 'NONE (locked)'}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isLoginKind && item.domainScope && (
                            <button
                              type="button"
                              onClick={() => {
                                if (quickGrantHandle === item.handle) {
                                  setQuickGrantHandle(null);
                                } else {
                                  setQuickGrantHandle(item.handle);
                                  setQuickGrantAgentId(item.allowedAgentIds[0] ?? agents[0]?.id ?? '');
                                }
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 border font-mono-tech text-[9.5px] font-semibold cursor-pointer"
                              style={{ borderColor: 'var(--border-default)', color: 'var(--accent-primary)', backgroundColor: 'var(--accent-bg)' }}
                            >
                              <ShieldCheck className="w-3 h-3" />
                              ALLOW AUTO-LOGIN
                            </button>
                          )}
                          <button type="button" onClick={() => void handleDelete(item.handle)} className="p-1 border cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }} title="Delete vault entry">
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      {itemGrants.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          {itemGrants.map((g) => (
                            <span
                              key={g.id}
                              className="inline-flex items-center gap-1.5 px-1.5 py-0.5 border font-mono-tech text-[9.5px]"
                              style={{ borderColor: 'var(--status-success-muted)', backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success)' }}
                            >
                              <Clock className="w-2.5 h-2.5" />
                              <span>
                                {agents.find((a) => a.id === g.agentId)?.name ?? g.agentId} · {g.toolName} ·{' '}
                                {g.expiresAt ? new Date(g.expiresAt).toLocaleDateString() : 'Until revoked'}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleRevokeGrant(g.id)}
                                className="font-bold cursor-pointer hover:underline"
                                style={{ color: 'var(--status-danger-text)' }}
                              >
                                REVOKE
                              </button>
                            </span>
                          ))}
                        </div>
                      )}

                      {isLoginKind && quickGrantHandle === item.handle && (
                        <div className="flex items-center gap-2 flex-wrap pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                          <select
                            aria-label="Auto-login agent"
                            value={quickGrantAgentId}
                            onChange={(e) => setQuickGrantAgentId(e.target.value)}
                            className="px-2 py-1 border outline-none text-[10.5px]"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            {(item.allowedAgentIds.length > 0
                              ? agents.filter((a) => item.allowedAgentIds.includes(a.id))
                              : agents
                            ).map((a) => (
                              <option key={a.id} value={a.id}>{a.name}</option>
                            ))}
                          </select>
                          <select
                            aria-label="Auto-login duration"
                            value={quickGrantDuration}
                            onChange={(e) => setQuickGrantDuration(e.target.value as typeof quickGrantDuration)}
                            className="px-2 py-1 border outline-none font-mono-tech text-[10px]"
                            style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
                          >
                            <option value="24">24 hours</option>
                            <option value="168">7 days</option>
                            <option value="720">30 days</option>
                            <option value="2160">90 days</option>
                            <option value="forever">Until revoked</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => void handleGrantAutoLogin(item)}
                            className="px-2.5 py-1 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer"
                            style={{ borderColor: 'var(--status-success)', backgroundColor: 'var(--status-success-bg)', color: 'var(--status-success)' }}
                          >
                            ENABLE
                          </button>
                        </div>
                      )}
                    </div>
                    );
                  })}
                </div>
              )}

              <button type="button" onClick={() => setAdding(true)} className="w-full py-2 border control-radius flex items-center justify-center gap-1.5 font-mono-tech text-[11px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg)', borderColor: 'var(--border-default)', color: 'var(--accent-primary)' }}>
                <Plus className="w-3.5 h-3.5" /> SEAL NEW SECRET
              </button>
            </>
          ) : (
            <form onSubmit={(e) => void handleSave(e)} className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>HANDLE</span>
                  <input required value={handle} onChange={(e) => setHandle(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="work-portal" />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>LABEL</span>
                  <input required value={label} onChange={(e) => setLabel(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="Work Portal Login" />
                </label>
                <label className="space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>KIND</span>
                  <select value={kind} onChange={(e) => setKind(e.target.value as VaultKind)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}>
                    <option value="login">login</option>
                    <option value="card">card</option>
                    <option value="contact">contact</option>
                    <option value="api_key">api_key</option>
                    <option value="totp">totp</option>
                    <option value="secret">secret</option>
                  </select>
                </label>
              </div>

              <label className="block space-y-1">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>DOMAIN SCOPE (REQUIRED HOSTNAME MATCH FOR BROWSER FILL)</span>
                <input value={domainScope} onChange={(e) => setDomainScope(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} placeholder="example.com (blank = unrestricted)" />
              </label>

              {kind === 'login' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>USERNAME</span>
                    <input value={username} onChange={(e) => setUsername(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>PASSWORD</span>
                    <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>TOTP SEED (BASE32)</span>
                    <input type="password" value={totpSecret} onChange={(e) => setTotpSecret(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                </div>
              ) : kind === 'card' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CARDHOLDER NAME</span>
                    <input value={cardholderName} onChange={(e) => setCardholderName(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CARD NUMBER (ENCRYPTED)</span>
                    <input type="password" value={cardNumber} onChange={(e) => setCardNumber(e.target.value)} placeholder="4242 •••• •••• 4242" className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <div className="grid grid-cols-3 gap-2 sm:col-span-2">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>EXP MM</span>
                      <input value={cardExpMonth} onChange={(e) => setCardExpMonth(e.target.value)} placeholder="12" className="w-full px-2 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>EXP YYYY</span>
                      <input value={cardExpYear} onChange={(e) => setCardExpYear(e.target.value)} placeholder="2028" className="w-full px-2 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CVV</span>
                      <input type="password" value={cardCvv} onChange={(e) => setCardCvv(e.target.value)} placeholder="•••" className="w-full px-2 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                  </div>
                  <label className="space-y-1 sm:col-span-2">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>BILLING POSTAL / ZIP</span>
                    <input value={billingZip} onChange={(e) => setBillingZip(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                </div>
              ) : kind === 'contact' ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>FULL NAME</span>
                    <input value={fullName} onChange={(e) => setFullName(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>EMAIL</span>
                    <input value={email} onChange={(e) => setEmail(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>PHONE</span>
                    <input value={phone} onChange={(e) => setPhone(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ADDRESS LINE 1</span>
                    <input value={addressLine1} onChange={(e) => setAddressLine1(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <label className="space-y-1">
                    <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>CITY</span>
                    <input value={city} onChange={(e) => setCity(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>STATE</span>
                      <input value={stateCode} onChange={(e) => setStateCode(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>ZIP</span>
                      <input value={postalCode} onChange={(e) => setPostalCode(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                    <label className="space-y-1">
                      <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>COUNTRY</span>
                      <input value={country} onChange={(e) => setCountry(e.target.value)} className="w-full px-2 py-1.5 border outline-none" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                    </label>
                  </div>
                </div>
              ) : kind === 'totp' ? (
                <label className="block space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>TOTP SEED (BASE32)</span>
                  <input type="password" value={totpSecret} onChange={(e) => setTotpSecret(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </label>
              ) : (
                <label className="block space-y-1">
                  <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>SECRET VALUE</span>
                  <input type="password" value={secretValue} onChange={(e) => setSecretValue(e.target.value)} className="w-full px-2.5 py-1.5 border outline-none font-mono-tech" style={{ backgroundColor: 'var(--bg-input)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }} />
                </label>
              )}

              <div className="space-y-1.5">
                <span className="font-mono-tech text-[10px]" style={{ color: 'var(--text-muted)' }}>AUTHORIZED AGENTS</span>
                <div className="flex flex-wrap gap-2">
                  {agents.map((a) => {
                    const checked = allowedAgentIds.includes(a.id);
                    return (
                      <label key={a.id} className="inline-flex items-center gap-1.5 px-2 py-1 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: checked ? 'var(--status-success)' : 'var(--border-subtle)', color: checked ? 'var(--status-success)' : 'var(--text-secondary)' }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAllowedAgentIds((prev) =>
                              prev.includes(a.id) ? prev.filter((id) => id !== a.id) : [...prev, a.id],
                            )
                          }
                        />
                        {a.name}
                      </label>
                    );
                  })}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
                <button type="button" onClick={() => setAdding(false)} className="px-3 py-1.5 border font-mono-tech text-[10px] cursor-pointer" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}>CANCEL</button>
                <button type="submit" className="px-4 py-1.5 border control-radius font-mono-tech text-[10px] font-semibold cursor-pointer" style={{ backgroundColor: 'var(--accent-bg-strong)', borderColor: 'var(--border-focus)', color: 'var(--accent-primary)' }}>SEAL SECRET</button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
