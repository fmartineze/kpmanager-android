import { ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n";
import { useBack } from "../back";

interface Props {
  title: string;
  subtitle?: string;
  /** Ya no se pinta (el diseño «Consola» no lleva icono en la cabecera); se conserva por compatibilidad. */
  icon?: ReactNode;
  /** Línea de comando decorativa bajo el título: `kp@local:~$ <command>`. No ejecuta nada. */
  command?: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Barra de pestañas fija bajo la cabecera (no se desplaza con el contenido). */
  tabs?: ReactNode;
  /** Avisos de resultado fijos sobre el contenido, para que no queden fuera de la vista al desplazarse. */
  notices?: ReactNode;
  /** Ocupa siempre toda la altura disponible: el diálogo no cambia de tamaño al cambiar de pestaña. */
  fixedHeight?: boolean;
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Modal({ title, subtitle, command, onClose, children, footer, tabs, notices, fixedHeight }: Props) {
  const t = useT();
  const [leaving, setLeaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Animación de salida antes de desmontar.
  const close = useCallback(() => {
    setLeaving(true);
    window.setTimeout(onClose, 140);
  }, [onClose]);

  // «Atrás» del sistema o gesto de deslizar: cierra este diálogo (el de encima, si hay varios).
  useBack(close);

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
      // El foco no sale del diálogo con Tab / Shift+Tab.
      else if (e.key === "Tab" && box.current) {
        const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!items.length) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        } else if (!box.current.contains(document.activeElement)) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [close]);

  // Al abrirse, el foco va al primer campo (o al primer control) si nadie lo ha puesto ya dentro.
  useEffect(() => {
    const el = box.current;
    if (!el || el.contains(document.activeElement)) return;
    const target = el.querySelector<HTMLElement>(".mb input:not([disabled]), .mb textarea") ?? el.querySelector<HTMLElement>(FOCUSABLE);
    target?.focus();
  }, []);

  return (
    <div className={`scrim ${leaving ? "leaving" : ""}`} onMouseDown={close}>
      <div ref={box} className={`modal ${fixedHeight ? "fixed" : ""}`} role="dialog" aria-modal="true" aria-label={title} onMouseDown={(e) => e.stopPropagation()}>
        <span className="lg">{title}</span>
        <button type="button" className="lg r lg-close" onClick={close} aria-label={t("common.close")}>{t("c.escClose")}</button>
        {(command || subtitle) && (
          <div className="mh">
            {command && <span className="cmdl"><b>kp@android</b>:~$ {command}</span>}
            {subtitle && <p className="msub">{subtitle}</p>}
          </div>
        )}
        {tabs}
        {notices}
        <div className="mb">{children}</div>
        {footer && <div className="mf">{footer}</div>}
      </div>
    </div>
  );
}
