import React, { useEffect, useMemo, useState } from 'react';

const COMMON_DOMAINS = [
  '@gmail.com',
  '@hotmail.com',
  '@outlook.com',
  '@yahoo.com',
  '@icloud.com',
] as const;

interface QuickEmailInputProps {
  value: string;
  onChange: (fullEmail: string) => void;
  required?: boolean;
  label?: string;
}

export const QuickEmailInput: React.FC<QuickEmailInputProps> = ({
  value,
  onChange,
  required = false,
  label = 'Correo electrónico',
}) => {
  const parsed = useMemo(() => {
    const clean = (value || '').trim().toLowerCase();
    if (!clean.includes('@')) {
      return { localPart: clean, domain: '@gmail.com', customDomain: '' };
    }
    const [local, rest] = clean.split('@');
    const candidate = `@${rest}`;
    if ((COMMON_DOMAINS as readonly string[]).includes(candidate)) {
      return { localPart: local, domain: candidate, customDomain: '' };
    }
    return { localPart: local, domain: 'custom', customDomain: candidate };
  }, [value]);

  const [localPart, setLocalPart] = useState(parsed.localPart);
  const [domain, setDomain] = useState<string>(parsed.domain);
  const [customDomain, setCustomDomain] = useState(parsed.customDomain);

  useEffect(() => {
    setLocalPart(parsed.localPart);
    setDomain(parsed.domain);
    setCustomDomain(parsed.customDomain);
  }, [parsed.localPart, parsed.domain, parsed.customDomain]);

  const emitEmail = (nextLocal: string, nextDomain: string, nextCustom: string) => {
    const cleanLocal = nextLocal.replace(/\s+/g, '').toLowerCase();
    if (!cleanLocal) {
      onChange('');
      return;
    }
    const activeDomain =
      nextDomain === 'custom'
        ? nextCustom.trim().toLowerCase().startsWith('@')
          ? nextCustom.trim().toLowerCase()
          : `@${nextCustom.trim().toLowerCase()}`
        : nextDomain;

    onChange(activeDomain === '@' ? cleanLocal : `${cleanLocal}${activeDomain}`);
  };

  const handleLocalChange = (raw: string) => {
    if (raw.includes('@')) {
      const [beforeAt, afterAt] = raw.split('@');
      const cleanBefore = beforeAt.replace(/\s+/g, '').toLowerCase();
      const candidateDomain = afterAt ? `@${afterAt.replace(/\s+/g, '').toLowerCase()}` : '@gmail.com';

      setLocalPart(cleanBefore);
      if ((COMMON_DOMAINS as readonly string[]).includes(candidateDomain)) {
        setDomain(candidateDomain);
        setCustomDomain('');
        emitEmail(cleanBefore, candidateDomain, '');
      } else if (afterAt) {
        setDomain('custom');
        setCustomDomain(candidateDomain);
        emitEmail(cleanBefore, 'custom', candidateDomain);
      } else {
        emitEmail(cleanBefore, domain, customDomain);
      }
      return;
    }

    const cleanLocal = raw.replace(/\s+/g, '').toLowerCase();
    setLocalPart(cleanLocal);
    emitEmail(cleanLocal, domain, customDomain);
  };

  const handleDomainChange = (nextDomain: string) => {
    setDomain(nextDomain);
    emitEmail(localPart, nextDomain, customDomain);
  };

  const handleCustomDomainChange = (raw: string) => {
    const normalized = raw.replace(/\s+/g, '').toLowerCase();
    const withAt = normalized && !normalized.startsWith('@') ? `@${normalized}` : normalized;
    setCustomDomain(withAt);
    emitEmail(localPart, 'custom', withAt);
  };

  return (
    <div className="space-y-1">
      <label className="block text-sm font-medium text-slate-700">
        {label} {required && <span className="text-red-500">*</span>}
      </label>

      <div className="flex items-stretch rounded-lg border border-slate-300 bg-white focus-within:border-emerald-600 focus-within:ring-1 focus-within:ring-emerald-600 overflow-hidden">
        <input
          type="text"
          inputMode="email"
          autoComplete="off"
          placeholder="usuario (sin @)"
          value={localPart}
          required={required}
          onChange={(e) => handleLocalChange(e.target.value)}
          className="w-full min-w-0 px-3 py-2 text-sm text-slate-900 outline-none"
        />

        <select
          aria-label="Dominio de correo"
          value={domain}
          onChange={(e) => handleDomainChange(e.target.value)}
          className="border-l border-slate-300 bg-slate-50 px-2.5 py-2 text-sm font-medium text-slate-700 outline-none"
        >
          {COMMON_DOMAINS.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
          <option value="custom">Otro...</option>
        </select>
      </div>

      {domain === 'custom' && (
        <input
          type="text"
          placeholder="@empresa.com"
          value={customDomain}
          onChange={(e) => handleCustomDomainChange(e.target.value)}
          className="mt-1.5 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm outline-none focus:border-emerald-600"
        />
      )}
    </div>
  );
};
