import {parseThemePreference,resolveTheme,type ResolvedTheme,type View} from '@rintawa/bridge';
import {indexOffers,claimsAuthority} from '@rintawa/ui/offers';

const independent=resolveTheme({mode:'dark'});

/** Only the selected surface contributes appearance policy for its own tree. */
export function worldTheme(root:View, shared:ResolvedTheme):ResolvedTheme {
  const {items,rejected}=indexOffers([root],root.worldId)('rintawa/ui/appearance/v1',data=>{
    if(claimsAuthority(data)||typeof data.inherit!=='boolean')return null;
    const base=data.inherit?shared:independent;
    if(data.theme===undefined)return base;
    const overrides=data.theme;
    if(!overrides||typeof overrides!=='object'||Array.isArray(overrides))return null;
    const parsed=parseThemePreference({mode:base.mode,...overrides});
    if(!parsed||parsed.mode!==base.mode)return parsed;
    const {palette,design}=overrides as Partial<ResolvedTheme>;
    return {...base,...parsed, palette:{...base.palette,...palette}, design:{...base.design,...design}};
  });
  return !rejected&&items.length===1?items[0].value:independent;
}
