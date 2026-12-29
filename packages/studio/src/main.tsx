import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { connectPanel, type Client } from '@rintawa/bridge';
import { DomainClient, selectedDomain } from '@rintawa/domain';
import { Button, Dialog, Icon, Status } from '@rintawa/ui';
import { useLocale } from '@rintawa/ui/i18n';
import '@rintawa/ui/style.css';
import './style.css';
import { PackageIcon } from '@rintawa/ui/package-icon';
import { HubEditor } from './HubEditor';

type Config = {
  path: string;
  scopes: string[];
  subject: string | null;
  watch: boolean;
  startup: boolean;
  targets: { scope: string; instance: string; digest: string; slot: string | null }[];
};
type Row = {
  config: Config;
  work: {
    name: string | null;
    version: string | null;
    selected: number;
    issues: Record<string, string>;
    queued: boolean;
    building: boolean;
    digest: string | null;
    error: string | null;
  };
};
function needsReview(work: Row['work']) {
  return Object.values(work.issues).some(issue => issue !== 'selection-changed');
}
function hostRejected(work: Row['work']) {
  return Object.values(work.issues).includes('host-rejected');
}
type Project = { path: string; recipe: boolean };
type World = { scope: string; title: string };
type AutoReview = { target: number | string };
type Snapshot = {
  projects: Row[];
  available: boolean;
  instance: string;
  busy: boolean;
  batch: number | null;
  restart: string | null;
  tool: unknown;
};
type Review = {
  slots: (string | null)[];
  item: {
    artifact: string;
    previous: { artifact: string; enabled: boolean } | null;
  };
};
const basename = (path: string) => path.split(/[\\/]/).pop() || path;
const short = (digest: string) => digest.slice(7, 19);
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function Studio({ api, client }: { api: DomainClient; client: Client }) {
  const ru = useLocale().startsWith('ru');
  const t = (en: string, rus: string) => (ru ? rus : en);
  const [packages, setPackages] = useState<DomainClient | null>(null);
  useEffect(() => {
    void selectedDomain(client, 'rintawa.packages', 'rintawa/packages/v1').then(setPackages).catch(() => {});
  }, [client]);
  const [state, set] = useState<Snapshot & { review: AutoReview | null }>();
  const [worlds, setWorlds] = useState<World[]>([]);
  const [selected, select] = useState('');
  const [offline, disconnected] = useState(false);
  const [error, fail] = useState('');
  const [busy, lock] = useState(false);
  const [adding, add] = useState(false);
  const [root, enter] = useState('');
  const [options, offer] = useState<Project[]>([]);
  const [choice, pick] = useState('');
  const [destinations, choose] = useState(['host']);
  const [slots, show] = useState<{ scope: string; values: (string | null)[] }>();
  const rail = useRef<HTMLElement>(null);
  const pendingReview = useRef<AutoReview | null>(null);
  const [hub, edit] = useState(false);
  const row = state?.projects.find((p) => p.config.path === selected) ?? state?.projects[0];
  const config = row?.config,
    work = row?.work;
  const path = config?.path;
  const blocked = offline || busy || !!state?.busy;
  const readStatus = async () => {
    // A poll started before the build acknowledgement can finish after it.
    const review = pendingReview.current;
    return { ...await api.request<Snapshot>('status', { path }), review };
  };
  useEffect(() => {
    let stopped = false,
      lastWorlds = 0;
    async function poll() {
      try {
        const data = await readStatus();
        if (stopped) return;
        set(data);
        disconnected(false);
        if (Date.now() - lastWorlds > 10000) {
          setWorlds([{ scope: 'host', title: '' }, ...(await api.request<World[]>('worlds'))]);
          lastWorlds = Date.now();
        }
      } catch {
        if (!stopped) disconnected(true);
      }
      if (!stopped) setTimeout(poll, 850);
    }
    void poll();
    return () => {
      stopped = true;
    };
  }, [api, path]);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    lock(true);
    fail('');
    try {
      await fn();
      set(await readStatus());
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      fail(message.includes('incomplete-build') ? t(
        'An installed project failed to build. Fix it and rebuild before applying changes.',
        'Не удалось собрать установленный проект. Исправьте ошибку и повторите сборку.',
      ) : message);
    } finally {
      lock(false);
    }
  };
  async function tool<T>(method: string, args: Record<string, unknown>) {
    await api.request(method, args);
    for (;;) {
      await pause(250);
      const next = await api.request<Snapshot>('status', { path });
      if (next.tool) {
        const error = (next.tool as { error?: string }).error;
        if (error) throw Error(error);
        return next.tool as T;
      }
      if (!next.busy) throw Error('interrupted');
    }
  }
  const configure = (changes: Partial<Config> & { unlink?: string }) =>
    run(() => api.request('configure', { ...config, ...changes }));
  const title = (scope: string) => {
    if (scope === 'host') return t('General', 'Общие');
    const name = worlds.find((w) => w.scope === scope)?.title;
    if (!name) return scope;
    return worlds.some((w) => w.scope !== scope && w.title === name) ? name + ' · ' + scope.slice(-6) : name;
  };
  const scopes = (value: string[], change: (s: string[]) => void) => (
    <div className="destinations">
      {[...new Set([...worlds.map((w) => w.scope), ...value])].map((scope) => (
        <label key={scope} title={scope}>
          <input
            type="checkbox"
            data-scope={scope}
            disabled={blocked}
            checked={value.includes(scope)}
            onChange={(e) => change(e.target.checked ? [...value, scope] : value.filter((s) => s !== scope))}
          />
          {title(scope)}
        </label>
      ))}
    </div>
  );
  const review = (scope: string, slot?: string | null) =>
    run(async () => {
      if (!config) return;
      const { slots, item } = await api.request<Review>('review', { path, scope, slot: slot ?? null });
      if (slot === undefined && slots.some((s) => s !== null)) {
        show({ scope, values: slots });
        return;
      }
      show(undefined);
      if (item.previous?.enabled === false)
        throw Error(t('Enable the instance in Packages first.', 'Сначала включите экземпляр в Packages.'));
      if (item.previous?.artifact !== item.artifact) {
        const ok = await client.request('ui.review-update', { scopeId: scope, items: [item] });
        if (ok === null) throw Error(t('Update Web UI first.', 'Сначала обновите Web UI.'));
        if (ok !== true) return;
      }
      await api.request('follow', { path, scope, slot: slot ?? null, digest: item.artifact });
    });
  const pending = state?.projects.filter(p => p.work.queued || p.work.building).length ?? 0;
  async function reviewBatch({batch, projects}: Snapshot) {
    if (!batch) return;
    const skipped = projects.filter(p => p.work.error).map(p => p.config.subject ?? basename(p.config.path));
    const groups = [];
    for (const scopeId of [...(await api.request<World[]>('worlds')).map(w => w.scope), 'host']) {
      const items = await api.request<Review['item'][]>('batch-items', {batch, scope:scopeId});
      if (items.length) groups.push({scopeId, items});
    }
    if (!groups.length) return;
    const ok = await client.request('ui.review-update', {groups, restart:true, skipped});
    if (ok === null) throw Error(t('Update Web UI first.', 'Сначала обновите Web UI.'));
  }
  useEffect(() => {
    if (!state?.review || state.review !== pendingReview.current || state.busy || busy || offline) return;
    const request = state.review.target;
    pendingReview.current = null;
    if (typeof request === 'string') {
      const result = state.projects.find(p => p.config.path === request)?.work;
      if (result && !result.error && !hostRejected(result) && needsReview(result))
        void run(() => reviewBatch(state));
    } else if (state.batch === request) {
      void run(() => reviewBatch(state));
    }
  }, [state, busy, offline]);
  useEffect(() => {
    const el = rail.current;
    if (!el) return;
    function wheel(e:WheelEvent) {
      if (e.ctrlKey || e.shiftKey || e.deltaX || !e.deltaY || !el) return;
      const left = el.scrollLeft;
      el.scrollLeft += e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? el.clientWidth : 1);
      if (el.scrollLeft !== left) e.preventDefault();
    }
    el.addEventListener('wheel', wheel, {passive:false});
    return () => el.removeEventListener('wheel', wheel);
  }, [!!row]);
  useEffect(() => {
    rail.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({inline:'nearest', block:'nearest'});
  }, [path]);
  const notice = error && <Status error>{error}</Status>;
  const connect = (
    <Button
      className={row ? '' : 'primary'}
      disabled={!state?.available || blocked}
      onClick={() => {
        fail('');
        choose(['host']);
        add(true);
        offer([]);
        enter('');
      }}
    >
      <Icon name="plus" size={16} />
      {t('Add project', 'Добавить проект')}
    </Button>
  );
  const messages: Record<string, string> = {
    'review-required': t(
      'The previous build stays active until you approve this one.',
      'Предыдущая сборка остаётся активной до подтверждения новой.',
    ),
    'identity-changed': t(
      'Extension ID changed. Reconnect this folder to switch packages.',
      'ID расширения изменился. Подключите папку заново для смены пакета.',
    ),
    'selection-changed': t(
      'Selection changed in Packages. Review the target again.',
      'Выбор в Packages изменился. Проверьте экземпляр ещё раз.',
    ),
    'stop-world': t('Stop this World and try again.', 'Остановите мир и повторите попытку.'),
    'native-action-unbound': t(
      'Authorize rtw-cli for this Studio build to continue.',
      'Разрешите запуск rtw-cli для этой сборки Studio.',
    ),
    'native-action-failed': t(
      'rtw-cli did not finish the request. Check the executable and timeout in the native grant.',
      'rtw-cli не завершил запрос. Проверьте путь и тайм-аут в разрешении.',
    ),
    'project-unavailable': t('Check the directory path and access.', 'Проверьте путь и доступ к папке.'),
  };
  const rejected = work && hostRejected(work);
  const buildVersion = work?.digest && (
    <code title={work.digest}>{work.version} · {short(work.digest)}</code>
  );
  const buildError = work?.error && work.error !== 'build-error' ? work.error : null;
  const buildNotice = buildError && (messages[buildError] ?? t(
    'Build failed. See the details in Studio.',
    'Сборка завершилась ошибкой. Подробности в Studio.',
  ));
  const linked = config?.targets.filter((a) => a.digest === work?.digest && !work.issues[a.instance]) ?? [];
  const complete =
    config &&
    config.scopes.length > 0 &&
    config.scopes.every((scope) => linked.some((a) => a.scope === scope)) &&
    linked.length === config.targets.length;
  function buildStatus() {
    if (!state?.available) return t('Waiting for rtw-cli authorization', 'Ожидается разрешение для rtw-cli');
    if (work?.building) return t('Building…', 'Сборка…');
    if (work?.queued) return t('Build queued', 'Сборка в очереди');
    if (work?.error) return t('Check build', 'Проверьте сборку');
    if (work && needsReview(work)) return t('Review required', 'Нужно подтверждение');
    if (work && Object.keys(work.issues).length) return t('Manual selection preserved', 'Ручной выбор сохранён');
    if (work?.selected) return t('Build selected', 'Сборка выбрана') + ' · ' + work.selected;
    if (complete) return t('Build selected', 'Сборка выбрана');
    if (!work?.digest) return t('Ready to build', 'Готово к сборке');
    return config?.scopes.length
      ? t('Ready for review', 'Готово к проверке')
      : t('Saved to the library', 'Сборка сохранена в библиотеку');
  }
  return (
    <div className="studio manage-page">
      <header>
        <h1>Studio</h1>
        {row && state && <div className="studio-actions">
          {connect}
          <Button className="primary rebuild-all" disabled={blocked || !state.available || !!pending}
            onClick={() => run(async () => { pendingReview.current = { target: await api.request<number>('build-all') }; })}>
            <Icon name="refresh" size={17}/>
            {state.batch && pending ? t('Building', 'Сборка') + ' · ' + (state.projects.length - pending) + '/' + state.projects.length :
              t('Rebuild all and restart', 'Пересобрать всё и перезапустить')}
          </Button>
        </div>}
      </header>
      {row && state && <aside ref={rail} aria-label={t('Local projects', 'Локальные проекты')}>

        {state?.projects.map(({ config: c, work: w }) => (
          <Button
            className="project"
            key={c.path}
            aria-pressed={c.path === path}
            onClick={() => {
              select(c.path);
              edit(false);
              fail('');
            }}
            title={c.path}
          >
            <i
              data-status={
                w.building ? 'busy' : w.error || needsReview(w) ? 'error' : c.targets.length ? 'ok' : ''
              }
            />
            <PackageIcon digest={w.digest ?? ''} size={28} client={client} domain={w.digest ? packages : null} />
            <span className="project-label">
              {w.name ?? basename(c.path)}
              <small>{basename(c.path)}</small>
            </span>
          </Button>
        ))}
      </aside>}
      <main>
        {!adding && notice}
        {state?.batch && !state.busy && !busy && <Button className="review-batch"
          disabled={blocked} onClick={() => run(() => reviewBatch(state))}>
          {t('Review builds', 'Проверить сборки')}
        </Button>}
        {offline && (
          <Status error>
            {t(
              'Check Studio permissions and the selected development provider.',
              'Проверьте права Studio и выбранного провайдера разработки.',
            )}
          </Status>
        )}
        {state && !state.available && (
          <section className="setup-cli">
            <strong>{t('Authorize rtw-cli', 'Разрешите запуск rtw-cli')}</strong>
            <p>
              {t(
                'Studio needs a binding to your trusted rtw executable for its current build.',
                'Привяжите доверенный исполняемый файл rtw к текущей сборке Studio.',
              )}
            </p>
            <code>
              rintawa native grant {state.instance} backend rtw.project --program /path/to/rtw --timeout-seconds 600
            </code>
          </section>
        )}
        {state?.restart && <Status>{state.restart}</Status>}
        {!row && state && (
          <div className="empty">
            <span className="studio-mark"><Icon name="branch" size={44} /></span>
            <h2>{t('Test local changes', 'Проверяйте локальные изменения')}</h2>
            <p>
              {t(
                'Choose a repository or RTW folder. Build the working copy, including uncommitted files.',
                'Выберите репозиторий или папку RTW. Сборка подхватит правки до коммита.',
              )}
            </p>
            {connect}
          </div>
        )}
        {config && work && (
          <>
            <header>
              <PackageIcon digest={work.digest ?? ''} size={44} client={client} domain={work.digest ? packages : null} />
              <div className="project-label">
                <h2>{work.name ?? basename(config.path)}</h2>
                <small>{path}</small>
                {config.subject && (
                  <small>
                    {t('Package', 'Пакет')} · {config.subject}
                  </small>
                )}
              </div>
              <Button
                className="primary rebuild"
                disabled={blocked || !state?.available}
                onClick={() => run(async () => {
                  await api.request('build', { path });
                  pendingReview.current = { target: config.path };
                })}
              >
                <Icon name="refresh" size={17} />
                {work.building ? t('Building…', 'Сборка…') : t('Rebuild', 'Пересобрать')}
              </Button>
            </header>
            <nav>
              <Button aria-pressed={!hub} onClick={() => edit(false)}>
                {t('Testing', 'Тестирование')}
              </Button>
              <Button aria-pressed={hub} disabled={!work.digest || !!work.error} onClick={() => edit(true)}>
                Hub
              </Button>
            </nav>
            {buildNotice && <Status error>{buildNotice}</Status>}
            {rejected && (
              <header className="build-rejection">
                <strong>{t('Build not applied', 'Сборка не применена')}</strong>
                {buildVersion}
                <p role="alert">{t(
                  'Core rejected this build in General. The previous build is still selected. Check the Host log for details.',
                  'Core отклонил обновление в разделе «Общие». Там осталась прежняя сборка. Подробности в журнале Host.',
                )}</p>
              </header>
            )}
            {!hub && (
              <>
                <section>
                  {!rejected && (
                    <header>
                      <strong>{buildStatus()}</strong>
                      {buildVersion}
                    </header>
                  )}
                  {buildError && !messages[buildError] && (
                    <details className="build-details" open>
                      <summary>{t('Build details', 'Подробности сборки')}</summary>
                      <pre>{buildError}</pre>
                    </details>
                  )}
                  <small>{t(
                    'Rebuild updates previous local builds in General and all Worlds. Choose a destination below for a new installation.',
                    'После сборки Studio обновит предыдущие локальные сборки в общих настройках и во всех мирах. Для новой установки выберите место ниже.',
                  )}</small>
                  <strong>{t('Install in', 'Установить в')}</strong>
                  {scopes(config.scopes, (scopes) => void configure({ scopes }))}
                  {config.scopes.map((scope) => {
                    const targets = config.targets.filter((a) => a.scope === scope);
                    return (
                      <div key={scope} className="destination" data-destination={scope}>
                        <header>
                          <strong title={scope}>{title(scope)}</strong>
                          {work.digest && (!targets.length || targets.some((a) => a.slot !== null)) && (
                            <Button
                              className={targets.length ? '' : 'primary apply'}
                              disabled={blocked}
                              onClick={() => review(scope)}
                            >
                              {targets.length
                                ? t('Choose instance', 'Выбрать экземпляр')
                                : t('Apply build', 'Применить сборку')}
                            </Button>
                          )}
                        </header>
                        {targets.map((a) => {
                          const issue = work.issues[a.instance];
                          return (
                            <header key={a.instance}>
                              <div>
                                <small title={a.instance}>
                                  {a.slot ?? t('Default', 'По умолчанию')} · {short(a.digest)}
                                </small>
                                {issue && issue !== 'host-rejected' && <small>{messages[issue] ?? issue}</small>}
                              </div>
                              {work.digest && !linked.includes(a) && (
                                <Button className="primary" disabled={blocked} onClick={() => review(scope, a.slot)}>
                                  {t('Review and apply', 'Проверить и применить')}
                                </Button>
                              )}
                              {a.slot !== null && (
                                <Button disabled={blocked} onClick={() => configure({ unlink: a.instance })}>
                                  {t('Unlink', 'Отвязать')}
                                </Button>
                              )}
                            </header>
                          );
                        })}
                      </div>
                    );
                  })}
                </section>
                <section>
                  <strong>{t('Automation', 'Автоматизация')}</strong>
                  <label>
                    {t('Build when Rintawa starts', 'Собирать при запуске Rintawa')}
                    <input
                      type="checkbox"
                      className="manage-switch" checked={config.startup}
                      disabled={blocked}
                      onChange={(e) => configure({ startup: e.target.checked })}
                    />
                  </label>
                  <label>
                    {t('Rebuild after saving files', 'Пересобирать после сохранения')}
                    <input
                      className="watch manage-switch"
                      type="checkbox"
                      checked={config.watch}
                      disabled={blocked}
                      onChange={(e) => configure({ watch: e.target.checked })}
                    />
                  </label>
                </section>
                <Button disabled={blocked} onClick={() => run(() => api.request('remove', { path }))}>
                  {t('Disconnect folder', 'Отключить папку')}
                </Button>
              </>
            )}
            {hub && work.digest && !work.error && (
              <HubEditor
                key={config.path}
                project={config.path}
                digest={work.digest}
                version={work.version!}
                name={work.name!}
                tool={tool}
                run={run}
                blocked={blocked}
                t={t}
              />
            )}
          </>
        )}
      </main>
      <Dialog open={adding} title={t('Add project', 'Добавить проект')} onClose={() => add(false)}>
        <div className="studio-form">
          <label>
            {t('Absolute folder path', 'Полный путь к папке')}
            <input
              className="rtw-input folder"
              value={root}
              onChange={(e) => {
                enter(e.target.value);
                offer([]);
              }}
            />
          </label>
          {notice}
          {!options.length ? (
            <Button
              className="primary"
              disabled={!root.trim() || blocked}
              onClick={() =>
                run(async () => {
                  const { projects } = await tool<{ projects: Project[] }>('discover', { path: root.trim() });
                  offer(projects);
                  pick(projects[0].path);
                })
              }
            >
              {t('Find packages', 'Найти пакеты')}
            </Button>
          ) : (
            <>
              <select className="rtw-input" value={choice} onChange={(e) => pick(e.target.value)}>
                {options.map((p) => (
                  <option key={p.path}>{p.path}</option>
                ))}
              </select>
              <small>
                {options.find((p) => p.path === choice)?.recipe
                  ? t('Uses the build command declared in rtwkit.toml', 'Команда сборки из rtwkit.toml')
                  : t('Packs the RTW folder directly', 'Упаковка папки RTW без команд сборки')}
              </small>
              {scopes(destinations, choose)}
              <Status>
                {t(
                  'Trust this folder only if you trust its authors. Project build commands run with your OS account, including at startup.',
                  'Доверяйте папке, только если доверяете авторам. Команды сборки выполняются с вашими системными правами, в том числе при запуске.',
                )}
              </Status>
              <Button
                className="primary"
                disabled={blocked}
                onClick={() =>
                  run(async () => {
                    await api.request('connect', { path: choice, scopes: destinations });
                    select(choice);
                    edit(false);
                    add(false);
                  })
                }
              >
                {t('Trust and build', 'Доверять и собрать')}
              </Button>
            </>
          )}
        </div>
      </Dialog>
      <Dialog open={!!slots} title={t('Choose instance', 'Выберите экземпляр')} onClose={() => show(undefined)}>
        {slots?.values.map((s) => (
          <Button key={s ?? ''} onClick={() => review(slots.scope, s)}>
            {s ?? t('Default', 'По умолчанию')}
          </Button>
        ))}
      </Dialog>
    </div>
  );
}
const root = createRoot(document.getElementById('root')!);
connectPanel()
  .then((client) => root.render(<Studio client={client} api={new DomainClient(client, 'rintawa/development/v1')} />))
  .catch((e) => root.render(<Status error>{String(e)}</Status>));
