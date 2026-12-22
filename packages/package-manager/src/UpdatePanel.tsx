import { Button, Icon } from '@rintawa/ui';
import { t, useLocale } from './i18n';
import { updateError } from './update-error';
import './updates.css';

type Build = { version:string; channel:string; commit:string; build:number; platform:string };
export type Updates = {
  phase:'idle'|'checking'|'downloading'|'verifying'|'restarting';
  channel:string; received:number; current:Build; error?:string; canInstall:boolean;
  release?:{identity:Build; digest:string; behind:number|null; installedDate:string|null; notes:string; bytes:number};
};

const phases = {
  checking:'Checking for updates…', downloading:'Downloading update…',
  verifying:'Verifying build…', restarting:'Restarting Rintawa…',
};

export function UpdatePanel({ updates, busy, run, close, embedded, allow }: {
  updates:Updates; busy:boolean; embedded:boolean; close:()=>void;
  allow:()=>Promise<void>;
  run:(method:string,args?:Record<string,unknown>)=>Promise<boolean>;
}) {
  const locale = useLocale();
  const { phase, current, release, error, channel } = updates;
  const next = release?.identity;
  const switching = next && next.channel !== current.channel;
  const downgrade = switching && next.build < current.build;
  const progress = phase !== 'idle';
  const needsAccess = error==='permission' || !updates.canInstall;

  const status = progress ? t(phases[phase]) : error ? updateError(error) :
    next ? t('Update available') : t('Up to date');
  const title = downgrade ? t('Switch to an older build') : next ? t('Rintawa Update Available') : t('Rintawa updates');
  const dismiss = async () => {
    if (release && !await run('dismiss-application-update', { digest:release.digest })) return;
    close();
  };
  return <section className="release-panel" aria-label={title}>
    <header>
      <div className="release-symbol"><Icon name={next?'upgrade':'check'} size={23}/></div>
      <div>
        <h2>{title}</h2>
        <div className="release-tags">
          <code>v{current.version}{next && next.version !== current.version && ' → v'+next.version}</code>
          {!!release?.behind && <span className="release-count">{t('{count} commits behind',{count:release.behind})}</span>}
          <span className="release-branch"><Icon name="branch" size={14}/>{switching ? current.channel+' #'+current.build+' → '+channel+' #'+next.build : channel}</span>
        </div>
      </div>
      {embedded && <button className="icon-button" aria-label={t('Close dialog')} onClick={close}><Icon name="close"/></button>}
    </header>
    <div className="release-body">
      <section className="release-system">
        <h3><Icon name="info" size={17}/>{t('Current System')}</h3>
        <dl>
          <dt>{t('Version')}</dt><dd><code>v{current.version}</code></dd>
          {next && <><dt>{t('Repository')}</dt><dd><code title={next.commit} className="release-sha recent">{next.commit.slice(0,8)}</code></dd></>}
          <dt>{t('Installed commit')}</dt><dd><code title={current.commit} className="release-sha">{current.commit.slice(0,8)}</code></dd>
          {release?.installedDate && <><dt>{t('Commit date')}</dt><dd>{new Date(release.installedDate).toLocaleDateString(locale,{dateStyle:'medium',timeZone:'UTC'})}</dd></>}
          <dt>{t('Branch')}</dt><dd><code>{current.channel}</code></dd>
          <dt>{t('Status')}</dt><dd aria-live="polite"><span className={'release-status '+(error?'failed':'recent')}>{status}</span></dd>
        </dl>
      </section>
      {next && <section className="release-notes">
          <h3><Icon name="notes" size={17}/>{switching ? t('Branch')+' · '+channel : t("What's New")}</h3>
        <pre tabIndex={0}>{release.notes || next.commit}</pre>
      </section>}
    </div>
    <footer>
      {progress ? <div className="release-progress" role="status"><span>{status} {phase === 'downloading' && release && Math.floor(updates.received*100/release.bytes)+'%'}</span>
        {phase === 'downloading' && release ? <progress max={release.bytes} value={updates.received}/> : <progress/>}</div> :
        <small>{needsAccess ? t('Allow access to update Core and the launcher.') : next && t(downgrade?'Older builds may not read recent data. Back up your Worlds before switching. All Worlds will stop.':'Core and launcher will restart. All worlds will stop.')}</small>}
      {!progress && <>
        <Button disabled={busy} onClick={()=>void dismiss()}>{t(next?'Dismiss':'Close dialog')}</Button>
        {needsAccess ? <Button className="primary" disabled={busy} onClick={()=>void allow()}>{t('Allow access')}</Button> :
        error ? <Button disabled={busy} onClick={()=>void run('check-application-update')}>{t('Retry')}</Button> :
        release && <Button className="primary" disabled={busy}
          title={release.digest} onClick={()=>void run('install-application-update',{digest:release.digest})}>
          <Icon name={downgrade?'download':'upgrade'} size={16}/>{t(downgrade?'Downgrade':switching?'Switch version':'Update Now')}
        </Button>}
      </>}
    </footer>
  </section>;
}
