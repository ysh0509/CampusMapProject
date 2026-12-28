import assert from 'node:assert/strict';import {Pool} from 'pg';import {readFile} from 'node:fs/promises';import {buildRoutingGraph} from '../../js/campus/graph_manager.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME}),root='http://127.0.0.1:4174',api='/api/local/indoor',reason='DISPOSABLE SYNTHETIC concurrent floor remapping';let cookie;
async function request(url,body){const r=await fetch(root+url,{method:body===undefined?'GET':'POST',headers:{...(cookie?{Cookie:cookie}:{}),...(body===undefined?{}:{'Content-Type':'application/json','X-Local-Validation':'true'})},body:body===undefined?undefined:JSON.stringify(body)});const j=await r.json();return {status:r.status,j,cookie:r.headers.get('set-cookie')?.split(';')[0]};}
async function call(url,body,expected=200){const r=await request(url,body);assert.equal(r.status,expected,JSON.stringify(r.j));return r;}
const indoor=(b,c)=>call(api,b,c).then(r=>r.j),publicTables=()=>call('/api/campus/snapshot').then(r=>r.j.tables),base64=async p=>(await readFile(p)).toString('base64');
try{
 cookie=(await call('/api/campus/auth/login',{email:'synthetic-admin@example.invalid',password:'synthetic-local-only-2026'})).cookie;
 const s=await indoor(),building=s.buildings.find(b=>b.code==='DGU-SEOUL-B021'),scale={a:[0,0],b:[10,0],metres:1};
 async function approve(c){return(await indoor({action:'review',candidateId:c.id,decision:'APPROVED',reason})).promotedId;}
 const setups=[];
 for(const key of ['CONCMIG-A','CONCMIG-B']){
  const floor=await indoor({action:'create_floor',buildingId:building.id,floorKey:key,label:'DISPOSABLE '+key}),first=await indoor({action:'upload_and_analyze',floorId:floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG1),confirmDuplicateSource:true});assert.equal(first.analysis.status,'REVIEW_REQUIRED');
  await indoor({action:'review_redraw',reconstructionId:first.analysis.id,decision:'APPROVED',reason});await indoor({action:'approve_scale',planId:first.plan.id,...scale});
  const cands=(await indoor()).candidates.filter(c=>c.original_payload.reconstructionId===first.analysis.id),oldNodes=[],oldEdges=[];
  for(const c of cands.filter(c=>c.entity_kind==='NODE'))oldNodes.push({id:await approve(c),key:c.original_payload.localKey});
  for(const c of cands.filter(c=>c.entity_kind==='EDGE'))oldEdges.push({id:await approve(c),key:c.original_payload.localKey});
  const a=oldNodes.find(x=>x.key==='n1').id,b=oldNodes.find(x=>x.key==='n2').id,stair=await approve(await indoor({action:'propose_node',planId:first.plan.id,kind:'STAIR',point:[400,310],name:key+' stair'}));
  const walk=await approve(await indoor({action:'propose_edge',fromNodeId:a,toNodeId:stair,kind:'WALK',direction:'BIDIRECTIONAL'}));
  setups.push({key,floor,first,oldNodes,oldEdges,a,b,stair,walk});
 }
 const [a,b]=setups,oldConnector=await approve(await indoor({action:'propose_vertical',fromNodeId:a.stair,toNodeId:b.stair,kind:'STAIRS',direction:'BIDIRECTIONAL',distanceM:4}));
 const before=await publicTables(),g=buildRoutingGraph(before),route=findRoute(g,'in_'+a.b,'in_'+b.b);assert.ok(route.found);assert.equal(findRoute(g,'in_'+a.b,'in_'+b.b,'stairs_avoid').found,false);
 for(const x of setups){
  const d=await indoor({action:'upload_draft_and_analyze',floorId:x.floor.id,base64:await base64(process.env.CAMPUS_MIGRATION_PNG2),confirmDuplicateSource:true});await indoor({action:'review_redraw',reconstructionId:d.analysis.id,decision:'APPROVED',reason});x.rid=d.plan.replacement.id;
  x.preview=async()=>(await call('/api/local/indoor/replacement-preview/'+x.rid)).j;
  const p=await x.preview();assert.deepEqual(p.blockers,[]);const ds=await indoor({action:'propose_migration_node',replacementId:x.rid,kind:'STAIR',point:[400,310],name:'DISPOSABLE new stair',reason,confirmObserved:true}),da=p.draftNodes.find(c=>c.original_payload.localKey==='n1').id,dw=await indoor({action:'propose_migration_edge',replacementId:x.rid,fromCandidateId:da,toCandidateId:ds.id,kind:'WALK',direction:'BIDIRECTIONAL',reason,confirmObserved:true}),q=await x.preview();
  x.nodeMappings=[...x.oldNodes.map(n=>({oldId:n.id,candidateId:q.draftNodes.find(c=>c.original_payload.localKey===n.key).id})),{oldId:x.stair,candidateId:ds.id}];
  x.edgeMappings=[...x.oldEdges.map(e=>({oldId:e.id,candidateId:q.draftEdges.find(c=>c.original_payload.localKey===e.key).id})),{oldId:x.walk,candidateId:dw.id}];
  x.body=(p)=>({action:'activate_mapped_replacement',replacementId:x.rid,graphToken:p.graphToken,nodeMappings:x.nodeMappings,edgeMappings:x.edgeMappings,connectorMappings:p.connectors.map(c=>({oldId:c.id,distanceM:Number(c.edge.distance_m),confirmPhysical:true})),scale,confirmObserved:true,confirmMapping:true,confirmMeasuredScale:true,confirmConnectorMappings:true,reason});
 }
 const previews=await Promise.all(setups.map(x=>x.preview()));
 const simultaneous=await Promise.all(setups.map((x,i)=>request(api,x.body(previews[i]))));
 assert.deepEqual(simultaneous.map(r=>r.status).sort((x,y)=>x-y),[200,409],simultaneous);
 const failedIndex=simultaneous.findIndex(r=>r.status===409),successIndex=1-failedIndex,failed=setups[failedIndex],successful=simultaneous[successIndex];
 const refreshed=await failed.preview();assert.notEqual(refreshed.graphToken,previews[failedIndex].graphToken);assert.deepEqual(refreshed.blockers,[]);
 const second=await indoor(failed.body(refreshed)),edgeNew=second.mapped.connectorMappings[0].newId,firstEdge=successful.j.mapped.connectorMappings[0].newId;
 const results=simultaneous.map((r,i)=>i===failedIndex?second:r.j),mapped=results.map(r=>new Map(r.mapped.nodeMappings.map(n=>[n.oldId,n.newId]))),final=await publicTables(),ng=buildRoutingGraph(final);
 const q=findRoute(ng,'in_'+mapped[0].get(a.b),'in_'+mapped[1].get(b.b));assert.ok(q.found);assert.equal(q.distanceM,route.distanceM);assert.equal(findRoute(ng,'in_'+mapped[0].get(a.b),'in_'+mapped[1].get(b.b),'stairs_avoid').found,false);
 assert.deepEqual((await pool.query('select id,is_active from campus_flow.routing_edges where id=any($1::uuid[]) order by id',[[oldConnector,firstEdge,edgeNew]])).rows.filter(x=>x.is_active).map(x=>x.id),[edgeNew]);
 console.log(JSON.stringify({scope:'DISPOSABLE',simultaneousStatuses:simultaneous.map(r=>r.status),noDeadlock:true,staleSecondRejected:true,refreshedSecondSuccess:true,oneActiveConnector:true,distanceExact:q.distanceM}));
}finally{await pool.end();}
