import { EditorState } from '@codemirror/state';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createTranslator } from '../../shared/i18n/index.js';
import { DEFAULT_SETTINGS, DEFAULT_PROJECT_SETTINGS, type AppSettings, type ProjectSettings } from '../../shared/settings.js';
import { DEFAULT_VIEW, type ViewSettings } from '../../shared/view.js';
import type { AppError, InitialState, LanguageState, MenuCommand, NewProjectInput, OpenedProject, PaneSizes, ProjectSummary, RecoveryEntry, Result } from '../../shared/ipc.js';
import { DEFAULT_TIMING, Session } from '../session/session.js';
import { editorExtensions } from '../source/editor.js';
import { matchShortcut } from '../visual/keys.js';
import { api, logError } from './api.js';
import { errorText, I18nProvider } from './i18n.js';
import { NewProjectDialog } from './NewProjectDialog.js';
import { RecoveryDialog } from './RecoveryDialog.js';
import { Welcome } from './Welcome.js';
import { Workspace } from './Workspace.js';

export function App() {
  const [init, setInit] = useState<InitialState | null>(null);
  const [language, setLanguage] = useState<LanguageState | null>(null);
  const [recent, setRecent] = useState<ProjectSummary[]>([]);
  const [opened, setOpened] = useState<OpenedProject | null>(null);
  const [href, setHref] = useState<string | null>(null);
  const [paneSizes, setPaneSizes] = useState<PaneSizes>([0.45, 0.3, 0.25]);
  const [view, setView] = useState<ViewSettings>(DEFAULT_VIEW);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [projectSettings, setProjectSettings] = useState<ProjectSettings>(DEFAULT_PROJECT_SETTINGS);
  // A new session starts with the current autosave setting.
  const autosaveRef = useRef(settings.autosave);
  useLayoutEffect(() => {
    autosaveRef.current = settings.autosave;
  }, [settings]);
  const [openError, setOpenError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);
  const [session, setSession] = useState<Session | null>(null);
  /** Drafts from an earlier session, offered before the workspace shows (§6.4); `null` until listed. */
  const [recovery, setRecovery] = useState<RecoveryEntry[] | null>(null);

  const translator = useMemo(() => createTranslator(language?.locale ?? 'en'), [language]);
  // New editor states get the current language's phrases.
  const translatorRef = useRef(translator);
  useLayoutEffect(() => {
    translatorRef.current = translator;
  }, [translator]);

  const applyOpen = useCallback((r: Result<OpenedProject> | null | undefined) => {
    if (!r?.ok) {
      setOpened(null);
      setHref(null);
      setSession(null);
      setRecovery(null);
      if (r) setOpenError(r.error);
      return;
    }
    const id = r.value.id;
    const createState = (doc: string) => EditorState.create({ doc, extensions: editorExtensions(translatorRef.current) });
    const s = new Session(id, api, createState, DEFAULT_TIMING, (m) => void api.log('warn', m).catch(() => undefined));
    s.setAutosave(autosaveRef.current);
    setSession(s);
    setProjectSettings(r.value.settings);
    setRecovery(null);
    setOpened(r.value);
    setHref(r.value.currentHref);
    setOpenError(null);
    api.listRecovery(id).then(setRecovery, (e: unknown) => {
      logError('list recovery', e);
      setRecovery([]);
    });
  }, []);

  // A replaced session stops its timers; it was settled before (see `leave`).
  useEffect(() => () => session?.dispose(), [session]);

  useEffect(() => {
    session?.setAutosave(settings.autosave);
  }, [session, settings]);

  const documentName = (h: string) => {
    const d = opened?.documents.find((x) => x.href === h);
    return d ? (d.title ?? d.fileName) : h;
  };

  /**
   * Before the project closes or changes: save every valid draft, snapshot the rest, and ask about the drafts
   * that are still not in the EPUB (§6.4). False: the person cancelled.
   */
  const leave = async (): Promise<boolean> => {
    if (!session) return true;
    let unsaved = await session.settle();
    if (unsaved.length === 0) return true;
    // Autosave off: the drafts are usually only waiting for Ctrl+S, so *Save* is offered first.
    const canSave = !session.autosaveOn && unsaved.some((h) => session.canSave(h));
    let choice = await api.askUnsavedDrafts(unsaved.map(documentName), canSave);
    if (choice === 'save') {
      await session.saveAll();
      unsaved = await session.settle();
      if (unsaved.length === 0) return true;
      // What is left can't be written (XML errors, a failed save, changed on disk).
      choice = await api.askUnsavedDrafts(unsaved.map(documentName), false);
    }
    if (choice === 'cancel') return false;
    if (choice === 'discard') await session.discardDrafts(unsaved);
    return true;
  };

  useEffect(() => {
    api.getInitialState().then(
      (s) => {
        setInit(s);
        setLanguage(s.language);
        setRecent(s.recent);
        setPaneSizes(s.paneSizes);
        setView(s.view);
        setSettings(s.settings);
        applyOpen(s.lastProject);
      },
      (e: unknown) => logError('initial state', e),
    );
    const off = [
      api.on('languageChanged', setLanguage),
      api.on('viewChanged', setView),
      api.on('settingsChanged', setSettings),
      api.on('projectSettingsChanged', setProjectSettings),
      api.on('recentChanged', setRecent),
      api.on('projectChanged', (r) => applyOpen(r)),
    ];
    return () => off.forEach((f) => f());
  }, [applyOpen]);

  useEffect(() => {
    if (href) void api.setCurrentDocument(href);
  }, [href]);

  useEffect(() => {
    document.documentElement.lang = translator.locale;
  }, [translator]);

  const create = async (input: NewProjectInput): Promise<AppError | null> => {
    if (!(await leave())) return null;
    const r = await api.createProject(input);
    if (!r.ok) return r.error;
    applyOpen(r);
    setNewProject(false);
    return null;
  };

  const close = async () => {
    if (!(await leave())) return;
    await api.closeProject();
    applyOpen(null);
  };

  const open = async (folder: string) => {
    if (!(await leave())) return;
    setBusy(recent.find((p) => p.path === folder)?.name ?? folder);
    try {
      applyOpen(await api.openProject(folder));
    } finally {
      setBusy(null);
    }
  };

  /** Save project as: main has chosen the folder; the drafts are settled first, then the copy is opened. */
  const saveAs = async (folder: string) => {
    if (!opened || !(await leave())) return;
    const r = await api.saveProjectAs(opened.id, folder);
    // A failure is shown by main (and the project stays open, unless only the copy's opening failed).
    if (r.ok) applyOpen(r);
  };

  // Menu commands; an effect event sees the current project without re-subscribing.
  const onCommand = useEffectEvent((c: MenuCommand) => {
    switch (c.type) {
      case 'newProject':
        setNewProject(true);
        return;
      case 'openProject':
        void open(c.path);
        return;
      case 'saveProjectAs':
        void saveAs(c.path);
        return;
      case 'closeProject':
        void close();
        return;
      case 'save':
        if (session && href) void session.save(href);
        return;
      case 'saveAll':
        void session?.saveAll();
        return;
      case 'nextDocument':
      case 'previousDocument':
        break;
      default:
        // Editing commands: handled by the workspace.
        return;
    }
    if (!opened || !href) return;
    const i = opened.documents.findIndex((d) => d.href === href);
    const next = opened.documents[c.type === 'nextDocument' ? i + 1 : i - 1];
    if (next) setHref(next.href);
  });
  useEffect(() => api.on('command', (c) => onCommand(c)), []);

  // Ctrl+S / Ctrl+Shift+S in every pane, layout-independent (§3.3); the File menu only shows them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const s = matchShortcut(e);
      if (s !== 'save' && s !== 'saveAll') return;
      e.preventDefault();
      onCommand({ type: s });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // The window is closing (§6.4): main waits for `closeWindow()`.
  const onCloseRequested = useEffectEvent(() => {
    leave().then(
      (ok) => {
        if (ok) void api.closeWindow();
      },
      (e: unknown) => {
        logError('close', e);
        void api.closeWindow();
      },
    );
  });
  useEffect(() => api.on('closeRequested', () => onCloseRequested()), []);

  const commitPaneSizes = (s: PaneSizes) => {
    setPaneSizes(s);
    void api.setPaneSizes(s);
  };

  if (!init || !language) return null;

  return (
    <I18nProvider translator={translator}>
      {opened && href && session ? (
        recovery === null ? null : recovery.length > 0 ? (
          <RecoveryDialog
            entries={recovery}
            documents={opened.documents}
            onRestore={(e) => {
              session.restore(e);
              setRecovery(recovery.filter((x) => x !== e));
            }}
            onDiscard={(e) => {
              void api.discardRecovery({ projectId: session.projectId, href: e.href });
              setRecovery(recovery.filter((x) => x !== e));
            }}
          />
        ) : (
          <Workspace
            key={opened.id}
            opened={opened}
            session={session}
            href={href}
            onNavigate={setHref}
            paneSizes={paneSizes}
            onPaneSizes={commitPaneSizes}
            view={view}
            autosave={settings.autosave}
            projectSettings={projectSettings}
          />
        )
      ) : (
        <Welcome
          recent={recent}
          error={openError ? errorText(translator, openError) : null}
          busy={busy}
          onNew={() => setNewProject(true)}
          onOpen={(folder) => void open(folder)}
          onRemove={(folder) => void api.removeRecent(folder).then(setRecent)}
        />
      )}
      {newProject && <NewProjectDialog onCreate={create} onCancel={() => setNewProject(false)} />}
    </I18nProvider>
  );
}
