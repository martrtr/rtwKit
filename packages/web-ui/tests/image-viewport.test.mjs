import assert from 'node:assert/strict';
import test from 'node:test';
import { fitImage, constrainImage, zoomImage, canPanImage } from '../src/image-viewport.ts';
const viewport={width:800,height:600};
test('fitted images cannot move, independently of pointer distance',()=>{
 const image=fitImage({width:1600,height:900},viewport);
 assert.equal(canPanImage({x:0,y:0,zoom:1},image,viewport),false);
 assert.deepEqual(constrainImage({x:1000,y:-1000,zoom:1},image,viewport),{x:0,y:0,zoom:1});
});
test('overflow is bounded independently per axis',()=>{
 const image={width:800,height:200};
 assert.deepEqual(constrainImage({x:2000,y:-2000,zoom:2},image,viewport),{x:400,y:0,zoom:2});
 assert.deepEqual(constrainImage({x:-2000,y:2000,zoom:4},image,viewport),{x:-1200,y:100,zoom:4});
});
test('cursor zoom preserves the anchor within bounds and zooming out recenters',()=>{
 const image={width:400,height:300};
 const zoomed=constrainImage(zoomImage({x:0,y:0,zoom:2},4,100,-75),image,viewport);
 assert.deepEqual(zoomed,{x:-100,y:75,zoom:4});
 assert.deepEqual(constrainImage(zoomImage(zoomed,1,100,-75),image,viewport),{x:0,y:0,zoom:1});
 assert.deepEqual(constrainImage(zoomed,image,{width:2000,height:2000}),{x:0,y:0,zoom:4});
});
