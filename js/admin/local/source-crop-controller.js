/** Original raster coordinates; never reuse floor redraw or CSS pixels. */
export function originalPixel(clientX,clientY,rect,width,height){
 if(!(width>0&&height>0&&rect.width>0&&rect.height>0)||![clientX,clientY,rect.left,rect.top].every(Number.isFinite))return null;
 const x=(clientX-rect.left)/rect.width,y=(clientY-rect.top)/rect.height;
 if(x<0||x>1||y<0||y>1)return null;
 return [Math.max(0,Math.min(width-1,Math.round(x*(width-1)))),Math.max(0,Math.min(height-1,Math.round(y*(height-1))))];
}
export function roiFromPoints(points){
 if(points.length!==2)return null;
 const [[x,y],[u,v]]=points;if(![x,y,u,v].every(Number.isInteger))return null;
 const result=[Math.min(x,u),Math.min(y,v),Math.abs(x-u)+1,Math.abs(y-v)+1];
 return result[2]>=64&&result[3]>=64?result:null;
}
export function quadFromPoints(points){
 if(points.length!==4||points.some(p=>p.length!==2||!p.every(Number.isInteger)))return null;
 const cross=(a,b,c)=>(b[0]-a[0])*(c[1]-b[1])-(b[1]-a[1])*(c[0]-b[0]);
 if(points.some((p,i)=>cross(p,points[(i+1)%4],points[(i+2)%4])<=0))return null;
 const length=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
 if(Math.min(Math.max(length(points[0],points[1]),length(points[2],points[3])),Math.max(length(points[1],points[2]),length(points[3],points[0])))<64)return null;
 return points.flat();
}
export function initSourceCrop({image,overlay,details,form,status,roiButton,quadButton,resetButton}){
 const ns='http://www.w3.org/2000/svg',roi=form.elements.roi,quad=form.elements.quad;
 let mode=null,points=[],sourceKey=null;
 function show(message){status.textContent=message;}
 function svg(name,attrs){const el=document.createElementNS(ns,name);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);return el;}
 function draw(){
  overlay.replaceChildren();const w=image.naturalWidth,h=image.naturalHeight;if(!w||!h)return;
  overlay.setAttribute('viewBox','0 0 '+w+' '+h);
  const unit=Math.max(w,h)/300;
  if(mode==='ROI'&&points.length===2){const [a,b]=points;overlay.append(svg('rect',{x:Math.min(a[0],b[0]),y:Math.min(a[1],b[1]),width:Math.abs(a[0]-b[0]),height:Math.abs(a[1]-b[1]),fill:'#2563eb22',stroke:'#2563eb','stroke-width':unit}));}
  if(mode==='QUAD'&&points.length>1)overlay.append(svg(points.length===4?'polygon':'polyline',{points:points.map(p=>p.join(',')).join(' '),fill:points.length===4?'#2563eb22':'none',stroke:'#2563eb','stroke-width':unit}));
  points.forEach((p,i)=>{overlay.append(svg('circle',{cx:p[0],cy:p[1],r:unit*2.3,fill:'#fff',stroke:'#2563eb','stroke-width':unit}));const label=svg('text',{x:p[0]+unit*3,y:p[1]-unit*2,'font-size':unit*5,'font-weight':'700',fill:'#1e40af',stroke:'white','stroke-width':unit*.35,'paint-order':'stroke'});label.textContent=String(i+1);overlay.append(label);});
 }
 function activate(next){if(image.hidden||!image.naturalWidth){show('먼저 원본 평면도를 선택하세요.');return;}details.open=true;mode=next;points=[];roi.value='';quad.value='';image.classList.add('source-crop-active');draw();show(mode==='ROI'?'잘라낼 도면의 왼쪽 위와 오른쪽 아래를 클릭하세요.':'도면 영역의 좌상 → 우상 → 우하 → 좌하 순서로 클릭하세요.');}
 function reset(clearFields=true){mode=null;points=[];if(clearFields){roi.value='';quad.value='';}image.classList.remove('source-crop-active');draw();show('자동 분석은 공란으로 두고, 필요하면 원본 영역을 직접 선택하세요.');}
 roiButton.onclick=()=>activate('ROI');quadButton.onclick=()=>activate('QUAD');resetButton.onclick=()=>reset();
 image.addEventListener('load',draw);
 image.addEventListener('click',e=>{
  if(!mode)return;
  const count=mode==='ROI'?2:4;
  if(points.length>=count){points=[];roi.value='';quad.value='';}
  const p=originalPixel(e.clientX,e.clientY,image.getBoundingClientRect(),image.naturalWidth,image.naturalHeight);
  if(!p)return;points.push(p);draw();
  if(points.length<count){show('선택 '+points.length+'/'+count+' · 다음 꼭짓점을 클릭하세요.');return;}
  const values=mode==='ROI'?roiFromPoints(points):quadFromPoints(points);
  if(!values){show('선택한 영역이 너무 작거나 꼭짓점 순서가 잘못되었습니다. 다시 클릭하세요.');return;}
  (mode==='ROI'?roi:quad).value=values.join(',');
  show('원본 픽셀 좌표 확정 · 재분석을 누르세요.');
 });
 for(const input of [roi,quad])input.addEventListener('input',()=>{mode=null;points=[];image.classList.remove('source-crop-active');draw();show('직접 입력된 원본 픽셀 좌표를 사용합니다.');});
 return {setSource(id){if(id!==sourceKey){sourceKey=id;reset();}}};
}
