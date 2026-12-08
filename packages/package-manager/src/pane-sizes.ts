export type Sizes = [number,number,number];
export const initial:Sizes=[.2,.4,.4];
const minimum=.12;
export function resizePanes(sizes:Sizes,index:0|1,delta:number):Sizes {
 const result=[...sizes] as Sizes;
 const shift=Math.max(minimum-sizes[index],Math.min(sizes[index+1]-minimum,delta));
 result[index]+=shift;result[index+1]-=shift;return result;
}
