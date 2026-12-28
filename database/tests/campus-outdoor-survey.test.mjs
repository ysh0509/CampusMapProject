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
