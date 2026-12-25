import { useEffect, useRef, type ReactNode } from 'react';
import type { Hex } from 'viem';
import type { Problem } from '../chain/errors';
import { addressUrl, txUrl } from '../chain/config';
import { isEmpty } from '../chain/netroom';
import { money, shortAddress } from '../lib/money';

/** An encrypted amount. Shows the start of the real ciphertext handle, like a block explorer would. */
export function Sealed({ handle, title, wide }: { handle?: Hex; title?: string; wide?: boolean }) {
  if (handle && isEmpty(handle)) return <span className="sealed empty">not entered</span>;
  const text = handle ? `${handle.slice(2, wide ? 18 : 10)}` : 'sealed';
  return (
    <span className="sealed" title={title ?? 'Encrypted. You are not one of the people who can read it.'}>
      <span className="visually-hidden">Encrypted amount </span>
      {text}
    </span>
  );
}

export function Amount({ value, tone, fresh }: { value: bigint; tone?: 'in' | 'out'; fresh?: boolean }) {
  return <span className={`amount${tone ? ` ${tone}` : ''}${fresh ? ' revealed' : ''}`}>{money(value)}</span>;
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function Busy({ busy, children, label }: { busy: boolean; children: ReactNode; label?: string }) {
  return busy ? (
    <>
      <Spinner />
      {label ?? 'Working…'}
    </>
  ) : (
    <>{children}</>
  );
}

export function ProblemNote({ problem, onRetry }: { problem?: Problem; onRetry?: () => void }) {
  if (!problem) return null;
  return (
    <div className={`notice ${problem.relayer ? 'wait' : problem.cancelled ? '' : 'bad'}`} role="alert">
      <strong>{problem.title}</strong>
      {problem.detail && <span className="muted">{problem.detail}</span>}
      {onRetry && (
        <span>
          <button className="link-button" onClick={onRetry}>
            Try again
          </button>
        </span>
      )}
    </div>
  );
}

export function TxLink({ hash, children }: { hash: string; children?: ReactNode }) {
  const url = txUrl(hash);
  const text = children ?? <span className="mono tiny">{`${hash.slice(0, 8)}…`}</span>;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {text}
    </a>
  ) : (
    <span title={hash}>{text}</span>
  );
}

export function AddressLink({ address, children }: { address: string; children?: ReactNode }) {
  const url = addressUrl(address);
  const text = children ?? <span className="mono tiny">{shortAddress(address)}</span>;
  return url ? (
    <a href={url} target="_blank" rel="noreferrer" title={address}>
      {text}
    </a>
  ) : (
    <span title={address}>{text}</span>
  );
}

export function Segments<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Modal({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog ref={ref} onClose={onClose} aria-label={title} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="stack">
        <h3>{title}</h3>
        {children}
        <button className="link-button" onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
}
