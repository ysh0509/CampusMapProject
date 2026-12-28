import assert from 'node:assert/strict';import {Pool} from 'pg';import {outdoorWalkableAreaCommand,listOutdoorWalkableAreas} from '../../server/outdoor-walkable-area-review.mjs';import {constructionZoneCommand} from '../../server/construction-zone-review.mjs';import {makeSnapshotReader} from '../../server/campus-public-data.mjs';import {materializeOutdoorRequest} from '../../js/campus/outdoor-request-selection.js';import {findRoute} from '../../js/campus/pathfinder.js';
if(process.env.CAMPUS_E2E_DISPOSABLE!=='1'||!/^campus_e2e_/.test(process.env.LOCAL_DB_NAME||''))throw Error('Disposable fixture only');
const pool=new Pool({host:'127.0.0.1',port:55432,user:'campus_flow',database:process.env.LOCAL_DB_NAME});
const actor=(await pool.query("select id from campus_flow.admin_principals where login_id='synthetic-admin@example.invalid'")).rows[0].id,reason='DISPOSABLE SYNTHETIC outdoor plaza review';
const read=async()=>JSON.parse((await makeSnapshotReader(pool).read()).body),cmd=body=>outdoorWalkableAreaCommand(pool,actor,body,true);
try{
 const x=126.9988,y=37.5588,d=.00025,campus='10000000-0000-0000-0000-000000000001';
 const scope=(await pool.query(`insert into campus_flow.service_areas(campus_id,code,name,administrative_level,boundary,source_ref) values($1,'SYN-AREA-PLAZA','SYNTHETIC PLAZA SCOPE','CAMPUS_NAVIGATION_SCOPE',st_multi(st_makeenvelope($2,$3,$4,$5,4326)),'{"fixture":"DISPOSABLE"}') returning id`,[campus,x-d,y-d,x+d,y+d])).rows[0];
 const raw=[[x-d*.7,y-d*.6],[x+d*.7,y+d*.6]],portals=[];
 for(let i=0;i<raw.length;i++){const n=(await pool.query(`insert into campus_flow.routing_nodes(campus_id,service_area_id,code,name,scope,kind,coordinate_space,position,source_position,source_kind,approved_at,approved_by) values($1,$2,$3,$4,'OUTDOOR','WAYPOINT','WGS84',st_setsrid(st_makepoint($5,$6),4326),'{"fixture":"DISPOSABLE"}','MANUAL',now(),$7) returning id`,[campus,scope.id,'SYN-PLAZA-'+i,'SYNTHETIC PORTAL '+i,...raw[i],actor])).rows[0];portals.push(n.id);}
 const seed={a:portals[0],b:portals[1],service_area_id:scope.id,polygon:{type:'Polygon',coordinates:[[[x-d*.8,y-d*.8],[x+d*.8,y-d*.8],[x+d*.8,y+d*.8],[x-d*.8,y+d*.8],[x-d*.8,y-d*.8]]]}};
 const base={action:'create_outdoor_walkable_area',serviceAreaId:seed.service_area_id,name:'SYNTHETIC REVIEWED PLAZA',rings:seed.polygon.coordinates,portalNodeIds:[seed.a,seed.b],reason,confirmReviewedArea:true};
 await assert.rejects(cmd({...base,confirmReviewedArea:false}),/확인/);
 await assert.rejects(cmd({...base,portalNodeIds:[seed.a,seed.a]}),/다른/);
 const made=await cmd(base);assert.equal(made.state,'OPEN');let snap=await read();const area=snap.tables.outdoor_walkable_areas.find(a=>a.id===made.area_id);assert.ok(area);assert.equal(area.portals.length,2);
 const initialCount=snap.tables.outdoor_nodes.length,edgeCount=snap.tables.outdoor_edges.length;
 await assert.rejects(cmd({...base,name:'SYNTHETIC overlap'}),/중복 영역/);
 const ring=area.polygon.coordinates[0],mins=[Math.min(...ring.map(p=>p[0])),Math.min(...ring.map(p=>p[1]))],maxs=[Math.max(...ring.map(p=>p[0])),Math.max(...ring.map(p=>p[1]))];
 const point=(fx,fy)=>({lng:mins[0]+(maxs[0]-mins[0])*fx,lat:mins[1]+(maxs[1]-mins[1])*fy});
 const selections={start:{type:'outdoor',point:point(.35,.3)},end:{type:'outdoor',point:point(.65,.7)}};
 const request=materializeOutdoorRequest(snap,selections);assert.equal(request.invalid.length,0);assert.ok(request.graph.nodeMap.get(request.ids.start).virtual);const route=findRoute(request.graph,request.ids.start,request.ids.end);assert.ok(route.found);assert.ok(route.distanceM>0);assert.ok(route.gradeSummary.estimatedSegments===0&&route.gradeSummary.unknownSegments>=1);
 assert.equal((await read()).tables.outdoor_nodes.length,initialCount);assert.equal((await read()).tables.outdoor_edges.length,edgeCount);
 const {lng:cx,lat:cy}=selections.start.point,dd=.000003,z=await constructionZoneCommand(pool,actor,{action:'create_zone',name:'SYNTHETIC plaza point closure',rings:[[[cx-dd,cy-dd],[cx+dd,cy-dd],[cx+dd,cy+dd],[cx-dd,cy+dd],[cx-dd,cy-dd]]],reason,confirmObserved:true},true);
 snap=await read();const blocked=materializeOutdoorRequest(snap,selections);assert.ok(blocked.invalid.includes('start'));assert.equal(blocked.ids.start,null);
 await constructionZoneCommand(pool,actor,{action:'review_zone',zoneId:z.zone_id,state:'OPEN',reason,confirmObserved:true},true);
 await cmd({action:'review_outdoor_walkable_area',areaId:made.area_id,state:'CLOSED',reason,confirmReviewedArea:true});
 snap=await read();assert.equal(snap.tables.outdoor_walkable_areas.some(a=>a.id===made.area_id),false);assert.equal(materializeOutdoorRequest(snap,selections).invalid.length,2);
 await cmd({action:'review_outdoor_walkable_area',areaId:made.area_id,state:'OPEN',congestion:.15,reason,confirmReviewedArea:true});
 snap=await read();assert.equal(snap.tables.outdoor_walkable_areas.find(a=>a.id===made.area_id).congestion,.15);
 assert.ok(materializeOutdoorRequest(snap,selections).ids.start);
 console.log(JSON.stringify({scope:'DISPOSABLE',areaId:made.area_id,approvedPortals:2,temporaryRouteM:route.distanceM,noPersistedTemporaryNodes:true,closureDeniesPoint:true,closedAreaExcluded:true,reopen:true,overlapDenied:true}));
}finally{await pool.end();}
