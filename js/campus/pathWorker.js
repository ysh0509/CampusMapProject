/*
pathWorker.js
해당 js는 웹 워커로서, 경로 탐색 알고리즘을 실행하는 역할 수행
*/

import { findRoute, findRoutes } from './pathfinder.js';
import {isIndexedRoutingGraph,findIndexedRoutes,findIndexedRoute} from './indexed-routing.js';

let activeGraph = null;

self.onmessage = function (e) {
  const { type, graphObj, start, end, mode, modes, algorithm, requestId } = e.data;
  try {
    if (type === 'init') {
      activeGraph = graphObj;
      self.postMessage({ type: 'ready' });
      return;
    }

    if (type === 'route-batch') {
      if (!activeGraph) throw new Error('Routing graph is not initialized.');
      const results = (isIndexedRoutingGraph(activeGraph)?findIndexedRoutes(activeGraph,start,end,modes,{algorithm}):findRoutes(activeGraph, start, end, modes, { algorithm }))
        .map(result => ({ ...result, mode: result.profile }));
      self.postMessage({ type: 'route-batch-result', requestId, results });
      return;
    }

    // Backward-compatible single route request.
    const source=graphObj||activeGraph;const result=isIndexedRoutingGraph(source)?findIndexedRoute(source,start,end,mode,{algorithm}):findRoute(source,start,end,mode,{algorithm});
    self.postMessage({ ...result, mode: result.profile });
  } catch (err) {
    self.postMessage({ type: type === 'route-batch' ? 'route-batch-result' : type, requestId,
      path: [], mode, results: [], error: err.message });
  }
};
