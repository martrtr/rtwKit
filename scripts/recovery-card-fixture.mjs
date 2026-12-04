// Original synthetic Tavern compatibility fixtures, no downloaded/private art.
import {crc32,deflateSync} from 'node:zlib';
function chunk(type,data){
  const name=Buffer.from(type,'ascii'),size=Buffer.alloc(4),crc=Buffer.alloc(4);
  size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));
  return Buffer.concat([size,name,data,crc]);
}
export function cardFixture(card,format='json-v2'){
  if(!['json-v2','json-v3','png-v2','png-v3'].includes(format))throw Error('Invalid card fixture format');
  const v3=format.endsWith('v3'),value={...card,spec:v3?'chara_card_v3':'chara_card_v2',spec_version:v3?'3.0':'2.0'};
  const json=Buffer.from(JSON.stringify(value));
  if(format.startsWith('json'))return {filename:'synthetic-card.json',bytes:json};
  // Seeded noise exercises ~1.8 MiB of upload/read data (similar to a real
  // portrait). The exact pixels and metadata are reproducible.
  const width=768,height=768,header=Buffer.alloc(13);
  header.writeUInt32BE(width,0);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;
  const rows=Buffer.alloc(height*(1+width*3));let seed=0x42a1b3c5;
  for(let y=0;y<height;y++)for(let x=1;x<=width*3;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;rows[y*(1+width*3)+x]=seed>>>24;
  }
  return {filename:'synthetic-card.png',bytes:Buffer.concat([
    Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),
    chunk('tEXt',Buffer.from((v3?'ccv3':'chara')+'\0'+json.toString('base64'))),
    chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))
  ])};
}
