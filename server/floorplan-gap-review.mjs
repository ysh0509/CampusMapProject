// Only bounded, previously detected printed-marker gaps can be remediated.
// Field confirmation creates a new review candidate, not an active route.
const fail=(m,statusCode=409)=>Object.assign(new Error(m),{statusCode});
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1]);
const length=ps=>ps.slice(1).reduce((n,p,i)=>n+dist(ps[i],p),0);
export function resolveObservedGapGraph({nodes,edges,quality,gapIds,reason,confirmObserved}){
 if(confirmObserved!==true||typeof reason!=='string'||!reason.trim()||reason.length>500)throw fail('실제 통행 가능한 연결을 직접 확인한 근거가 필요합니다.',400);
 if(!Array.isArray(gapIds)||gapIds.length<1||gapIds.length>20||new Set(gapIds).size!==gapIds.length||gapIds.some(v=>typeof v!=='string'||!/^[A-Za-z0-9_.-]{1,100}$/.test(v)))throw fail('확인할 가림 연결 후보를 선택하십시오.',400);
 const reasons=quality?.resubmitReasons,issues=quality?.details?.issues;
 // Never mask a wall-crossing, label, low quality, ambiguity or other problem.
 if(quality?.status!=='HOLD'||!Array.isArray(reasons)||!reasons.length||reasons.some(x=>x?.code!=='DISCONNECTED_GRAPH')||!Array.isArray(issues)||issues.some(x=>x.severity==='ERROR'&&x.code!=='DISCONNECTED_GRAPH'))throw fail('다른 품질 오류가 있어 재제출 또는 재분석이 필요합니다.');
 const byId=new Map(nodes.map(n=>[n.id,n])),parent=new Map(nodes.map(n=>[n.id,n.id])),edgeKeys=new Set(edges.map(e=>e.id));
 const root=id=>{if(!parent.has(id))throw fail('연결 노드 결속 오류');let k=id;while(parent.get(k)!==k)k=parent.get(k);while(parent.get(id)!==id){const n=parent.get(id);parent.set(id,k);id=n;}return k;};
 const join=(a,b)=>{const x=root(a),y=root(b);if(x===y)return false;parent.set(x,y);return true;};
 for(const e of edges)join(e.from,e.to);
 const componentsBefore=new Set(nodes.map(n=>root(n.id))).size;
 if(componentsBefore<2)throw fail('독립 경로 성분이 없습니다.');
 if(Number.isInteger(quality.details.graphComponents)&&quality.details.graphComponents!==componentsBefore)throw fail('원본 분석 성분 수와 저장 그래프가 일치하지 않습니다.');
 const gaps=quality.proposedGaps||[],candidates=new Map(gaps.map(g=>[g.id,g])),newEdges=[],selected=[];if(candidates.size!==gaps.length)throw fail('중복 가림 연결 근거가 있어 재분석이 필요합니다.');
 for(const id of [...gapIds].sort()){
  const g=candidates.get(id),a=byId.get(g?.from),b=byId.get(g?.to);
  if(!g||g.reviewOnly!==true||!a||!b||a===b||!Array.isArray(g.points)||g.points.length!==2||!g.points.every(p=>Array.isArray(p)&&p.length===2&&p.every(Number.isFinite))||dist(g.points[0],a.point)>1||dist(g.points[1],b.point)>1||!Array.isArray(g.evidence)||!g.evidence.includes('detected-printed-location-marker')||!g.evidence.includes('opposing-observed-collinear-route-endpoints'))throw fail('원본 가림 연결 후보와 실제 끝점 결속 불일치. 재분석 필요.');
  if(!join(a.id,b.id))throw fail('이미 연결된 성분에 중복 가설을 추가할 수 없습니다.');
  const pts=[a.point,b.point],len=length(pts);if(!Number.isFinite(len)||len<1)throw fail('가림 연결 길이 오류');
  let key='reviewed-'+id,i=0;while(edgeKeys.has(key))key='reviewed-'+id+'-'+(++i);edgeKeys.add(key);
  newEdges.push({id:key,from:a.id,to:b.id,points:pts,lengthPx:len,confidence:g.confidence,evidence:{method:'OPERATOR_CONFIRMED_OCCLUDED_GAP',sourceGapId:id,sourceEvidence:g.evidence,reason:reason.trim(),reviewOnly:true}});
  selected.push(g);
 }
 const componentsAfter=new Set(nodes.map(n=>root(n.id))).size;if(componentsAfter!==1)throw fail('선택 근거로 연결되지 않은 독립 성분이 남아 있습니다.');
 return {nodes,edges:[...edges,...newEdges],selected,componentsBefore,componentsAfter};
}
