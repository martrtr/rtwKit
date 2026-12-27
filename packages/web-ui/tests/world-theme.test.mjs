import assert from 'node:assert/strict';
import test from 'node:test';
import {resolveTheme} from '@rintawa/bridge';
import {worldTheme} from '../src/world-theme.ts';

const shared=resolveTheme({mode:'light'},{palette:{accent:'#123456'}});
const own=resolveTheme({mode:'dark'});
const surface=(...offers)=>({id:'view',restoreKey:{worldId:'world',instanceId:'i',componentId:'c'},worldId:'world',activation:'live',offers:offers.map(payload=>({
  point:'rintawa/ui/appearance/v1',payload:JSON.stringify({id:'style',...payload}),
}))});

test('world appearance is isolated by default, and opt-in follows the resolved theme',()=>{
  assert.deepEqual(worldTheme(surface(),shared),own);
  assert.equal(worldTheme(surface({inherit:true}),shared),shared);
  assert.deepEqual(worldTheme(surface({inherit:false,theme:{mode:'light'}}),shared),resolveTheme({mode:'light'}));
  assert.deepEqual(worldTheme(surface({inherit:true,theme:{mode:'dark'}}),shared),own);
  assert.equal(worldTheme(surface({inherit:true,theme:{}}),shared).palette.accent,'#123456');
});

test('ambiguous, malformed and authority-bearing declarations never opt in',()=>{
  for(const offers of [[{inherit:true},{id:'another',inherit:true}],[{inherit:1}],
    [{inherit:true,worldId:'world'}],[{inherit:true,theme:{palette:5}}]]){
    assert.deepEqual(worldTheme(surface(...offers),shared),own);
  }
});
