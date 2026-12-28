import test from 'node:test';import assert from 'node:assert/strict';
import {classifyConnectorDependencies as classify} from '../../server/floorplan-migration.mjs';
const campus_id='10000000-0000-0000-0000-000000000001';
const inside={id:'i',scope:'INDOOR',kind:'WAYPOINT',floor_id:'floor-a',building_id:'a',floor_plan_id:'plan-a'};
const outside={id:'o',campus_id,scope:'OUTDOOR',kind:'WAYPOINT',floor_id:null,building_id:null,floor_plan_id:null,coordinate_space:'WGS84',is_active:true,approved_at:'time',approved_by:'reviewer'};
const room={id:'j',campus_id,scope:'INDOOR',kind:'STAIR',floor_id:'floor-b',building_id:'a',floor_plan_id:'plan-b',coordinate_space:'FLOOR_IMAGE',is_active:true,approved_at:'time',approved_by:'reviewer',plan_current:true};
const externalEdge={id:'x',from_node_id:'i',to_node_id:'o',scope:'TRANSFER',kind:'TRANSFER',direction:'BIDIRECTIONAL',coordinate_space:'FLOOR_IMAGE',points:null,source_path:[],distance_m:5,base_cost:5,slope_ratio:null,grade_quality:'UNKNOWN',walkable:true,accessible:true,accessibility_status:'UNKNOWN',has_stairs:false,has_elevator:false,has_escalator:false,from_floor_plan_id:'plan-a',to_floor_plan_id:null,shared_structure_link_id:null};
const entrance={id:'ent',indoor_node_id:'i',outdoor_node_id:'o',floor_id:'floor-a',building_id:'a',kind:'OUTDOOR_TRANSFER',space_id:null,accessible:true,name:'door'};
test('exact transfer dependencies are supported, unsupported metadata or missing/duplicate entrance fails closed',()=>{
 const r=classify([inside],[outside],[externalEdge],[entrance],[]);assert.equal(r.connectors[0].relation,'TRANSFER');assert.equal(r.unmatchedEntrances,0);
 for(const partial of [{points:[[0,0],[1,1]]},{source_path:[[1,2]]},{grade_quality:'MEASURED'},{accessibility_status:'VERIFIED_ACCESSIBLE'},{accessible:false},{base_cost:7},{to_floor_plan_id:'wrong'}]){
  const q=classify([inside],[outside],[{...externalEdge,...partial}],[entrance],[]);assert.equal(q.unsupported,1);assert.equal(q.connectors.length,0);
 }
 for(const e of [[],[{...entrance,space_id:'occupied'}],[entrance,{...entrance,id:'duplicate'}]])assert.equal(classify([inside],[outside],[externalEdge],e,[]).unsupported,1);
 assert.equal(classify([inside],[{...outside,is_active:false}],[externalEdge],[entrance],[]).unsupported,1);
});
test('same-building vertical and shared facility links require matching current endpoints',()=>{
 const n={...inside,kind:'STAIR'},e={...externalEdge,to_node_id:'j',scope:'INDOOR',kind:'STAIRS',accessible:false,has_stairs:true,to_floor_plan_id:'plan-b'};
 assert.equal(classify([n],[room],[e],[],[]).connectors[0].relation,'SAME_BUILDING_VERTICAL');
 assert.equal(classify([n],[{...room,plan_current:false}],[e],[],[]).unsupported,1);
 assert.equal(classify([n],[{...room,kind:'ELEVATOR'}],[e],[],[]).unsupported,1);
 const shared={id:'link',from_floor_id:'floor-a',to_floor_id:'floor-b',connector_class:'VERTICAL',verified_active:true};
 const foreign={...room,building_id:'b'};
 assert.equal(classify([n],[foreign],[{...e,shared_structure_link_id:'link'}],[],[shared]).connectors[0].relation,'SHARED_STRUCTURE');
 assert.equal(classify([n],[foreign],[{...e,shared_structure_link_id:'link'}],[],[{...shared,verified_active:false}]).unsupported,1);
 assert.equal(classify([n],[foreign],[{...e,shared_structure_link_id:'link'}],[],[{...shared,connector_class:'PASSAGE'}]).unsupported,1);
});
