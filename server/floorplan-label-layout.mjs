// Display-only label collision avoidance. Does not change any map geometry.
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
export function labelBox(text,x,y,font,{center=false}={}){
 const w=[...String(text)].reduce((n,c)=>n+(c.codePointAt(0)>127?.93:c===' '?.35:.62),0)*font+5;
 return {x:center?x-w/2:x,y:y-font,w,h:font*1.25};
}
export function layoutFacilityLabels(items,roomBoxes,width,height,font=12){
 const placed=[...roomBoxes],result=[];
 for(const item of items){
  const [px,py]=item.point,box=labelBox(item.label,0,0,font),w=box.w,h=box.h;
  const positions=[[px+8,py-h-4],[px-w-8,py-h-4],[px+8,py+4],[px-w-8,py+4],[px-w/2,py-h-13],[px-w/2,py+12],[px+12,py-h-18],[px-w-12,py+18]];
  let best=null;
  for(const [x,y] of positions){
   const c={x:Math.max(2,Math.min(width-w-2,x)),y:Math.max(2,Math.min(height-h-2,y)),w,h};
   const conflict=placed.reduce((n,b)=>n+overlap(c,b),0),offset=Math.hypot(c.x+w/2-px,c.y+h/2-py),score=conflict*100+offset;
   if(!best||score<best.score)best={...c,score,conflict};
  }
  placed.push(best);result.push({...item,x:best.x,y:best.y+font,box:best,leader:[Math.max(best.x,Math.min(best.x+best.w,px)),Math.max(best.y,Math.min(best.y+best.h,py))]});
 }
 return result;
}
