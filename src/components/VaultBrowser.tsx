import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, CLIPBOARD_SECS, entryName, EntryDetail, EntryRow, errMsg, GroupNode, QrView, Totp, Vault, VaultTree } from "../api";
import { getLang, useT } from "../i18n";
import { Markdown } from "./Markdown";
import { VaultIcon } from "./VaultIcon";
import { Alert, Check } from "./ui";
import { Modal } from "./Modal";
import {
  IconBack, IconClock, IconCopy, IconDownload, IconExternal, IconEye, IconEyeOff, IconHome, IconPaperclip, IconQr, IconShare, IconX,
} from "./Icons";

type Notify = (msg: string, kind?: "ok" | "error") => void;

const norm = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase();
const REVEAL_MS = 10_000; // una contraseña mostrada se vuelve a ocultar sola
const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

type Item = { kind: "group"; g: GroupNode } | { kind: "entry"; e: EntryRow };

interface Props {
  vault: Vault;
  tree: VaultTree;
  offline: boolean;
  onBack: () => void;
  notify: Notify;
}

/** Navegador de un vault en solo lectura: grupos y entradas (lista) → ficha de la entrada. */
export function VaultBrowser({ vault, tree, offline, onBack, notify }: Props) {
  const t = useT();
  const [path, setPath] = useState<string[]>([tree.root]);
  const [entry, setEntry] = useState<EntryRow | null>(null);
  const [query, setQuery] = useState("");
  const [link, setLink] = useState<string | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  const deferred = useDeferredValue(query);

  const byId = useMemo(() => new Map(tree.groups.map((g) => [g.id, g])), [tree]);
  const here = path[path.length - 1];

  // Grupos con alguna entrada en ellos o en sus subgrupos; el resto se consideran vacíos.
  const filled = useMemo(() => {
    const set = new Set<string>();
    for (const e of tree.entries) {
      for (let g = byId.get(e.group); g && !set.has(g.id); g = g.parent ? byId.get(g.parent) : undefined) set.add(g.id);
    }
    return set;
  }, [tree, byId]);

  const groupPath = useCallback(
    (id: string) => {
      const names: string[] = [];
      for (let g = byId.get(id); g && g.id !== tree.root; g = g.parent ? byId.get(g.parent) : undefined) names.unshift(g.name);
      return names.join(" › ");
    },
    [byId, tree.root],
  );

  const sortByName = <T,>(arr: T[], name: (x: T) => string) => arr.sort((a, b) => name(a).localeCompare(name(b), undefined, { sensitivity: "base" }));

  const { items, hiddenEmpty } = useMemo(() => {
    const q = norm(deferred.trim());
    if (q) {
      const groups = tree.groups.filter((g) => g.id !== tree.root && norm(g.name).includes(q));
      const entries = tree.entries.filter((e) => [e.title, e.username, e.url, ...e.tags].some((x) => norm(x).includes(q)));
      return {
        items: [...sortByName(groups, (g) => g.name).map((g) => ({ kind: "group", g }) as Item), ...sortByName(entries, entryName).map((e) => ({ kind: "entry", e }) as Item)],
        hiddenEmpty: 0,
      };
    }
    const sub = tree.groups.filter((g) => g.parent === here);
    const visible = showEmpty ? sub : sub.filter((g) => filled.has(g.id));
    const entries = tree.entries.filter((e) => e.group === here);
    return {
      items: [...sortByName(visible, (g) => g.name).map((g) => ({ kind: "group", g }) as Item), ...sortByName(entries, entryName).map((e) => ({ kind: "entry", e }) as Item)],
      hiddenEmpty: sub.length - visible.length,
    };
  }, [deferred, tree, here, filled, showEmpty]);

  const up = () => {
    if (path.length > 1) setPath(path.slice(0, -1));
    else onBack();
  };

  const pick = (it: Item) => {
    if (it.kind === "group") {
      // Desde la búsqueda se salta directamente a la carpeta, con su ruta completa.
      const chain: string[] = [];
      for (let g: GroupNode | undefined = it.g; g; g = g.parent ? byId.get(g.parent) : undefined) chain.unshift(g.id);
      setPath(chain[0] === tree.root ? chain : [tree.root, ...chain]);
      setQuery("");
    } else setEntry(it.e);
  };

  // El botón «atrás» de Android cierra el nivel actual en vez de salir de la app: se añade una entrada al
  // historial al abrir el vault y se repone cada vez que se usa.
  const backRef = useRef<() => void>(() => {});
  backRef.current = () => {
    if (link) setLink(null);
    else if (entry) setEntry(null);
    else up();
  };
  useEffect(() => {
    history.pushState(null, "");
    const onPop = () => {
      history.pushState(null, "");
      backRef.current();
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const confirmLink = link && <LinkConfirm url={link} onCancel={() => setLink(null)} onOpen={() => {
    const url = link;
    setLink(null);
    api.openLink(url).catch((e) => notify(errMsg(e), "error"));
  }} />;

  if (entry) {
    return (
      <>
        <EntryView
          key={entry.id}
          vault={vault}
          row={entry}
          groupName={groupPath(entry.group)}
          custom={tree.icons}
          onBack={() => setEntry(null)}
          onHome={onBack}
          onLink={setLink}
          notify={notify}
        />
        {confirmLink}
      </>
    );
  }

  return (
    <>
      <div className="head">
        <div className="vb-top">
          <button className="btn btn-icon" onClick={up} aria-label={t("vault.back")}><IconBack /></button>
          <div className="vb-title">
            <span className="vb-name">{vault.client}</span>
            <nav className="crumbs" aria-label={t("vault.path")}>
              {path.map((id, i) => (
                <span key={id} className="crumb-wrap">
                  {i > 0 && <span className="sep">›</span>}
                  <button className={`crumb ${i === path.length - 1 ? "on" : ""}`} onClick={() => setPath(path.slice(0, i + 1))} disabled={i === path.length - 1}>
                    {i === 0 ? t("vault.rootName") : byId.get(id)?.name}
                  </button>
                </span>
              ))}
            </nav>
          </div>
          <button className="btn btn-icon" onClick={onBack} aria-label={t("vault.home")}><IconHome /></button>
        </div>
        {offline && <Alert kind="warn">{t("vault.offline")}</Alert>}
      </div>
      <label className="pn srch">
        <span className="lg">{t("c.searchVault")}</span>
        <span className="ps glow" aria-hidden="true">kp&gt;</span>
        <span className="ps2" aria-hidden="true">grep</span>
        <input type="search" enterKeyHint="search" placeholder={t("vault.search")} value={query} onChange={(e) => setQuery(e.target.value)} />
        {query && <button className="tb" onClick={() => setQuery("")} aria-label={t("search.clear")}><IconX /></button>}
      </label>

      <div className="pn lst vb-list">
      <span className="lg">{t("c.entries")}</span>
      <span className="lg r"><b>{String(items.length).padStart(2, "0")}</b></span>
      {items.length === 0 && !hiddenEmpty ? (
        query ? (
          <div className="list">
            <div className="nores">
              <span className="e">{t("c.noMatch")}</span>
              <span>{t("c.noMatchQ", { q: query.trim() })}</span>
              <button onClick={() => setQuery("")}>{t("c.clear")}</button>
            </div>
          </div>
        ) : (
          <div className="empty">
            <h2>{t("vault.emptyGroup")}</h2>
          </div>
        )
      ) : (
        <div className="list">
          {items.map((it) => {
            const isGroup = it.kind === "group";
            const title = (isGroup ? it.g.name : entryName(it.e)) || t("vault.untitled");
            // Sin título se muestra el usuario como nombre: no se repite debajo.
            const user = !isGroup && it.e.title.trim() ? it.e.username : "";
            const sub = isGroup ? (query && it.g.parent ? groupPath(it.g.parent) : "") : query ? [groupPath(it.e.group), user].filter(Boolean).join(" · ") : user;
            return (
              <div key={isGroup ? it.g.id : it.e.id} className="row tall">
                <button className="row-main" onClick={() => pick(it)}>
                  <span className={`vicon ${isGroup ? "group" : ""}`}><VaultIcon icon={isGroup ? it.g.icon : it.e.icon} kind={isGroup ? "group" : "entry"} custom={tree.icons} /></span>
                  <span className="row-text">
                    <span className="row-name">{title}</span>
                    {sub && <span className="row-sub">{sub}</span>}
                  </span>
                  {!isGroup && it.e.hasTotp && <IconClock className="s14 totp-ic" aria-label={t("vault.totp")} role="img" />}
                  {!isGroup && it.e.hasAttachments && <IconPaperclip className="s14 muted" />}
                </button>
              </div>
            );
          })}
          {hiddenEmpty > 0 && (
            <div className="empty-note">
              <span>{t(hiddenEmpty === 1 ? "vault.hiddenEmpty1" : "vault.hiddenEmptyN", { n: hiddenEmpty })}</span>
              <button className="link-btn" onClick={() => setShowEmpty(true)}>{t("vault.showEmpty")}</button>
            </div>
          )}
        </div>
      )}
      </div>
      {confirmLink}
    </>
  );
}

/** Confirma antes de abrir un enlace del vault, enseñando la dirección real. */
function LinkConfirm({ url, onOpen, onCancel }: { url: string; onOpen: () => void; onCancel: () => void }) {
  const t = useT();
  return (
    <div className="link-confirm" role="alertdialog" aria-label={t("vault.linkAsk")}>
      <div className="box-msg info">
        <span className="tg">[ .. ]</span>
        <div>
          <div>{t("vault.linkAsk")}</div>
          <div className="link-url">{url}</div>
          <div className="btns">
            <button className="btn btn-primary btn-sm" onClick={onOpen}>{t("vault.linkOpen")}</button>
            <button className="btn btn-ghost btn-sm" onClick={onCancel}>{t("common.cancel")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── Ficha de una entrada ─────────────────────────

const NOTES_KEY = "kp.notesMode";
const readMode = (): "md" | "text" => {
  try {
    return localStorage.getItem(NOTES_KEY) === "text" ? "text" : "md";
  } catch {
    return "md";
  }
};

function EntryView({ vault, row, groupName, custom, onBack, onHome, onLink, notify }: {
  vault: Vault;
  row: EntryRow;
  groupName: string;
  custom: Record<string, string>;
  onBack: () => void;
  onHome: () => void;
  onLink: (url: string) => void;
  notify: Notify;
}) {
  const t = useT();
  const [d, setD] = useState<EntryDetail | null>(null);
  const [error, setError] = useState("");
  const [shown, setShown] = useState<Record<string, string>>({});
  const [totp, setTotp] = useState<Totp | null>(null);
  const [left, setLeft] = useState(0);
  const [mode, setMode] = useState<"md" | "text">(readMode);
  const [sharing, setSharing] = useState(false);
  const [qr, setQr] = useState(false);
  const timers = useRef<Record<string, number>>({});

  useEffect(() => {
    let alive = true;
    api.entryDetail(vault.id, row.id).then((x) => alive && setD(x)).catch((e) => alive && setError(errMsg(e)));
    const tm = timers.current;
    return () => {
      alive = false;
      // Al salir de la ficha se olvidan los valores mostrados.
      Object.values(tm).forEach((id) => window.clearTimeout(id));
    };
  }, [vault.id, row.id]);

  // Código TOTP: se pide a Rust (la semilla no sale de allí) y se renueva al caducar.
  const loadTotp = useCallback(() => {
    api.entryTotp(vault.id, row.id).then((x) => { setTotp(x); setLeft(x.validFor); }).catch(() => setTotp(null));
  }, [vault.id, row.id]);
  useEffect(() => {
    if (d?.hasTotp) loadTotp();
  }, [d?.hasTotp, loadTotp]);
  useEffect(() => {
    if (!totp) return;
    const id = window.setInterval(() => setLeft((l) => (l <= 1 ? (loadTotp(), l) : l - 1)), 1000);
    return () => window.clearInterval(id);
  }, [totp, loadTotp]);

  const copy = (field: string) =>
    api
      .copySecret(vault.id, row.id, field)
      .then(() => notify(t("vault.copiedClear", { s: CLIPBOARD_SECS })))
      .catch((e) => notify(errMsg(e), "error"));

  const hide = (field: string) => {
    window.clearTimeout(timers.current[field]);
    setShown((s) => {
      const { [field]: _gone, ...rest } = s;
      return rest;
    });
  };

  const toggle = async (field: string) => {
    if (field in shown) return hide(field);
    try {
      const v = await api.revealSecret(vault.id, row.id, field);
      setShown((s) => ({ ...s, [field]: v }));
      timers.current[field] = window.setTimeout(() => hide(field), REVEAL_MS);
    } catch (e) {
      notify(errMsg(e), "error");
    }
  };

  const save = async (name: string) => {
    try {
      const saved = await api.saveAttachment(vault.id, row.id, name);
      if (saved) notify(t("vault.saved", { name: saved }));
    } catch (e) {
      notify(errMsg(e), "error");
    }
  };

  const setNotesMode = (m: "md" | "text") => {
    setMode(m);
    try {
      localStorage.setItem(NOTES_KEY, m);
    } catch {
      /* sin memoria: no pasa nada */
    }
  };

  const copyBtn = (field: string) => (
    <button className="btn btn-icon plain" onClick={() => copy(field)} aria-label={t("vault.copy")}><IconCopy className="s16" /></button>
  );

  const secret = (label: string, field: string) => {
    const v = shown[field];
    return (
      <div className="fld">
        <span className="fld-label">{label}</span>
        <div className="fld-row">
          <span className={`fld-val mono ${v === undefined ? "dots" : ""}`}>{v ?? "••••••••••"}</span>
          <button className="btn btn-icon plain" onClick={() => toggle(field)} aria-label={v === undefined ? t("vault.show") : t("vault.hide")}>
            {v === undefined ? <IconEye className="s16" /> : <IconEyeOff className="s16" />}
          </button>
          {copyBtn(field)}
        </div>
      </div>
    );
  };

  const text = (label: string, value: string, field: string, extra?: React.ReactNode) => (
    <div className="fld">
      <span className="fld-label">{label}</span>
      <div className="fld-row">
        <span className="fld-val">{value}</span>
        {extra}
        {copyBtn(field)}
      </div>
    </div>
  );

  const half = totp ? Math.ceil(totp.code.length / 2) : 0;

  return (
    <>
      <div className="head">
        <div className="vb-top">
          <button className="btn btn-icon" onClick={onBack} aria-label={t("vault.back")}><IconBack /></button>
          <div className="vb-title">
            <span className="vb-name">{entryName(row) || t("vault.untitled")}</span>
            <span className="crumbs"><span className="crumb on">{[vault.client, groupName].filter(Boolean).join(" › ")}</span></span>
          </div>
          {row.icon && <span className="vicon big"><VaultIcon icon={row.icon} kind="entry" custom={custom} /></span>}
          <button className="btn btn-icon" onClick={() => setQr(true)} disabled={!d} aria-label={t("qr.tip")}><IconQr /></button>
          <button className="btn btn-icon" onClick={() => setSharing(true)} disabled={!d} aria-label={t("share.title")}><IconShare /></button>
          <button className="btn btn-icon" onClick={onHome} aria-label={t("vault.home")}><IconHome /></button>
        </div>
      </div>

      <div className="detail">
        {error && <Alert kind="err">{error}</Alert>}
        {!d && !error && <div className="detail-loading"><span className="spin big" /></div>}
        {d && (
          <>
            {d.username && text(t("vault.username"), d.username, "username")}
            {d.hasPassword && secret(t("vault.password"), "password")}
            {d.hasTotp && totp && (
              <div className="fld">
                <span className="fld-label">{t("vault.totp")}</span>
                <div className="fld-row">
                  <span className="fld-val mono totp">{`${totp.code.slice(0, half)} ${totp.code.slice(half)}`}</span>
                  <span className={`totp-left ${left <= 5 ? "low" : ""}`}>{left}s</span>
                  {copyBtn("totp")}
                </div>
              </div>
            )}
            {d.url &&
              text(
                t("vault.url"),
                d.url,
                "url",
                <button className="btn btn-icon plain" onClick={() => onLink(d.url)} aria-label={t("vault.linkOpen")}><IconExternal className="s16" /></button>,
              )}
            {d.fields.map((f) =>
              f.protected ? <div key={f.name}>{secret(f.name, `custom:${f.name}`)}</div> : f.value ? <div key={f.name}>{text(f.name, f.value, `custom:${f.name}`)}</div> : null,
            )}
            {d.tags.length > 0 && (
              <div className="fld">
                <span className="fld-label">{t("vault.tags")}</span>
                <div className="row-tags">{d.tags.map((x) => <span key={x} className="tag-badge">{x}</span>)}</div>
              </div>
            )}
            {d.notes && (
              <div className="fld">
                <div className="fld-head">
                  <span className="fld-label">{t("vault.notes")}</span>
                  <span className="grow" />
                  <div className="seg seg-sm" role="radiogroup" aria-label={t("vault.notes")}>
                    <button type="button" role="radio" aria-checked={mode === "md"} className={`seg-btn ${mode === "md" ? "on" : ""}`} onClick={() => setNotesMode("md")}>Markdown</button>
                    <button type="button" role="radio" aria-checked={mode === "text"} className={`seg-btn ${mode === "text" ? "on" : ""}`} onClick={() => setNotesMode("text")}>{t("vault.plain")}</button>
                  </div>
                  {copyBtn("notes")}
                </div>
                {mode === "md" ? <Markdown text={d.notes} onLink={onLink} /> : <pre className="notes-plain">{d.notes}</pre>}
              </div>
            )}
            {d.attachments.length > 0 && (
              <div className="fld">
                <span className="fld-label">{t("vault.attachments")}</span>
                {d.attachments.map((a) => (
                  <div key={a.name} className="fld-row att">
                    <IconPaperclip className="s16 muted" />
                    <span className="fld-val">{a.name}</span>
                    <span className="att-size">{fmtSize(a.size)}</span>
                    <button className="btn btn-icon plain" onClick={() => save(a.name)} aria-label={t("vault.saveAs", { name: a.name })}><IconDownload className="s16" /></button>
                  </div>
                ))}
              </div>
            )}
            {!d.username && !d.hasPassword && !d.url && !d.notes && d.fields.length === 0 && d.attachments.length === 0 && <div className="help">{t("vault.emptyEntry")}</div>}
          </>
        )}
      </div>
      {sharing && d && (
        <ShareDialog vault={vault} entry={d} onClose={() => setSharing(false)} notify={notify} />
      )}
      {qr && d && <QrDialog vault={vault} entry={d} hasTotp={!!totp} onClose={() => setQr(false)} />}
    </>
  );
}

/**
 * Compartir una entrada con otra app (WhatsApp, Telegram, correo…). El texto lo construye Rust y lo entrega al
 * menú Compartir de Android; aquí solo se elige qué incluir.
 */
function ShareDialog({ vault, entry, onClose, notify }: { vault: Vault; entry: EntryDetail; onClose: () => void; notify: Notify }) {
  const t = useT();
  const [custom, setCustom] = useState(false);
  const [notes, setNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasCustom = entry.fields.length > 0;

  async function share() {
    setBusy(true);
    try {
      await api.shareEntry(vault.id, entry.id, custom, notes, getLang(), t("share.chooser"));
      onClose();
    } catch (e) {
      notify(errMsg(e), "error");
      setBusy(false);
    }
  }

  return (
    <Modal
      title={t("share.title")}
      command="entry share"
      subtitle={entryName(entry) || t("vault.untitled")}
      onClose={onClose}
      footer={
        <button className="btn pri btn-block" onClick={share} disabled={busy}>
          {busy ? <span className="spin" /> : <IconShare className="s16" />} {t("share.go")}
        </button>
      }
    >
      <Alert kind="err"><b>{t("share.warnTitle")}</b> {t("share.warn")}</Alert>
      <div className="section">
        <span className="section-title">{t("share.include")}</span>
        <div className="help">{t("share.always")}</div>
        {hasCustom && <Check checked={custom} onChange={setCustom}>{t("share.custom")}</Check>}
        {entry.notes && <Check checked={notes} onChange={setNotes}>{t("share.notes")}</Check>}
        {notes && <div className="help">{t("share.notesHelp")}</div>}
      </div>
    </Modal>
  );
}

/** Tiempo que el QR se queda en pantalla: lleva el dato en claro. */
const QR_SECS = 60;

/**
 * Muestra un dato de la entrada (o la ficha) como código QR. Quien lo escanea con la cámara o un lector de QR
 * recibe el texto y lo puede copiar al portapapeles. El QR lo genera Rust; aquí solo se pinta la rejilla.
 */
function QrDialog({ vault, entry, hasTotp, onClose }: { vault: Vault; entry: EntryDetail; hasTotp: boolean; onClose: () => void }) {
  const t = useT();
  const options = useMemo(() => {
    const o: { value: string; label: string }[] = [];
    if (entry.hasPassword) o.push({ value: "password", label: t("vault.password") });
    if (entry.username) o.push({ value: "username", label: t("vault.username") });
    if (entry.url) o.push({ value: "url", label: t("vault.url") });
    if (hasTotp) o.push({ value: "totp", label: t("vault.totp") });
    entry.fields.forEach((f) => (f.protected || f.value) && o.push({ value: `custom:${f.name}`, label: f.name }));
    o.push({ value: "all", label: t("qr.all") });
    return o;
  }, [entry, hasTotp, t]);
  const [field, setField] = useState(options[0].value);
  const [qr, setQr] = useState<QrView | null>(null);
  const [error, setError] = useState("");
  const [left, setLeft] = useState(QR_SECS);

  useEffect(() => {
    let alive = true;
    const load = () =>
      api.entryQr(vault.id, entry.id, field, getLang()).then((x) => {
        if (!alive) return;
        setQr(x);
        setError("");
      }).catch((e) => {
        if (!alive) return;
        setQr(null);
        setError(errMsg(e));
      });
    load();
    // El código de un solo uso cambia: se rehace el QR cada pocos segundos.
    const id = field === "totp" ? window.setInterval(load, 5000) : 0;
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [vault.id, entry.id, field]);

  // Se cierra solo pasado un minuto; cambiar de dato reinicia la cuenta.
  useEffect(() => {
    setLeft(QR_SECS);
    const id = window.setInterval(() => setLeft((l) => l - 1), 1000);
    return () => window.clearInterval(id);
  }, [field]);
  useEffect(() => {
    if (left <= 0) onClose();
  }, [left, onClose]);

  const path = useMemo(() => {
    if (!qr) return "";
    let d = "";
    for (let y = 0; y < qr.size; y++)
      for (let x = 0; x < qr.size; x++) if (qr.cells.charCodeAt(y * qr.size + x) === 49) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return d;
  }, [qr]);

  return (
    <Modal title={t("qr.title")} command="entry qr" subtitle={entryName(entry) || t("vault.untitled")} onClose={onClose}>
      <div className="section">
        <span className="section-title">{t("qr.what")}</span>
        <div className="qr-opts" role="radiogroup" aria-label={t("qr.what")}>
          {options.map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={field === o.value} className={`tagchip ${field === o.value ? "on" : ""}`} onClick={() => setField(o.value)}>
              {o.label}
            </button>
          ))}
        </div>
        {field === "all" && <div className="help">{t("qr.allHelp")}</div>}
      </div>
      <div className="qr-box">
        {error ? (
          <Alert kind="err">{error}</Alert>
        ) : qr ? (
          <svg className="qr" viewBox={`0 0 ${qr.size + 8} ${qr.size + 8}`} role="img" aria-label={t("qr.title")} shapeRendering="crispEdges">
            <rect width="100%" height="100%" fill="#fff" />
            <path d={path} fill="#000" />
          </svg>
        ) : (
          <span className="spin big" />
        )}
        <span className="qr-left">{t("qr.hideIn", { s: Math.max(0, left) })}</span>
      </div>
      <div className="note"><span className="tg" aria-hidden="true">#</span><div>{t("qr.help")}</div></div>
      <Alert kind="warn">{t("qr.warn")}</Alert>
    </Modal>
  );
}
