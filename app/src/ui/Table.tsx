import { useId, useMemo, useSyncExternalStore } from 'react';
import { money } from '../lib/money';

export interface Debt {
  from: number;
  to: number;
  /** Known to the person looking. Undefined means sealed. */
  amount?: bigint;
}

export interface NetFlow {
  /** Positive: the member is paid. Negative: the member pays. Undefined means sealed. */
  amount?: bigint;
}

interface Props {
  names: string[];
  debts: Debt[];
  nets: NetFlow[];
  view: 'debts' | 'net';
  /** Seat of the person looking. */
  you?: number;
  /** Short line under each name. */
  notes?: (string | undefined)[];
  /** What the middle of the table says in the net view. */
  centre?: { big: string; small: string };
  description: string;
}

/** The narrow drawings keep names readable on a phone. Nine or ten seats need a longer table there. */
const WIDE = { w: 700, h: 560, rx: 256, ry: 226, table: [196, 168], centre: 62, letters: 18 };
const NARROW = { w: 440, h: 500, rx: 152, ry: 206, table: [112, 142], centre: 52, letters: 15 };
const LONG = { ...NARROW, h: 650, ry: 283, table: [112, 210] };
type Shape = typeof WIDE;

const phone = typeof window === 'undefined' ? undefined : window.matchMedia('(max-width: 560px)');
const usePhone = () =>
  useSyncExternalStore(
    (listener) => {
      phone?.addEventListener('change', listener);
      return () => phone?.removeEventListener('change', listener);
    },
    () => phone?.matches ?? false,
  );

interface Point {
  x: number;
  y: number;
}

const chipWidth = (name: string) => Math.max(104, name.length * 8.6 + 30);
const CHIP_H = 50;

function seatPositions(n: number, shape: Shape): Point[] {
  return Array.from({ length: n }, (_, i) => {
    // Seat 0 sits at the bottom, nearest to the person looking.
    const angle = Math.PI / 2 + (i * 2 * Math.PI) / n;
    return { x: shape.w / 2 + Math.cos(angle) * shape.rx, y: shape.h / 2 + Math.sin(angle) * shape.ry };
  });
}

/** Point where the segment from `inside` (the chip's centre) to `outside` leaves the chip. */
function edgeOfChip(inside: Point, outside: Point, width: number, margin: number): Point {
  const dx = outside.x - inside.x;
  const dy = outside.y - inside.y;
  const halfW = width / 2 + margin;
  const halfH = CHIP_H / 2 + margin;
  const scale = Math.min(halfW / Math.abs(dx || 1e-6), halfH / Math.abs(dy || 1e-6));
  return { x: inside.x + dx * scale, y: inside.y + dy * scale };
}

/** The round table: every debt as a thread, or one flow per firm once they are netted. */
export function Table({ names: fullNames, debts, nets, view, you, notes, centre, description }: Props) {
  const id = useId().replace(/:/g, '');
  const shape = !usePhone() ? WIDE : fullNames.length > 8 ? LONG : NARROW;
  const names = fullNames.map((name) => (name.length > shape.letters ? `${name.slice(0, shape.letters - 1).trimEnd()}…` : name));
  const [W, H, CX, CY] = [shape.w, shape.h, shape.w / 2, shape.h / 2];
  const seats = useMemo(() => seatPositions(names.length, shape), [names.length, shape]);
  const largest = debts.reduce((max, d) => (d.amount && d.amount > max ? d.amount : max), 1n);
  const largestNet = nets.reduce((max, n) => {
    const size = n.amount === undefined ? 0n : n.amount < 0n ? -n.amount : n.amount;
    return size > max ? size : max;
  }, 1n);
  const width = (amount: bigint | undefined, of: bigint, least: number, most: number) =>
    amount === undefined ? 2.4 : least + (most - least) * Math.sqrt(Number((amount * 1000n) / of) / 1000);

  const visible = debts.filter((d) => d.amount === undefined || d.amount > 0n);
  const debtsShown = view === 'debts';

  return (
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={description}>
      <defs>
        {(['sealed', 'known', 'in', 'out'] as const).map((kind) => (
          <marker
            key={kind}
            id={`${id}-${kind}`}
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerUnits="userSpaceOnUse"
            markerWidth={kind === 'in' || kind === 'out' ? 20 : 13}
            markerHeight={kind === 'in' || kind === 'out' ? 20 : 13}
            orient="auto-start-reverse"
          >
            <path
              d="M0 0.8 9 5 0 9.2z"
              fill={{ sealed: 'var(--sealed)', known: 'var(--on-ink)', in: 'var(--in-on-ink)', out: 'var(--out-on-ink)' }[kind]}
            />
          </marker>
        ))}
      </defs>

      <ellipse cx={CX} cy={CY} rx={shape.table[0]} ry={shape.table[1]} fill="var(--ink-2)" stroke="var(--ink-3)" strokeWidth="1.5" />

      <g>
        {visible.map((debt, index) => {
          const a = seats[debt.from];
          const b = seats[debt.to];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const length = Math.hypot(dx, dy) || 1;
          // Bend each thread to its own side, so that two firms that owe each other show two threads.
          const bend = 0.13 * length;
          const middle = { x: (a.x + b.x) / 2 - (dy / length) * bend, y: (a.y + b.y) / 2 + (dx / length) * bend };
          const start = edgeOfChip(a, middle, chipWidth(names[debt.from]), 3);
          const end = edgeOfChip(b, middle, chipWidth(names[debt.to]), 7);
          const sealed = debt.amount === undefined;
          const mine = you !== undefined && (debt.from === you || debt.to === you);
          return (
            <path
              key={`${debt.from}-${debt.to}`}
              d={`M${start.x.toFixed(1)} ${start.y.toFixed(1)}Q${middle.x.toFixed(1)} ${middle.y.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`}
              fill="none"
              stroke={sealed ? 'var(--sealed)' : 'var(--on-ink)'}
              strokeWidth={width(debt.amount, largest, 1.6, 7)}
              strokeLinecap="round"
              pathLength={1}
              strokeDasharray="1 1.2"
              strokeDashoffset={debtsShown ? 0 : 1.1}
              markerEnd={debtsShown ? `url(#${id}-${sealed ? 'sealed' : 'known'})` : undefined}
              opacity={debtsShown ? (sealed && !mine && you !== undefined ? 0.55 : 0.95) : 0}
              style={{
                transition: `stroke-dashoffset 0.7s cubic-bezier(.6,0,.2,1) ${index * 28}ms, opacity 0.35s linear ${
                  debtsShown ? index * 28 : 420 + index * 28
                }ms, stroke-width 0.4s`,
              }}
            />
          );
        })}
      </g>

      <g aria-hidden={debtsShown}>
        {nets.map((net, i) => {
          const chip = chipWidth(names[i]);
          const seat = seats[i];
          const rim = { x: CX + (seat.x - CX) * 0.3, y: CY + (seat.y - CY) * 0.3 };
          const outer = edgeOfChip(seat, { x: CX, y: CY }, chip, 8);
          if (net.amount === 0n) return null;
          const paid = net.amount !== undefined && net.amount > 0n;
          const [from, to] = paid ? [rim, outer] : [outer, rim];
          const kind = net.amount === undefined ? 'sealed' : paid ? 'in' : 'out';
          const colour = { sealed: 'var(--sealed)', in: 'var(--in-on-ink)', out: 'var(--out-on-ink)' }[kind];
          return (
            <path
              key={i}
              d={`M${from.x.toFixed(1)} ${from.y.toFixed(1)}L${to.x.toFixed(1)} ${to.y.toFixed(1)}`}
              stroke={colour}
              strokeWidth={kind === 'sealed' ? 5 : width(net.amount! < 0n ? -net.amount! : net.amount, largestNet, 4, 11)}
              strokeLinecap="round"
              // A sealed flow has no arrow: nobody else can tell who pays and who is paid.
              markerEnd={!debtsShown && kind !== 'sealed' ? `url(#${id}-${kind})` : undefined}
              pathLength={1}
              strokeDasharray="1 1.2"
              strokeDashoffset={debtsShown ? 1.1 : 0}
              opacity={debtsShown ? 0 : 1}
              style={{
                transition: `stroke-dashoffset 0.6s cubic-bezier(.2,.7,.2,1) ${debtsShown ? 0 : 750 + i * 60}ms, opacity 0.2s linear ${
                  debtsShown ? 0 : 750 + i * 60
                }ms`,
              }}
            />
          );
        })}
        <g style={{ opacity: debtsShown ? 0 : 1, transition: `opacity 0.4s ${debtsShown ? 0 : 900}ms` }}>
          <circle cx={CX} cy={CY} r={shape.centre} fill="var(--ink)" stroke="var(--on-ink)" strokeWidth="1.5" />
          <text x={CX} y={centre ? CY - 1 : CY + 5} textAnchor="middle" style={{ font: '600 20px var(--mono)', letterSpacing: '-0.04em', fill: 'var(--on-ink)' }}>
            {centre?.big ?? 'Netroom'}
          </text>
          {centre && (
            <text x={CX} y={CY + 18} textAnchor="middle" className="firm-sub">
              {centre.small}
            </text>
          )}
        </g>
      </g>

      {names.map((name, i) => {
        const chip = chipWidth(name);
        const seat = seats[i];
        const net = nets[i]?.amount;
        const showNet = !debtsShown && net !== undefined;
        const line = showNet ? (net === 0n ? 'even' : net > 0n ? `gets ${money(net)}` : `pays ${money(-net)}`) : notes?.[i];
        return (
          <g key={i} transform={`translate(${seat.x} ${seat.y})`}>
            <rect
              x={-chip / 2}
              y={-CHIP_H / 2}
              width={chip}
              height={CHIP_H}
              rx="9"
              fill={i === you ? 'var(--on-ink)' : 'var(--ink-3)'}
              stroke={i === you ? 'var(--on-ink)' : '#465160'}
              strokeWidth="1.5"
            />
            <text y={line ? -3 : 5} textAnchor="middle" className="firm-name" style={i === you ? { fill: 'var(--ink)' } : undefined}>
              {name}
            </text>
            {line && (
              <text
                y={15}
                textAnchor="middle"
                className="firm-sub"
                style={{
                  fill: showNet && net !== 0n ? (i === you ? (net! > 0n ? 'var(--in)' : 'var(--out)') : net! > 0n ? 'var(--in-on-ink)' : 'var(--out-on-ink)') : i === you ? '#55606e' : undefined,
                }}
              >
                {line}
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}
