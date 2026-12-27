import { useMemo } from 'react';
import type { View } from '@rintawa/bridge';
import { viewFacet, themeChoices } from '@rintawa/ui/contributions';
import { orderedFacet } from '@rintawa/ui/offers';

function shellPlan() {
  const sections = viewFacet(null, 'rintawa/ui/settings/sections/v1', 'title');
  const navigation = viewFacet(null, 'rintawa/ui/navigation/v1', 'title');
  const steps = viewFacet(null, 'rintawa/ui/setup/steps/v1', 'title');
  const themes = orderedFacet(null, 'rintawa/ui/themes/v2', bind => ({items: themeChoices(bind), rejected: 0}));
  return (views: View[]) => ({
    sections: sections(views).items, navigation: navigation(views).items,
    steps: steps(views).items, themes: themes(views).items,
  });
}

export function useExtensions(views: View[]) {
  const plan = useMemo(shellPlan, []);
  return useMemo(() => plan(views), [plan, views]);
}

export const rendererSetting='rintawa.ui.renderer';
// The transport consumes the fragment and clears the URL during authentication.
const safeMode=new URLSearchParams(location.search).has('safe-theme');
export function readRenderer(){
  try{return safeMode?'':localStorage.getItem(rendererSetting)??'';}
  catch{return '';}
}
