import type { ProjectSummary } from '../../shared/ipc.js';
import { GLYPH } from './api.js';
import { useI18n } from './i18n.js';

export function Welcome({
  recent,
  error,
  busy,
  onNew,
  onOpen,
  onRemove,
}: {
  recent: ProjectSummary[];
  error: string | null;
  busy: string | null;
  onNew: () => void;
  /** A project folder. */
  onOpen: (folder: string) => void;
  onRemove: (folder: string) => void;
}) {
  const i18n = useI18n();
  return (
    <main className="welcome">
      <h1>{i18n.t('welcome.title')}</h1>
      <p className="intro">{i18n.t('welcome.intro')}</p>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      {busy && <p className="busy">{i18n.t('welcome.opening', { name: busy })}</p>}
      <button type="button" className="primary" onClick={onNew}>
        {i18n.t('welcome.newProject')}
      </button>
      <h2>{i18n.t('welcome.recent')}</h2>
      {recent.length === 0 ? (
        <p className="muted">{i18n.t('welcome.noRecent')}</p>
      ) : (
        <ul className="recent">
          {recent.map((p) => (
            <li key={p.path}>
              <button type="button" className="recent-open" onClick={() => onOpen(p.path)} disabled={busy !== null}>
                <span className="recent-name" data-content>{p.name}</span>
                <span className="recent-path" data-content>{p.path}</span>
                <span className="recent-date">{i18n.date(new Date(p.openedAt), { dateStyle: 'medium', timeStyle: 'short' })}</span>
              </button>
              <button
                type="button"
                className="icon"
                onClick={() => onRemove(p.path)}
                title={i18n.t('welcome.remove')}
                aria-label={i18n.t('welcome.removeNamed', { name: p.name })}
              >
                {GLYPH.remove}
              </button>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
