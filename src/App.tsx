import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, BioStatus, CacheInfo, Release, errCode, errMsg, Info, isNetwork, KeyFile, KeyState, Library, LoginEvent, pickerOpen, Status, Vault, VaultTree } from "./api";
import { rich, useT } from "./i18n";
import { setThemePref, ThemePref } from "./theme";
import { Wizard } from "./components/Wizard";
import { KeysModal, VaultSheet } from "./components/Keys";
import { VaultBrowser } from "./components/VaultBrowser";
import { FolderPicker } from "./components/FolderPicker";
import { Modal } from "./components/Modal";
import { Alert, Check, Note, Segmented } from "./components/ui";
import {
  Avatar, Bar, Boot, BootLine, Level, LogLine, LogPanel, mix, now, pad2, reducedMotion, ScrambleTitle, StatusLine, SwipeBack, ToastItem, Toasts, useBoot,
  useCountdown,
} from "./components/Console";
import { IconDownload, IconEdit, IconFingerprint, IconKey, IconTrash, IconLock, IconRefresh, IconSettings, IconStar, IconX } from "./components/Icons";

type Phase = "loading" | "wizard" | "locked" | "ready";

/** Sin actividad durante este tiempo, se bloquea. */
const AUTO_LOCK_MS = 3 * 60 * 1000;
/**
 * En segundo plano se bloquea pasado este margen: da tiempo a pegar en otra app lo copiado y volver sin
 * escribir otra vez la maestra.
 */
const BACKGROUND_GRACE_MS = 30 * 1000;
/** Errores al abrir un vault que se arreglan eligiendo otro fichero de clave. */
const KEY_ERRORS = ["vaultKeyMissing", "vaultWrongKey", "vaultKeyfile", "vaultNoCredentials"];

// Preferencias de este móvil que no son secretas (en el almacenamiento del WebView).
function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writePref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* sin almacenamiento: no pasa nada */
  }
}
const UPDATE_CHECKS = "kp.checkUpdates";
const UPDATE_CHECKED_AT = "kp.updateCheckedAt";
const UPDATE_IGNORED = "kp.ignoredUpdate";
/** Como mucho una consulta a GitHub al día. */
const UPDATE_EVERY_MS = 24 * 60 * 60 * 1000;

const fmtBytes = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Qué fichero de clave tocaría en automático (misma regla que en Rust), para explicarlo en la ficha. */
function autoKey(v: Vault, keys: KeyFile[]): KeyState {
  if (v.key.mode === "auto") return v.key;
  const none: KeyState = { mode: "auto", id: null, name: null, by: null, missing: false };
  if (!v.keyfile) return none;
  const byName = keys.find((k) => k.name.toLowerCase() === v.keyfile!.toLowerCase());
  const k = byName ?? keys.find((x) => x.isDefault);
  return k ? { ...none, id: k.id, name: k.name, by: byName ? "name" : "default" } : { ...none, missing: true };
}

/** Campo de contraseña de consola: puntos y cursor de bloque; el `<input>` real va encima, transparente. */
function PwLine({ value, onChange, disabled, autoFocus, ariaLabel, invalid }: {
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  autoFocus?: boolean;
  ariaLabel: string;
  invalid?: boolean;
}) {
  const t = useT();
  const [focus, setFocus] = useState(false);
  return (
    <label className="pwl">
      <span className="who">{t("c.password")}</span>
      <span className="dots">{"•".repeat(Math.min(value.length, 18))}</span>
      {focus && !disabled && <span className="cur" aria-hidden="true" />}
      <input
        className="ghost"
        type="password"
        autoComplete="off"
        autoFocus={autoFocus}
        enterKeyHint="go"
        aria-label={ariaLabel}
        aria-invalid={invalid || undefined}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocus(true)}
        onBlur={() => setFocus(false)}
      />
    </label>
  );
}

/**
 * Pantalla de desbloqueo. Si la maestra cambió en Windows, pide la otra (la nueva o la anterior, según la que se
 * escribió) y actualiza el móvil sin repetir el asistente.
 */
function Unlock({ onUnlocked, notice, version, idle }: {
  onUnlocked: (v: Vault[], rekeyed: boolean) => void;
  notice: string | null;
  version: string;
  /** Se bloqueó por inactividad (no es el arranque). */
  idle: boolean;
}) {
  const t = useT();
  const [pw, setPw] = useState("");
  const [phase, setPhase] = useState<"idle" | "busy" | "err" | "ok">("idle");
  const [shake, setShake] = useState<"sa" | "sb" | "">("");
  const [tries, setTries] = useState(0);
  const [echo, setEcho] = useState<string[]>([]);
  const [ulog, setUlog] = useState<BootLine[]>([]);
  const [bio, setBio] = useState(false);
  // `new`: se escribió la anterior y falta la nueva; `old`: al revés.
  const [mode, setMode] = useState<"normal" | "new" | "old">("normal");

  const bootLines = useMemo<BootLine[]>(() => {
    const l: BootLine[] = [
      { lvl: "ok", txt: t("c.bootStart", { v: version || "…" }) },
      { lvl: "ok", txt: t("c.bootConfig") },
    ];
    if (bio) l.push({ lvl: "ok", txt: t("c.bootBio") });
    if (idle) l.push({ lvl: "warn", txt: t("c.bootIdle") });
    l.push({ lvl: "info", txt: t("c.bootWait") });
    return l;
  }, [t, version, bio, idle]);
  const booted = useBoot(bootLines);

  const log = (lvl: Level, txt: string) => setUlog((u) => [...u, { lvl, txt }].slice(-2));

  const fail = (msg: string) => {
    setPhase("err");
    setTries((n) => n + 1);
    // Alterna la animación para que vuelva a vibrar en fallos seguidos.
    setShake((s) => (s === "sa" ? "sb" : "sa"));
    log("err", msg);
  };

  const failed = (e: unknown) => {
    const code = errCode(e);
    if (code === "masterChanged" || code === "masterNew") {
      setMode(code === "masterChanged" ? "new" : "old");
      setPhase("idle");
      setPw("");
      setEcho([]);
      log("warn", t("c.bootRekey"));
      return;
    }
    fail(errMsg(e));
  };

  // Éxito: «Acceso concedido» un instante y a la lista.
  const granted = (v: Vault[], rekeyed: boolean) => {
    setPhase("ok");
    log("ok", t("c.granted"));
    window.setTimeout(() => onUnlocked(v, rekeyed), reducedMotion() ? 0 : 400);
  };

  const tryBio = useCallback(async () => {
    setPhase("busy");
    log("info", t("c.busy"));
    try {
      const v = await api.bioUnlock(t("unlock.bioTitle"), t("unlock.bioCancel"));
      if (v) granted(v, false);
      else setPhase("idle");
    } catch (e) {
      failed(e);
      if (errCode(e) === "bioInvalidated") setBio(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onUnlocked, t]);

  // Con la huella activada se pide sola al aparecer (o al volver a la app si se bloqueó en segundo plano).
  useEffect(() => {
    let done = false;
    const go = () => {
      if (done || document.visibilityState !== "visible") return;
      done = true;
      tryBio();
    };
    api.bioStatus().then((s) => {
      if (!s.enabled || !s.available) return;
      setBio(true);
      go();
    }).catch(() => {});
    document.addEventListener("visibilitychange", go);
    return () => document.removeEventListener("visibilitychange", go);
  }, [tryBio]);

  function onPw(v: string) {
    // Eco decorativo: 2 dígitos hex aleatorios por carácter. No dice nada de la contraseña.
    setEcho((ec) => {
      const next = ec.slice(0, v.length);
      while (next.length < v.length) next.push(Math.floor(Math.random() * 256).toString(16).padStart(2, "0"));
      return next;
    });
    setPw(v);
    if (phase === "err") setPhase("idle");
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (phase === "busy" || phase === "ok" || !pw) return;
    setPhase("busy");
    log("info", t("c.busy"));
    try {
      const rekeying = mode !== "normal";
      const v = rekeying ? await api.rekey(pw) : await api.unlock(pw);
      setPw("");
      setEcho([]);
      granted(v, rekeying);
    } catch (err) {
      // Si caducó lo escrito antes (se bloqueó entre medias), se vuelve a empezar.
      if (errCode(err) === "rekeyExpired") setMode("normal");
      failed(err);
    }
  }

  const busy = phase === "busy" || phase === "ok";
  const title =
    phase === "ok" ? t("c.titleGranted") : phase === "err" ? t("c.titleDenied") : mode !== "normal" ? t("c.titleRekey") : t("c.titleLocked");

  return (
    <>
      <form className="lk" onSubmit={submit}>
        <Boot lines={[...booted, ...ulog]} />
        <ScrambleTitle text={title} k={`${phase}-${tries}-${mode}`} />
        <p className="lede">{rich(t(mode === "new" ? "unlock.rekeyNew" : mode === "old" ? "unlock.rekeyOld" : "unlock.lede"))}</p>
        {mode === "normal" && notice && <div className="lk-notice"><Alert kind="warn">{notice}</Alert></div>}
        <div className={`pn auth ${phase === "err" ? `err ${shake}` : phase === "ok" ? "ok" : ""} ${busy ? "dis" : ""}`}>
          <span className="lg">{t("c.auth")}</span>
          <span className="cmdl"><b>kp@android</b>:~$ {mode === "normal" ? "unlock --master" : mode === "new" ? "rekey --new" : "rekey --old"}</span>
          <PwLine
            value={pw}
            onChange={onPw}
            disabled={busy}
            autoFocus={mode !== "normal"}
            invalid={phase === "err"}
            ariaLabel={t(mode === "new" ? "unlock.newMaster" : mode === "old" ? "unlock.oldMaster" : "unlock.master")}
          />
          <span className="echo" aria-hidden="true">{echo.length ? `0x ${echo.slice(-16).join(" ")}` : "0x — — — —"}</span>
        </div>
        <button className={`go ${phase === "busy" ? "busy" : ""}`} disabled={!pw && phase !== "busy"}>
          <span>{phase === "busy" ? t("c.busyBtn") : mode === "normal" ? t("c.unlockBtn") : t("c.rekeyBtn")}</span>
          <span>⏎</span>
        </button>
        {mode !== "normal" && (
          <button type="button" className="btn ghost btn-block lk-extra" onClick={() => {
            api.lock(false).catch(() => {});
            setMode("normal");
            setPw("");
            setEcho([]);
            setPhase("idle");
          }}>{t("common.cancel")}</button>
        )}
        {bio && mode === "normal" && (
          <button type="button" className="btn btn-block lk-extra" onClick={tryBio} disabled={busy}>
            <IconFingerprint className="s16" /> {t("c.bioBtn")}
          </button>
        )}
      </form>
      <StatusLine screen="lock">
        <span className="sg">{t("c.tries", { n: tries })}</span>
        <span className={phase === "ok" ? "sg ok glow" : phase === "err" ? "sg err" : "sg b blink"}>
          <span className="d" />
          {phase === "ok" ? t("c.openSl") : phase === "err" ? t("c.deniedSl") : t("c.locked")}
        </span>
      </StatusLine>
    </>
  );
}

function Settings({ version, keyCount, onClose, onReset, onKeys, onFolder, onCheckUpdate, toast }: {
  version: string;
  onCheckUpdate: () => Promise<void>;
  keyCount: number;
  onClose: () => void;
  onReset: () => void;
  onKeys: () => void;
  onFolder: () => void;
  toast: (m: string, k?: "ok" | "error") => void;
}) {
  const t = useT();
  const [info, setInfo] = useState<Info | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [bio, setBio] = useState<BioStatus | null>(null);
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [cacheConfirm, setCacheConfirm] = useState(false);
  const [updates, setUpdates] = useState(() => readPref(UPDATE_CHECKS) !== "0");
  const [checking, setChecking] = useState(false);
  const [bioPw, setBioPw] = useState("");
  const [bioBusy, setBioBusy] = useState(false);
  const [theme, setTheme] = useState<ThemePref>(() => {
    try {
      const v = localStorage.getItem("kp.theme");
      return v === "light" || v === "dark" ? v : "system";
    } catch {
      return "system";
    }
  });

  useEffect(() => {
    api.info().then(setInfo).catch(() => {});
    api.bioStatus().then(setBio).catch(() => {});
    api.cacheInfo().then(setCache).catch(() => {});
    const un = listen<LoginEvent>("login", ({ payload }) => {
      if (payload.account) {
        toast(t("wiz.signedAs", { name: payload.account.upn }).replace(/<\/?b>/g, ""));
        api.info().then(setInfo).catch(() => {});
      } else toast(errMsg(payload.error), "error");
    });
    return () => {
      un.then((f) => f());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const when = info?.syncedAt ? new Date(info.syncedAt * 1000).toLocaleString() : t("set.never");

  async function enableBio(e: FormEvent) {
    e.preventDefault();
    setBioBusy(true);
    try {
      if (await api.bioEnable(bioPw, t("set.bioTitle"), t("common.cancel"))) {
        setBio({ available: true, enabled: true });
        toast(t("set.bioEnabled"));
      }
      setBioPw("");
    } catch (err) {
      toast(errMsg(err), "error");
    } finally {
      setBioBusy(false);
    }
  }

  async function disableBio() {
    await api.bioDisable().catch(() => {});
    setBio((b) => (b ? { ...b, enabled: false } : b));
  }

  async function backup() {
    setSaving(true);
    try {
      const name = await api.backupSave();
      if (name) toast(t("set.backupSaved", { name }));
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={t("set.title")} command="config" onClose={onClose}>
      <div className="section">
        <div className="kv"><span>{t("set.account")}</span><b>{info?.account.upn ?? "…"}</b></div>
        <div className="kv-edit">
          <div className="kv"><span>{t("set.folder")}</span><b>{info?.folder ?? "…"}</b></div>
          <button className="btn btn-icon plain" onClick={onFolder} aria-label={t("set.folderChange")}><IconEdit className="s16" /></button>
        </div>
        <div className="kv"><span>{t("set.data")}</span><b>{info?.dataFile ?? "…"}</b></div>
        <div className="kv"><span>{t("set.synced")}</span><b>{when}</b></div>
        <div className="btns">
          <button className="btn btn-secondary btn-sm" onClick={() => api.login().catch((e) => toast(errMsg(e), "error"))}>{t("set.relogin")}</button>
        </div>
      </div>
      <div className="section">
        <div className="section-title">{t("set.bio")}</div>
        {!bio ? null : !bio.available ? (
          <Note>{t("set.bioUnavailable")}</Note>
        ) : bio.enabled ? (
          <>
            <div className="kv"><span>{t("set.bio")}</span><b>{t("set.bioOn")}</b></div>
            <div className="btns">
              <button className="btn btn-secondary btn-sm" onClick={disableBio}>{t("set.bioDisable")}</button>
            </div>
          </>
        ) : (
          <form className="section" onSubmit={enableBio}>
            <Note>{t("set.bioHelp")}</Note>
            <div className="input">
              <IconKey className="s16" />
              <input className="input-el" type="password" autoComplete="off" placeholder={t("set.bioMaster")} value={bioPw} onChange={(e) => setBioPw(e.target.value)} />
            </div>
            <div className="btns">
              <button className="btn btn-secondary btn-sm" disabled={!bioPw || bioBusy}>
                {bioBusy ? <span className="spin" /> : <IconFingerprint className="s14" />} {t("set.bioEnable")}
              </button>
            </div>
          </form>
        )}
      </div>
      <div className="section">
        <div className="section-title">{t("set.cache")}</div>
        <div className="kv">
          <span>{t("set.cacheStored")}</span>
          <b>{cache ? (cache.count === 0 ? t("set.cacheNone") : t("set.cacheCount", { n: cache.count, size: fmtBytes(cache.bytes) })) : "…"}</b>
        </div>
        <div className="label">{t("set.cacheDays")}</div>
        <Segmented
          label={t("set.cacheDays")}
          value={String(cache?.days ?? 30)}
          onChange={(v) => api.setCacheDays(Number(v)).then(setCache).catch((e) => toast(errMsg(e), "error"))}
          options={[
            { value: "7", label: t("set.cacheDaysN", { n: 7 }) },
            { value: "30", label: t("set.cacheDaysN", { n: 30 }) },
            { value: "90", label: t("set.cacheDaysN", { n: 90 }) },
            { value: "0", label: t("set.cacheNever") },
          ]}
        />
        <Note>{t("set.cacheHelp")}</Note>
        <div className="btns">
          {cacheConfirm ? (
            <>
              <button className="btn btn-danger-solid btn-sm" onClick={async () => {
                setCacheConfirm(false);
                try {
                  setCache(await api.cacheClear());
                  toast(t("set.cacheCleared"));
                } catch (e) {
                  toast(errMsg(e), "error");
                }
              }}>{t("set.cacheClearConfirm")}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setCacheConfirm(false)}>{t("common.cancel")}</button>
            </>
          ) : (
            <button className="btn btn-danger btn-sm" disabled={!cache || cache.count === 0} onClick={() => setCacheConfirm(true)}>
              <IconTrash className="s14" /> {t("set.cacheClear")}
            </button>
          )}
        </div>
      </div>
      <div className="section">
        <div className="section-title">{t("set.keys")}</div>
        <div className="kv"><span>{t("set.keysHere")}</span><b>{keyCount}</b></div>
        <div className="btns">
          <button className="btn btn-secondary btn-sm" onClick={onKeys}><IconKey className="s14" /> {t("set.keysManage")}</button>
        </div>
      </div>
      <div className="section">
        <div className="section-title">{t("set.backup")}</div>
        <Note>{t("set.backupHelp")}</Note>
        <div className="btns">
          <button className="btn btn-secondary btn-sm" onClick={backup} disabled={saving}>
            {saving ? <span className="spin" /> : <IconDownload className="s14" />} {t("set.backupSave")}
          </button>
        </div>
      </div>
      <div className="section">
        <div className="section-title">{t("set.appearance")}</div>
        <Segmented
          label={t("set.appearance")}
          value={theme}
          onChange={(v) => {
            setTheme(v);
            setThemePref(v);
          }}
          options={[
            { value: "system", label: t("set.themeSystem") },
            { value: "light", label: t("set.themeLight") },
            { value: "dark", label: t("set.themeDark") },
          ]}
        />
      </div>
      <div className="section">
        <div className="section-title">{t("set.updates")}</div>
        <Check checked={updates} onChange={(v) => {
          setUpdates(v);
          writePref(UPDATE_CHECKS, v ? null : "0");
        }}>{t("set.updatesAuto")}</Check>
        <div className="help">{t("set.updatesHelp")}</div>
        <div className="btns">
          <button className="btn btn-secondary btn-sm" disabled={checking} onClick={async () => {
            setChecking(true);
            await onCheckUpdate();
            setChecking(false);
          }}>
            {checking ? <span className="spin" /> : <IconRefresh className="s14" />} {t("set.updatesCheck")}
          </button>
        </div>
      </div>
      <div className="section">
        <div className="section-title">{t("set.reset")}</div>
        <Note>{t("set.resetHelp")}</Note>
        <div className="btns">
          {confirm ? (
            <>
              <button className="btn btn-danger-solid btn-sm" onClick={onReset}>{t("set.resetConfirm")}</button>
              <button className="btn btn-ghost btn-sm" onClick={() => setConfirm(false)}>{t("common.cancel")}</button>
            </>
          ) : (
            <button className="btn btn-danger btn-sm" onClick={() => setConfirm(true)}>{t("set.reset")}</button>
          )}
        </div>
        <div className="help">{t("set.version", { v: version })}</div>
      </div>
    </Modal>
  );
}

/**
 * Progreso de la apertura. El proceso real no informa de su avance: sube deprisa al principio y se frena antes del
 * 100 % (indeterminado en la práctica) hasta que termina.
 */
function useOpeningProgress(active: boolean): number {
  const [p, setP] = useState(0);
  useEffect(() => {
    if (!active) {
      setP(0);
      return;
    }
    const t0 = Date.now();
    const id = window.setInterval(() => setP(Math.min(0.94, 1 - Math.exp(-(Date.now() - t0) / 700))), 45);
    return () => window.clearInterval(id);
  }, [active]);
  return p;
}

const ASCII = "┌──────────────┐\n│  ∅   .kdbx   │\n└──────────────┘";

export default function App() {
  const t = useT();
  const [phase, setPhase] = useState<Phase>("loading");
  const [status, setStatus] = useState<Status | null>(null);
  const [vaults, setVaults] = useState<Vault[]>([]);
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [settings, setSettings] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [log, setLog] = useState<LogLine[]>([]);
  // Sin conexión con OneDrive en la última sincronización.
  const [netDown, setNetDown] = useState(false);
  // La pantalla de bloqueo viene de la inactividad (no del arranque).
  const [idleLocked, setIdleLocked] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [keys, setKeys] = useState<KeyFile[]>([]);
  const [keysOpen, setKeysOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [libBusy, setLibBusy] = useState(false);
  const [browsing, setBrowsing] = useState<{ vault: Vault; tree: VaultTree; offline: boolean } | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [unlockNotice, setUnlockNotice] = useState<string | null>(null);
  const [update, setUpdate] = useState<Release | null>(null);
  const seq = useRef(0);

  /** Línea en el panel «registro». */
  const addLog = useCallback((lvl: Level, msg: string) => {
    setLog((l) => [...l, { id: ++seq.current, t: now(), lvl, msg }].slice(-6));
  }, []);

  /** Aviso (y su línea en el registro). Se apilan; éxito 4 s, error 7 s. */
  const showToast = useCallback(
    (msg: string, kind: "ok" | "error" = "ok") => {
      const k: "ok" | "err" = kind === "error" ? "err" : "ok";
      setToasts((ts) => [...ts, { id: ++seq.current, kind: k, msg }].slice(-3));
      addLog(k, msg);
    },
    [addLog],
  );
  const closeToast = useCallback((id: number) => setToasts((ts) => ts.filter((x) => x.id !== id)), []);

  const refreshStatus = useCallback(async () => {
    const s = await api.status();
    setStatus(s);
    setPhase(!s.configured ? "wizard" : s.unlocked ? "ready" : "locked");
  }, []);

  useEffect(() => {
    refreshStatus().catch(() => setPhase("wizard"));
  }, [refreshStatus]);

  /** `clearClipboard`: no al bloquear por salir de la app (lo copiado es para pegarlo en otra). */
  const lock = useCallback(async (clearClipboard = true, idle = false) => {
    await api.lock(clearClipboard).catch(() => {});
    setIdleLocked(idle);
    setLog([]);
    setNetDown(false);
    setBrowsing(null);
    setOpening(null);
    setVaults([]);
    setQuery("");
    setTag(null);
    setSettings(false);
    setSelected(null);
    setKeys([]);
    setKeysOpen(false);
    setFolderOpen(false);
    setPhase((p) => (p === "ready" ? "locked" : p));
  }, []);

  // En segundo plano se bloquea pasado el margen (y se descarta la lista). Durante el asistente no: hay que ir al
  // navegador. Con el selector de ficheros abierto tampoco: también pasa la app a segundo plano.
  useEffect(() => {
    if (phase !== "ready") return;
    let hiddenAt = 0;
    let bgTimer = 0;
    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (pickerOpen()) return;
        hiddenAt = Date.now();
        // Puede no dispararse con la app en segundo plano: por eso también se comprueba al volver.
        bgTimer = window.setTimeout(() => lock(false, true), BACKGROUND_GRACE_MS);
      } else {
        window.clearTimeout(bgTimer);
        if (hiddenAt && Date.now() - hiddenAt >= BACKGROUND_GRACE_MS) lock(false, true);
        hiddenAt = 0;
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    const idleLock = () => lock(true, true);
    let timer = window.setTimeout(idleLock, AUTO_LOCK_MS);
    const reset = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(idleLock, AUTO_LOCK_MS);
    };
    const events = ["pointerdown", "keydown", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(bgTimer);
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [phase, lock]);

  const sync = useCallback(
    async (manual: boolean) => {
      setSyncing(true);
      try {
        const r = await api.sync();
        setVaults(r.vaults);
        setNetDown(false);
        if (r.changed) showToast(t("sync.updated"));
        else if (manual) showToast(t("sync.same"));
        else addLog("ok", t("sync.same"));
      } catch (e) {
        if (errCode(e) === "masterChangedSync") {
          // Rust ya guardó el fichero nuevo y cerró la sesión: al desbloquear se pedirá la maestra nueva.
          setUnlockNotice(t("unlock.changedSync"));
          lock(false);
        } else if (isNetwork(e)) {
          setNetDown(true);
          if (manual) showToast(t("sync.offline"), "error");
          else addLog("warn", t("sync.offline"));
        } else showToast(errMsg(e), "error");
      } finally {
        setSyncing(false);
      }
    },
    [showToast, addLog, t, lock],
  );

  // Versión nueva: al desbloquear, como mucho una vez al día (o a mano desde Ajustes).
  const checkUpdate = useCallback(
    async (manual: boolean) => {
      if (!manual) {
        if (readPref(UPDATE_CHECKS) === "0") return;
        if (Date.now() - Number(readPref(UPDATE_CHECKED_AT) ?? 0) < UPDATE_EVERY_MS) return;
      }
      try {
        const r = await api.checkUpdate();
        writePref(UPDATE_CHECKED_AT, String(Date.now()));
        if (r && (manual || readPref(UPDATE_IGNORED) !== r.version)) setUpdate(r);
        else if (manual) showToast(t("update.latest"));
      } catch (e) {
        if (manual) showToast(errMsg(e), "error");
      }
    },
    [showToast, t],
  );

  const applyLib = (l: Library) => {
    setKeys(l.keys);
    setVaults(l.vaults);
  };

  // Acciones sobre la biblioteca: todas devuelven la biblioteca y la lista actualizadas.
  const libAction = useCallback(
    async (f: () => Promise<Library>, ok?: (l: Library) => string | null) => {
      setLibBusy(true);
      try {
        const l = await f();
        setKeys(l.keys);
        setVaults(l.vaults);
        const msg = ok?.(l);
        if (msg) showToast(msg);
      } catch (e) {
        showToast(errMsg(e), "error");
      } finally {
        setLibBusy(false);
      }
    },
    [showToast],
  );
  const importKey = () => libAction(api.keyImport, (l) => (l.added ? t("keys.added", { name: l.added }) : null));

  const openVault = async (v: Vault) => {
    if (opening) return;
    setOpening(v.id);
    addLog("info", t("c.logOpening", { name: v.client }));
    const t0 = Date.now();
    try {
      const r = await api.openVault(v.id);
      // Un mínimo para que la animación de apertura se perciba.
      const wait = (reducedMotion() ? 0 : 600) - (Date.now() - t0);
      if (wait > 0) await new Promise((ok) => window.setTimeout(ok, wait));
      addLog("ok", t("c.logOpened", { name: v.client }));
      setBrowsing({ vault: v, tree: r.tree, offline: r.offline });
    } catch (e) {
      showToast(errMsg(e), "error");
      // Si es cosa del fichero de clave, se abre su ficha para elegir otro.
      if (KEY_ERRORS.includes(errCode(e) ?? "")) setSelected(v.id);
    } finally {
      setOpening(null);
    }
  };

  const closeVault = () => {
    api.closeVault().catch(() => {});
    if (browsing) addLog("info", t("c.logClosed", { name: browsing.vault.client }));
    setBrowsing(null);
    // El vault recién usado sube en la lista.
    api.keys().then(applyLib).catch(() => {});
  };

  const unlocked = (v: Vault[], rekeyed = false) => {
    setVaults(v);
    setPhase("ready");
    setUnlockNotice(null);
    addLog("ok", t("c.logSession"));
    addLog("ok", t("c.logLoaded", { n: v.length }));
    if (rekeyed) showToast(t("unlock.rekeyed"));
    checkUpdate(false);
    api.keys().then(applyLib).catch(() => {});
    // Busca cambios en OneDrive en segundo plano; la lista ya se ve con la copia local.
    sync(false);
  };

  const tags = useMemo(() => {
    const m = new Map<string, { label: string; n: number }>();
    vaults.forEach((v) => v.tags.forEach((x) => {
      const k = x.toLowerCase();
      m.set(k, { label: m.get(k)?.label ?? x, n: (m.get(k)?.n ?? 0) + 1 });
    }));
    return [...m.values()].sort((a, b) => a.label.localeCompare(b.label));
  }, [vaults]);

  const q = norm(query.trim());
  const filtered = vaults.filter(
    (v) => (!q || norm(v.client).includes(q) || norm(v.file).includes(q)) && (!tag || v.tags.some((x) => x.toLowerCase() === tag.toLowerCase())),
  );
  const filtering = !!q || !!tag;
  const prog = useOpeningProgress(!!opening);
  const countdown = useCountdown(AUTO_LOCK_MS, phase === "ready");
  const offline = netDown || !!browsing?.offline;
  const selectedVault = vaults.find((v) => v.id === selected) ?? null;

  let body;
  let path = "~/";
  if (phase === "loading") body = <div className="empty"><span className="spin big" /></div>;
  else if (phase === "wizard") {
    path = "~/init";
    body = <Wizard onDone={(v) => { refreshStatus(); unlocked(v); }} />;
  } else if (phase === "locked") {
    path = "~/lock";
    body = <Unlock onUnlocked={unlocked} notice={unlockNotice} version={status?.version ?? ""} idle={idleLocked} />;
  } else if (browsing) {
    path = `~/vaults/${browsing.vault.client.toLowerCase().replace(/\s+/g, "-")}`;
    body = <VaultBrowser vault={browsing.vault} tree={browsing.tree} offline={browsing.offline} onBack={closeVault} notify={showToast} />;
  } else {
    path = "~/vaults";
    body = (
      <>
        {update && (
          <div className="update-bar">
            <span className="tg">[ .. ]</span>
            <span className="tx">{t("update.available", { v: update.version })}</span>
            <button className="btn btn-link" onClick={() => api.openLink(update.url).catch((e) => showToast(errMsg(e), "error"))}>{t("update.see")}</button>
            <button className="tb" aria-label={t("update.ignore")} onClick={() => {
              writePref(UPDATE_IGNORED, update.version);
              setUpdate(null);
            }}><IconX /></button>
          </div>
        )}
        <label className="pn srch">
          <span className="lg">{t("c.search")}</span>
          <span className="ps glow" aria-hidden="true">kp&gt;</span>
          <span className="ps2" aria-hidden="true">find</span>
          <input type="search" enterKeyHint="search" placeholder={t("c.searchPh")} value={query} disabled={vaults.length === 0}
            aria-label={t("search.placeholder")} onChange={(e) => setQuery(e.target.value)} />
          {query && <button className="tb" onClick={() => setQuery("")} aria-label={t("search.clear")}><IconX /></button>}
        </label>

        <div className="pn lst">
          <span className="lg">{t("c.vaults")}</span>
          <span className="lg r">
            {filtering
              ? rich(t("c.countOf", { n: `<b>${pad2(filtered.length)}</b>`, total: pad2(vaults.length) }))
              : rich(t(vaults.length === 1 ? "c.countClient" : "c.countClients", { n: `<b>${pad2(vaults.length)}</b>` }))}
          </span>
          {tags.length > 0 && (
            <div className="tagbar" role="group" aria-label={t("list.tagFilter")}>
              <button className={`tagchip ${tag ? "" : "on"}`} onClick={() => setTag(null)}>{t("list.tagAll")}</button>
              {tags.map((x) => {
                const on = tag?.toLowerCase() === x.label.toLowerCase();
                return (
                  <button key={x.label} className={`tagchip ${on ? "on" : ""}`} onClick={() => setTag(on ? null : x.label)}>
                    {x.label} <span className="n">{x.n}</span>
                  </button>
                );
              })}
            </div>
          )}
          {vaults.length === 0 ? (
            <div className="empty">
              <pre className="ascii glow" aria-hidden="true">{ASCII}</pre>
              <p className="lede">{t("list.empty")}</p>
            </div>
          ) : filtered.length === 0 ? (
            <div className="list">
              <div className="nores">
                <span className="e">{t("c.noMatch")}</span>
                <span>{query.trim() ? t("c.noMatchQ", { q: query.trim() }) : t("c.noMatchTag", { tag: tag ?? "" })}</span>
                <button onClick={() => { setQuery(""); setTag(null); }}>{t("c.clear")}</button>
              </div>
            </div>
          ) : (
            <div className="list" role="list" aria-label={t("c.listLabel")}>
              {filtered.map((v) => {
                const isOpening = opening === v.id;
                let label = v.client;
                if (isOpening && !reducedMotion()) {
                  const [a, b] = mix(v.client, Math.floor(prog * v.client.length));
                  label = a + b;
                }
                return (
                  <div key={v.id} role="listitem" className={`r tall ${isOpening ? "opening" : opening ? "off" : ""}`}>
                    <button className="rm" onClick={() => openVault(v)} disabled={!!opening} aria-label={t("vault.opening", { name: v.client })}>
                      <span className="car" aria-hidden="true">▸</span>
                      <Avatar name={v.client} />
                      <span className="row-text">
                        <span className="nm">{label}</span>
                        {v.key.missing ? (
                          <span className="row-sub warn">[FAIL] {t("list.keyMissing", { name: v.keyfile ?? "" })}</span>
                        ) : (
                          <span className="row-sub">{v.file}{v.key.name ? ` · ${t("list.keyfile", { name: v.key.name })}` : ""}</span>
                        )}
                      </span>
                      {v.tags.length > 0 && !isOpening && (
                        <span className="row-tags">
                          <span className="tag-badge">{v.tags[0]}</span>
                          {v.tags.length > 1 && <span className="tag-badge more">+{v.tags.length - 1}</span>}
                        </span>
                      )}
                      {v.favorite && !isOpening && <span className="row-fav" aria-label="★"><IconStar /></span>}
                      {isOpening && <span className="st">{pad2(Math.round(prog * 100))}%</span>}
                    </button>
                    <button className={`ed ${v.key.missing ? "warn" : ""}`} onClick={() => setSelected(v.id)} aria-label={t("vault.keySettings")} disabled={!!opening}>
                      <IconKey />
                    </button>
                    {isOpening && <span className="pbar" style={{ width: `${Math.round(prog * 100)}%` }} />}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <LogPanel lines={log} />

        <div className="keys">
          <button className="k pri" onClick={() => sync(true)} disabled={syncing}>
            <kbd>{syncing ? <span className="spin" /> : <IconRefresh />}</kbd>{t("c.keySync")}
          </button>
          <button className="k" onClick={() => setSettings(true)}><kbd><IconSettings /></kbd>{t("c.keySettings")}</button>
          <button className="k" onClick={() => lock()}><kbd><IconLock /></kbd>{t("c.keyLock")}</button>
        </div>

        {selectedVault && (
          <VaultSheet
            vault={selectedVault}
            keys={keys}
            auto={autoKey(selectedVault, keys)}
            busy={libBusy}
            onClose={() => setSelected(null)}
            onChoose={(choice) => libAction(() => api.vaultKey(selectedVault.id, choice))}
            onImport={importKey}
            onOpen={() => {
              const v = selectedVault;
              setSelected(null);
              openVault(v);
            }}
          />
        )}
        {folderOpen && (
          <FolderPicker
            onClose={() => setFolderOpen(false)}
            onPick={async (f) => {
              try {
                const info = await api.setFolder(f.id);
                setFolderOpen(false);
                showToast(t("set.folderChanged", { path: info.folder }));
              } catch (e) {
                showToast(errMsg(e), "error");
              }
            }}
          />
        )}
        {keysOpen && (
          <KeysModal
            keys={keys}
            busy={libBusy}
            onClose={() => setKeysOpen(false)}
            onImport={importKey}
            onDefault={(id) => libAction(() => api.keyDefault(id))}
            onDelete={(id) => libAction(() => api.keyDelete(id), () => t("keys.deleted"))}
          />
        )}
        {settings && status && (
          <Settings
            version={status.version}
            keyCount={keys.length}
            toast={showToast}
            onKeys={() => {
              setSettings(false);
              setKeysOpen(true);
            }}
            onFolder={() => {
              setSettings(false);
              setFolderOpen(true);
            }}
            onCheckUpdate={() => checkUpdate(true)}
            onClose={() => setSettings(false)}
            onReset={async () => {
              await api.reset().catch(() => {});
              setSettings(false);
              setVaults([]);
              setPhase("wizard");
            }}
          />
        )}
      </>
    );
  }

  return (
    <div className="win app-win mobile">
      <span className="crt" aria-hidden="true" />
      <Bar path={path} />
      {body}
      {phase === "ready" && (
        <StatusLine screen={browsing ? "vault" : "vaults"}>
          <span className="sg">⏱ {countdown}</span>
          {offline && <span className="sg err">{t("c.offline")}</span>}
          <span className="sg ok"><span className="d" />{t("c.session")}</span>
        </StatusLine>
      )}
      <Toasts items={toasts} onClose={closeToast} />
      <SwipeBack />
    </div>
  );
}
