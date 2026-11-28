import { useCallback, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { createTranslator } from '../../shared/i18n/index.js';
import type { AppError, InitialState, LanguageState, MenuCommand, NewProjectInput, OpenedProject, PaneSizes, ProjectSummary, Result } from '../../shared/ipc.js';
import { api, logError } from './api.js';
import { errorText, I18nProvider } from './i18n.js';
import { NewProjectDialog } from './NewProjectDialog.js';
import { Welcome } from './Welcome.js';
import { Workspace } from './Workspace.js';

export function App() {
  const [init, setInit] = useState<InitialState | null>(null);
  const [language, setLanguage] = useState<LanguageState | null>(null);
  const [recent, setRecent] = useState<ProjectSummary[]>([]);
  const [opened, setOpened] = useState<OpenedProject | null>(null);
  const [href, setHref] = useState<string | null>(null);
  const [paneSizes, setPaneSizes] = useState<PaneSizes>([0.45, 0.3, 0.25]);
  const [openError, setOpenError] = useState<AppError | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newProject, setNewProject] = useState(false);

  const translator = useMemo(() => createTranslator(language?.locale ?? 'en'), [language]);

  const applyOpen = useCallback((r: Result<OpenedProject> | null | undefined) => {
    if (!r) {
      setOpened(null);
      setHref(null);
      return;
    }
    if (r.ok) {
      setOpened(r.value);
      setHref(r.value.currentHref);
      setOpenError(null);
    } else {
      setOpened(null);
      setHref(null);
      setOpenError(r.error);
    }
  }, []);

  useEffect(() => {
    api.getInitialState().then(
      (s) => {
        setInit(s);
        setLanguage(s.language);
        setRecent(s.recent);
        setPaneSizes(s.paneSizes);
        applyOpen(s.lastProject);
      },
      (e: unknown) => logError('initial state', e),
    );
    const off = [
      api.on('languageChanged', setLanguage),
      api.on('recentChanged', setRecent),
      api.on('projectChanged', (r) => applyOpen(r)),
    ];
    return () => off.forEach((f) => f());
  }, [applyOpen]);

  // Menu commands; an effect event sees the current project without re-subscribing.
  const onCommand = useEffectEvent((c: MenuCommand) => {
    if (c.type === 'newProject') setNewProject(true);
    if (!opened || !href) return;
    const i = opened.documents.findIndex((d) => d.href === href);
    const next = opened.documents[c.type === 'nextDocument' ? i + 1 : c.type === 'previousDocument' ? i - 1 : -1];
    if (next) setHref(next.href);
  });
  useEffect(() => api.on('command', (c) => onCommand(c)), []);

  useEffect(() => {
    if (href) void api.setCurrentDocument(href);
  }, [href]);

  useEffect(() => {
    document.documentElement.lang = translator.locale;
  }, [translator]);

  const create = async (input: NewProjectInput): Promise<AppError | null> => {
    const r = await api.createProject(input);
    if (!r.ok) return r.error;
    applyOpen(r);
    setNewProject(false);
    return null;
  };

  const open = async (id: string) => {
    setBusy(recent.find((p) => p.id === id)?.name ?? id);
    try {
      applyOpen(await api.openProject(id));
    } finally {
      setBusy(null);
    }
  };

  const commitPaneSizes = (s: PaneSizes) => {
    setPaneSizes(s);
    void api.setPaneSizes(s);
  };

  if (!init || !language) return null;

  return (
    <I18nProvider translator={translator}>
      {opened && href ? (
        <Workspace opened={opened} href={href} onNavigate={setHref} paneSizes={paneSizes} onPaneSizes={commitPaneSizes} />
      ) : (
        <Welcome
          recent={recent}
          error={openError ? errorText(translator, openError) : null}
          busy={busy}
          onNew={() => setNewProject(true)}
          onOpen={(id) => void open(id)}
          onRemove={(id) => void api.removeRecent(id).then(setRecent)}
        />
      )}
      {newProject && <NewProjectDialog onCreate={create} onCancel={() => setNewProject(false)} />}
    </I18nProvider>
  );
}
