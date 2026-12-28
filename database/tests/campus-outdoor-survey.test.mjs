import test from 'node:test';import assert from 'node:assert/strict';import {loadCampusOutdoorSurvey,buildCampusOutdoorSurvey} from '../../server/campus-outdoor-survey.mjs';
test('campus evidence creates connected-by-source candidates, no external segments or active route',async()=>{const d=await loadCampusOutdoorSurvey();assert.equal(d.activation,'NOT_APPROVED');assert.ok(d.edges.length>100);assert.ok(d.edges.some(e=>e.kind==='STAIRS'));const ids=new Set(d.nodes.map(n=>n.id));assert.ok(d.edges.every(e=>ids.has(e.from)&&ids.has(e.to)&&e.reviewStatus==='REVIEW_REQUIRED'));assert.ok(d.pois.every(p=>p.scope==='INSIDE'));assert.ok(d.nodes.some(n=>n.elevationM===null));});
test('grade from numeric tag only, boundary-crossing and private path excluded',()=>{const e={schemaVersion:'DGU-CAMPUS-OUTDOOR-OSM-EVIDENCE-v1',nodes:[{id:'a',lon:1,lat:1},{id:'b',lon:2,lat:2}],ways:[{sourceId:'1',tags:{highway:'steps',incline:'12%'},segments:[{fromNode:'a',toNode:'b',scope:'INSIDE',lengthM:20},{fromNode:'b',toNode:'a',scope:'CROSSES_BOUNDARY',lengthM:20}]},{sourceId:'2',tags:{access:'private'},segments:[{fromNode:'a',toNode:'b',scope:'INSIDE',lengthM:20}]}]};const d=buildCampusOutdoorSurvey(e);assert.equal(d.edges.length,1);assert.equal(d.edges[0].slopeRatio,.12);assert.equal(d.edges[0].kind,'STAIRS');assert.equal(d.nodes[0].elevationM,null);});

test('native DTM estimates retain spacing, reject short segments, DSM, unknown datum and wrong coordinates',()=>{
 const nodes=[{id:'a',lon:1,lat:1},{id:'b',lon:2,lat:2},{id:'c',lon:3,lat:3}];
 const e={schemaVersion:'DGU-CAMPUS-OUTDOOR-OSM-EVIDENCE-v1',nodes,ways:[{sourceId:'1',tags:{highway:'footway'},segments:[{fromNode:'a',toNode:'b',scope:'INSIDE',lengthM:20},{fromNode:'b',toNode:'c',scope:'INSIDE',lengthM:8}]}]};
 const native={schemaVersion:'DGU-NATIVE-DEM-EVIDENCE-V1',source:{terrainType:'DTM',verticalDatum:'synthetic'},nodes:nodes.map((n,i)=>({osmNodeId:n.id,lon:n.lon,lat:n.lat,nativeDemElevationM:100+2*i,nativePixelSpacingM:5,gradeEligibility:'DTM_CANDIDATE_ONLY'}))};
 const d=buildCampusOutdoorSurvey(e,null,null,native);assert.equal(d.edges[0].nativeDemGradeRatio,.1);assert.equal(d.edges[1].nativeDemGradeRatio,null);assert.equal(d.nodes[0].nativePixelSpacingM,5);
 native.source.terrainType='DSM';assert.equal(buildCampusOutdoorSurvey(e,null,null,native).edges[0].nativeDemGradeRatio,null);
 native.source.terrainType='DTM';native.source.verticalDatum='UNKNOWN';assert.equal(buildCampusOutdoorSurvey(e,null,null,native).edges[0].nativeDemGradeRatio,null);
 native.nodes[0].lon=99;assert.throws(()=>buildCampusOutdoorSurvey(e,null,null,native),/node mismatch/);
});

test('local public context contains display geometry only, no review state, elevation or graph links',async()=>{
 const {loadCampusMapContext}=await import('../../server/campus-outdoor-survey.mjs');const c=await loadCampusMapContext();
 assert.equal(c.routingEligible,false);assert.equal(c.schema,'DGU_LOCAL_REFERENCE_MAP_V1');assert.ok(c.paths.length>200&&c.footprints.length>20);
 assert.deepEqual(Object.keys(c.paths[0]).sort(),['coordinates','kind']);assert.deepEqual(Object.keys(c.footprints[0]).sort(),['geometry','name']);
 assert.equal(c.observations,undefined);assert.equal(c.nodes,undefined);assert.equal(c.nativeDemSource,undefined);assert.equal(c.accessApproaches,undefined);
});

test('campus public spaces are exact display-only source geometries with islands/bleachers holes',async()=>{
 const {loadCampusMapContext}=await import('../../server/campus-outdoor-survey.mjs');const c=await loadCampusMapContext();
 const areas=new Map(c.publicSpaces.map(a=>[a.name,a]));
 assert.equal(areas.size,4);assert.equal(areas.get('팔정도').geometry.coordinates.length,9);assert.equal(areas.get('만해광장').geometry.coordinates.length,2);
 assert.equal(areas.get('대운동장').kind,'SPORTS_FIELD');assert.equal(areas.get('농구장').kind,'SPORTS_COURT');
 for(const a of areas.values()){assert.equal(a.routingEligible,false);assert.deepEqual(Object.keys(a).sort(),['geometry','kind','name','routingEligible']);for(const ring of a.geometry.coordinates)assert.deepEqual(ring[0],ring.at(-1));}
});

test('surrounding reference includes both access stations, while external route candidates forbid synthetic door links or area outlines',async()=>{
 const {loadCampusMapContext}=await import('../../server/campus-outdoor-survey.mjs');const c=await loadCampusMapContext(),s=await loadCampusOutdoorSurvey();
 assert.equal(c.surrounding.routingEligible,false);assert.deepEqual(new Set(c.surrounding.stations.map(x=>x.name)),new Set(['충무로역','동대입구역']));
 assert.equal(c.surrounding.entrances.length,6);assert.ok(c.surrounding.buildingPolygons.length>300);assert.equal(c.stationApproaches,undefined);
 assert.equal(s.stationApproaches.length,3);for(const r of s.stationApproaches){assert.equal(r.noInventedStationConnector,true);if(r.stationExitBinding==='EXACT_OSM_SHARED_NODE'){assert.equal(r.startNodeId,r.stationExit.sourceNodeId);assert.equal(r.unconnectedExitGapM,0);}else assert.notEqual(r.startNodeId,r.stationExit.sourceNodeId);assert.ok(r.edges.every(e=>e.tags.area!=='yes'));assert.equal(r.campusAnchorId,r.edges.at(-1).to);}
 assert.equal(s.stationApproaches.find(x=>x.id==='DONGDAE-6').fieldClosureHold,true);
});
