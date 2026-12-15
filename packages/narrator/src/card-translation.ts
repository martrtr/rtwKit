import type {AssetRef} from '@rintawa/bridge';

import type {TranslationField as Field} from '@rintawa/ui/translation';

type Card = {
  narrator: Record<'description'|'personality'|'instructions'|'postHistoryInstructions'|'dialogueExamples',AssetRef|null>;
  scenario: AssetRef|null;
  openings: {id:string; text:AssetRef|null}[];
  lore: {name:string; content:AssetRef|null}[];
};

// Bind replacements to the cloned story only. Names, trigger keys and original file stay untouched.
export function cardFields(card:Card): Field[] {
  const fields:Field[]=[];
  function add(section:Field['section'],label:string,asset:AssetRef|null,replace:Field['replace']) {
    if (asset) fields.push({section,label,asset,replace});
  }
  const n=card.narrator;
  add('profile','Description',n.description,a=>n.description=a);
  add('profile','Personality',n.personality,a=>n.personality=a);
  add('scenario','Story premise',card.scenario,a=>card.scenario=a);
  add('instructions','Narrator instructions',n.instructions,a=>n.instructions=a);
  add('instructions','Instructions after the conversation',n.postHistoryInstructions,a=>n.postHistoryInstructions=a);
  add('instructions','Example dialogue',n.dialogueExamples,a=>n.dialogueExamples=a);
  for (const o of card.openings) {
    if (o.id!=='custom') add('openings',o.id,o.text,a=>o.text=a);
  }
  for (const row of card.lore) add('lore',row.name,row.content,a=>row.content=a);
  return fields;
}
