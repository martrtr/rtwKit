import { usePopupMenu } from './usePopupMenu';
import { Icon } from '@rintawa/ui';
import { t, useLocale } from './i18n.ts';

type Scope = { worldId: string; title: string };

export function SettingsScopePicker({world, scope, onChange}:{
  world: Scope | null; scope: string | null; onChange: (scope: string | null) => void;
}) {
  useLocale();
  const { close, triggerProps, menuProps } = usePopupMenu({ id: 'settings-scope-menu', enabled: !!world });
  const label = world && scope === world.worldId ? world.title : t('General');
  const select = (value: string | null) => {
    close(true);
    onChange(value);
  };
  return <nav className="settings-scope-picker" aria-label={t('Settings path')} data-scope={scope??''}>
    <span className="settings-path-separator" aria-hidden="true">/</span>
    {world ? <>
      <button {...triggerProps} type="button" className="settings-scope-trigger" aria-label={t('Settings scope')}><span>{label}</span><Icon name="chevron" size={17}/></button>
      <div {...menuProps} className="shell-popup-menu settings-scope-menu" aria-label={t('Settings scope options')}>
        <button type="button" role="menuitemradio" aria-label={t('General settings')} aria-checked={scope===null} data-scope="" onClick={()=>select(null)}><span>{t('General')}</span>{scope===null&&<Icon name="check" size={16}/>}</button>
        <button type="button" role="menuitemradio" aria-label={t('World settings')} aria-checked={scope===world.worldId} data-scope={world.worldId} title={world.title} onClick={()=>select(world.worldId)}><span>{world.title}</span>{scope===world.worldId&&<Icon name="check" size={16}/>}</button>
      </div>
    </>:<span className="settings-scope-label">{t('General')}</span>}
  </nav>;
}
