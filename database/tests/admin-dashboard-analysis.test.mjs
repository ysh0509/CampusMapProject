import test from 'node:test';
import assert from 'node:assert/strict';
import {analyzeDashboard} from '../../js/admin/local/dashboard-analysis.js';
const base={
 outdoor_nodes:[{id:'outside',elevation:0,elevation_quality:'MEASURED'},{id:'est',estimated_elevation:80,elevation_quality:'UNKNOWN'},{id:'unknown',elevation:null}],
 indoor_nodes:[{id:'inside'}],
 outdoor_edges:[{id:'path',from_node:'outside',to_node:'est',distance:10,path_points:[[0,0],[0,1]],slope_ratio:.4,grade_quality:'NATIVE_DEM_ESTIMATE'}],
 indoor_edges:[],transfer_edges:[{id:'door',from_node:'outside',to_node:'inside',distance:2}]
};
test('public graph links and separate measured, estimated, unknown elevation accounting',()=>{
 const r=analyzeDashboard(base);assert.deepEqual(r.errors,[]);assert.equal(r.reviewedElevation,1);assert.equal(r.estimatedElevation,1);assert.equal(r.unknownElevation,1);assert.equal(r.unknownGrade,1);assert.equal(r.steep,0);assert.equal(r.warnings.length,1);assert.match(r.warnings[0].text,/unknown/);
});
test('reviewed steep edge and invalid geometry/length are flagged without treating null as zero',()=>{
 const t=structuredClone(base);t.outdoor_edges[0]={...t.outdoor_edges[0],slope_ratio:null,elevation_diff:4,grade_quality:'REVIEWED_NODE_DELTA'};
 t.outdoor_edges.push({id:'invalid',from_node:'outside',to_node:'not-in-snapshot',distance:null,path_points:[]});
 t.outdoor_edges.push({id:'loop',from_node:'outside',to_node:'outside',distance:0,grade_quality:'MEASURED'});
 const r=analyzeDashboard(t);assert.equal(r.steep,1);assert.equal(r.unknownGrade,2);assert.equal(r.errors.length,4);assert.match(r.pathWarnings.find(x=>x.text.includes('급경사')).text,/40%/);assert.ok(r.pathWarnings.some(x=>x.text.includes('경로 형상 검토: invalid')));
});
test('missing graph keys do not fabricate observations or false invalid edges',()=>{
 const r=analyzeDashboard({});assert.equal(r.errors.length,0);assert.equal(r.unknownElevation,0);assert.equal(r.estimatedElevation,0);assert.equal(r.reviewedElevation,0);
});
