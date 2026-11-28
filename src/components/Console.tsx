import { ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useT } from "../i18n";
import { IconBack, IconX } from "./Icons";
import { installSwipeBack, Swipe } from "../back";

/** Piezas del lenguaje visual «Consola» (el mismo que la app de Windows), adaptadas al móvil. */

export type Level = "ok" | "info" | "err" | "warn";
export const tagOf = (l: Level) => (l === "ok" ? "[ OK ]" : l === "err" ? "[FAIL]" : l === "warn" ? "[WARN]" : "[ .. ]");

export const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export const now = () => new Date().toTimeString().slice(0, 8);
export const pad2 = (n: number) => String(n).padStart(2, "0");

const GLYPHS = "ABCDEF0123456789#%&@$<>/\\=+*";
const rnd = () => GLYPHS.charAt(Math.floor(Math.random() * GLYPHS.length));

/** Los primeros `revealed` caracteres son reales; el resto, glifos al azar (se respetan espacios y saltos). */
export function mix(text: string, revealed: number): [string, string] {
  let a = "";
  let b = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    if (i < revealed) a += ch;
    else b += ch === " " || ch === "\n" ? ch : rnd();
  }
  return [a, b];
}

/** Texto que se «descifra» (28 pasos de 38 ms) cada vez que cambia `text` o `key`. */
export function useScramble(text: string, key: unknown = 0): [string, string] {
  const [step, setStep] = useState(reducedMotion() ? 28 : 0);
  useEffect(() => {
    if (reducedMotion()) {
      setStep(28);
      return;
    }
    setStep(0);
    const id = window.setInterval(() => setStep((s) => (s >= 28 ? (window.clearInterval(id), 28) : s + 1)), 38);
    return () => window.clearInterval(id);
  }, [text, key]);
  return mix(text, Math.floor((step / 28) * text.length));
}

export interface BootLine {
  lvl: Level;
  txt: string;
}

/** Secuencia de arranque que se teclea: 3 caracteres cada 16 ms. */
export function useBoot(lines: BootLine[]): BootLine[] {
  const total = useMemo(() => lines.reduce((a, l) => a + l.txt.length, 0), [lines]);
  const [n, setN] = useState(reducedMotion() ? total : 0);
  useEffect(() => {
    if (reducedMotion()) {
      setN(total);
      return;
    }
    setN(0);
    const id = window.setInterval(() => setN((x) => (x >= total ? (window.clearInterval(id), total) : x + 3)), 16);
    return () => window.clearInterval(id);
  }, [total]);
  const out: BootLine[] = [];
  let left = n;
  for (const l of lines) {
    if (left <= 0) break;
    out.push({ lvl: l.lvl, txt: l.txt.slice(0, left) });
    left -= l.txt.length;
  }
  return out;
}

export function Boot({ lines }: { lines: BootLine[] }) {
  return (
    <div className="boot" aria-live="polite">
      {lines.map((b, i) => (
        <span key={i}>
          <span className={b.lvl}>{tagOf(b.lvl)}</span> {b.txt}
        </span>
      ))}
    </div>
  );
}

/** Título grande que se descifra, con cursor de bloque. */
export function ScrambleTitle({ text, k }: { text: string; k?: unknown }) {
  const [a, b] = useScramble(text, k);
  return (
    <h1 aria-label={text.replace("\n", " ")}>
      {a}<span className="sc glow">{b}</span><span className="cur" aria-hidden="true" />
    </h1>
  );
}

/** Identicono 5 × 5 simétrico a partir del nombre (FNV-1a de 32 bits; bits 0–14 en una rejilla 3 × 5 reflejada). */
function cellsFor(name: string): { x: number; y: number }[] {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) {
    h ^= name.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const cells: { x: number; y: number }[] = [];
  for (let y = 0; y < 5; y++)
    for (let x = 0; x < 3; x++) {
      if ((h >>> (y * 3 + x)) & 1) {
        cells.push({ x, y });
        if (x < 2) cells.push({ x: 4 - x, y });
      }
    }
  return cells;
}

export function Avatar({ name }: { name: string }) {
  const cells = useMemo(() => cellsFor(name), [name]);
  return (
    <span className="av" aria-hidden="true">
      <svg viewBox="0 0 5 5">
        {cells.map((c) => <rect key={`${c.x}-${c.y}`} x={c.x} y={c.y} width="1" height="1" />)}
      </svg>
      <b>{(name.trim()[0] ?? "?").toUpperCase()}</b>
    </span>
  );
}

/** Cabecera: `kp://manager` + ruta. En el móvil no hay botones de ventana. */
export function Bar({ path, children }: { path: string; children?: ReactNode }) {
  return (
    <div className="bar">
      <span className="brand">kp<b>://</b>manager</span>
      <span className="bar-path">{path}</span>
      <span className="grow" />
      {children}
    </div>
  );
}

/** Línea de estado al pie: `KP` · pantalla · (lo que se pase a la derecha). */
export function StatusLine({ screen, children }: { screen: string; children?: ReactNode }) {
  return (
    <div className="sl">
      <span className="sg a">KP</span>
      <span className="sg">0:{screen}*</span>
      <span className="grow" />
      {children}
    </div>
  );
}

export interface LogLine {
  id: number;
  t: string;
  lvl: Level;
  msg: string;
}

export function LogPanel({ lines }: { lines: LogLine[] }) {
  const t = useT();
  return (
    <div className="pn log" aria-live="polite">
      <span className="lg">{t("c.log")}</span>
      {lines.slice(-3).map((l) => (
        <div key={l.id} className={`ln ${l.lvl}`}>
          <span className="ts">{l.t}</span>
          <span className="tg">{tagOf(l.lvl)}</span>
          <span>{l.msg}</span>
        </div>
      ))}
    </div>
  );
}

export interface ToastItem {
  id: number;
  kind: "ok" | "err";
  msg: string;
}

const TOAST_MS = { ok: 4000, err: 7000 };

/** Un aviso: se va solo (4 s / 7 s); el temporizador se pausa mientras se toca. */
function Toast({ item, onClose }: { item: ToastItem; onClose: (id: number) => void }) {
  const t = useT();
  const [paused, setPaused] = useState(false);
  const left = useRef(TOAST_MS[item.kind]);
  const since = useRef(Date.now());

  useEffect(() => {
    if (paused) return;
    since.current = Date.now();
    const id = window.setTimeout(() => onClose(item.id), left.current);
    return () => {
      window.clearTimeout(id);
      left.current -= Date.now() - since.current;
    };
  }, [paused, item.id, onClose]);

  return (
    <div className={`toast ${item.kind}`} role="status" onPointerDown={() => setPaused(true)} onPointerUp={() => setPaused(false)} onPointerCancel={() => setPaused(false)}>
      <span className="tg">{tagOf(item.kind)}</span>
      <span className="tx">{item.msg}</span>
      <button className="tb close" onClick={() => onClose(item.id)} aria-label={t("common.close")}><IconX /></button>
      <span className="tmr" style={{ animationPlayState: paused ? "paused" : "running" }} />
    </div>
  );
}

export function Toasts({ items, onClose }: { items: ToastItem[]; onClose: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="toasts" aria-live="polite">
      {items.map((it) => <Toast key={it.id} item={it} onClose={onClose} />)}
    </div>
  );
}

/** Cuenta atrás del bloqueo automático para la línea de estado: `mm:ss`. Se reinicia al tocar o escribir. */
export function useCountdown(totalMs: number, active: boolean): string {
  const [left, setLeft] = useState(totalMs);
  const last = useRef(Date.now());
  useEffect(() => {
    if (!active) return;
    last.current = Date.now();
    setLeft(totalMs);
    const poke = () => {
      last.current = Date.now();
    };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, poke, { passive: true, capture: true }));
    const id = window.setInterval(() => setLeft(Math.max(0, totalMs - (Date.now() - last.current))), 1000);
    return () => {
      window.clearInterval(id);
      events.forEach((e) => window.removeEventListener(e, poke, { capture: true }));
    };
  }, [totalMs, active]);
  const s = Math.ceil(left / 1000);
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

/** Indicador del gesto «atrás» (deslizar de izquierda a derecha): asoma por la izquierda a la altura del dedo. */
export function SwipeBack() {
  const [s, setS] = useState<Swipe | null>(null);
  useEffect(() => installSwipeBack(setS), []);
  if (!s) return null;
  return (
    <div className={`swipe-back ${s.progress >= 1 ? "on" : ""}`} style={{ top: s.y, "--p": s.progress } as React.CSSProperties} aria-hidden="true">
      <IconBack />
    </div>
  );
}
