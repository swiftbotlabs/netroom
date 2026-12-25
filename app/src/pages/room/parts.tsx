import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Spinner, TxLink } from '../../ui/bits';
import type { LogLine } from './useSteps';
import type { stateWords } from './words';

export function Step({ title, state, n, children }: { title: string; state: 'done' | 'now' | 'later'; n: number; children?: ReactNode }) {
  return (
    <li data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
      <span className="rail">
        <span className="mark">{state === 'done' ? '✓' : n}</span>
      </span>
      <div className="what">
        <h3>{title}</h3>
        {children}
      </div>
    </li>
  );
}

export function Log({ lines }: { lines: LogLine[] }) {
  if (!lines.length) return null;
  return (
    <ul className="log" aria-live="polite">
      {lines.map((line, i) => (
        <li key={i} data-state={line.state}>
          {line.state === 'now' ? <Spinner /> : <span aria-hidden="true">✓</span>}
          <span>{line.text}</span>
          {line.hash ? <TxLink hash={line.hash} /> : <span />}
        </li>
      ))}
    </ul>
  );
}

export function StatePill({ words }: { words: ReturnType<typeof stateWords> }) {
  return <span className={`pill ${words.tone}`}>{words.text}</span>;
}

/** Copies text. If the browser forbids that, it shows the text so that it can be copied by hand. */
export function CopyButton({ text, label, className = 'button plain compact' }: { text: string; label: string; className?: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setState('copied');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setState('idle'), 2_500);
    } catch {
      setState('failed');
    }
  };
  if (state === 'failed') return <input className="copy-by-hand mono" readOnly value={text} aria-label={label} onFocus={(event) => event.target.select()} autoFocus />;
  return (
    <button type="button" className={className} onClick={copy}>
      <span aria-live="polite">{state === 'copied' ? 'Copied' : label}</span>
    </button>
  );
}

export function NotDeployed() {
  return (
    <div className="wrap work">
      <div className="work-head">
        <h1>Not live yet</h1>
        <p>Netroom has not been deployed to BNB Smart Chain testnet yet. The source code and its tests are on GitHub.</p>
      </div>
    </div>
  );
}

export const WINDOWS = [
  { value: '3600', label: '1 hour' },
  { value: '86400', label: '1 day' },
  { value: '259200', label: '3 days' },
  { value: '604800', label: '7 days' },
] as const;
export type Window = (typeof WINDOWS)[number]['value'];
