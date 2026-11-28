import { useEffect, useRef } from "react";

/**
 * «Atrás» común a toda la app: una pila de acciones (cerrar el diálogo de encima, salir de la ficha, subir de
 * carpeta…). La usan el botón / gesto atrás del sistema (vía el historial del WebView) y el gesto de deslizar de
 * izquierda a derecha. Siempre actúa lo último que se abrió.
 */
type Entry = { run: { current: () => void } };
const stack: Entry[] = [];

/** Hay una entrada propia en el historial: el «atrás» del sistema llega como `popstate` en vez de salir de la app. */
let armed = false;
/** `history.back()` hecho por nosotros al vaciarse la pila: su `popstate` no es del usuario. */
let ignorePop = false;
let pending = 0;

// Se agrupan los cambios de la pila de un mismo render (un diálogo se cierra y otro se abre a la vez).
function sync() {
  window.clearTimeout(pending);
  pending = window.setTimeout(() => {
    if (stack.length && !armed) {
      history.pushState({ kpBack: true }, "");
      armed = true;
    } else if (!stack.length && armed) {
      armed = false;
      ignorePop = true;
      history.back();
    }
  }, 0);
}

/** Ejecuta la acción «atrás» de encima. `false` si no hay ninguna (la lista principal). */
export function goBack(): boolean {
  const top = stack[stack.length - 1];
  if (!top) return false;
  top.run.current();
  return true;
}

window.addEventListener("popstate", () => {
  if (ignorePop) {
    ignorePop = false;
    return;
  }
  armed = false;
  goBack();
  sync();
});

/** Registra una acción «atrás» mientras el componente está montado (y `active`). */
export function useBack(action: () => void, active = true) {
  const ref = useRef(action);
  ref.current = action;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { run: ref };
    stack.push(entry);
    sync();
    return () => {
      const i = stack.lastIndexOf(entry);
      if (i >= 0) stack.splice(i, 1);
      sync();
    };
  }, [active]);
}

// ── Gesto: deslizar de izquierda a derecha ────────────────────────────────────────────────────────

/** Distancia mínima (px) para que cuente como «atrás». */
export const SWIPE_MIN = 72;
/** El borde izquierdo es del gesto «atrás» del sistema: ese ya llega como `popstate`. */
const EDGE = 24;

/** ¿Hay un elemento con scroll horizontal entre el dedo y la raíz? (tablas, etiquetas…: ahí el gesto es suyo). */
function inHorizontalScroller(el: Element | null): boolean {
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1) {
      const o = getComputedStyle(el).overflowX;
      if (o === "auto" || o === "scroll") return true;
    }
  }
  return false;
}

export interface Swipe {
  /** Avance del gesto, de 0 a 1 (1 = ya se soltaría como «atrás»). */
  progress: number;
  /** Altura del dedo, para dibujar el indicador. */
  y: number;
}

/**
 * Escucha el gesto en toda la ventana. `onMove` recibe el avance (o `null` al soltar o cancelar) para pintar el
 * indicador; al soltar pasado el umbral se ejecuta `goBack()`.
 */
export function installSwipeBack(onMove: (s: Swipe | null) => void): () => void {
  let start: { x: number; y: number; t: number } | null = null;
  let horizontal = false;

  const down = (e: TouchEvent) => {
    start = null;
    horizontal = false;
    if (e.touches.length !== 1 || !stack.length) return;
    const tch = e.touches[0];
    const target = e.target as Element;
    if (tch.clientX < EDGE || target.closest("input, textarea, select") || inHorizontalScroller(target)) return;
    start = { x: tch.clientX, y: tch.clientY, t: Date.now() };
  };
  const move = (e: TouchEvent) => {
    if (!start) return;
    const tch = e.touches[0];
    const dx = tch.clientX - start.x;
    const dy = tch.clientY - start.y;
    if (!horizontal) {
      // Hasta decidir la dirección no se pinta nada; si va hacia arriba/abajo, es un scroll normal.
      if (Math.abs(dx) < 12 && Math.abs(dy) < 12) return;
      if (dx <= 0 || Math.abs(dy) > dx * 0.6) {
        start = null;
        onMove(null);
        return;
      }
      horizontal = true;
    }
    onMove({ progress: Math.max(0, Math.min(1, dx / SWIPE_MIN)), y: tch.clientY });
  };
  const up = (e: TouchEvent) => {
    if (!start) return;
    const tch = e.changedTouches[0];
    const dx = tch.clientX - start.x;
    const dy = tch.clientY - start.y;
    const ok = horizontal && dx >= SWIPE_MIN && Math.abs(dy) <= dx * 0.6 && Date.now() - start.t < 900;
    start = null;
    onMove(null);
    if (ok) {
      // Que el toque no acabe pulsando lo que hay debajo del dedo.
      e.preventDefault();
      goBack();
    }
  };
  const cancel = () => {
    start = null;
    onMove(null);
  };

  window.addEventListener("touchstart", down, { passive: true });
  window.addEventListener("touchmove", move, { passive: true });
  window.addEventListener("touchend", up, { passive: false });
  window.addEventListener("touchcancel", cancel, { passive: true });
  return () => {
    window.removeEventListener("touchstart", down);
    window.removeEventListener("touchmove", move);
    window.removeEventListener("touchend", up);
    window.removeEventListener("touchcancel", cancel);
  };
}
