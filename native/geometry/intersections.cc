// Experimental native kernel: no approximate acceptance or changed tolerance.
// Requires only a C++17 compiler and Node's stable N-API C header.
#include <node_api.h>
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>
#include <memory>
#include <numeric>
#include <stdexcept>
#include <vector>

namespace {
constexpr size_t MAX_POINTS = 100000;
constexpr size_t MAX_RESULTS_PER_PATH = 1000000;
struct Point { double x,y; };
struct Bounds { double minX,minY,maxX,maxY; };
struct Segment { Point a,b; uint32_t path,index; Bounds bounds; };
struct Hit { uint32_t path,index,otherPath,otherIndex; double t,u,x,y; };
struct Tree { Bounds bounds; size_t begin,end; int left=-1,right=-1; };

Bounds segmentBounds(Point a, Point b) {
  const double span=std::max(std::abs(b.x-a.x),std::abs(b.y-a.y));
  const double pad=span*0.001+1e-12;
  return {std::min(a.x,b.x)-pad,std::min(a.y,b.y)-pad,std::max(a.x,b.x)+pad,std::max(a.y,b.y)+pad};
}
bool overlap(Bounds a,Bounds b) {
  return a.minX<=b.maxX && b.minX<=a.maxX && a.minY<=b.maxY && b.minY<=a.maxY;
}
bool intersection(Point a,Point b,Point c,Point d,double &t,double &u,double &x,double &y) {
  // Keep individual IEEE-754 operations and order identical to JS. Build with
  // FMA contraction and fast-math disabled, never change acceptance tolerances.
  const double denominator=(d.y-c.y)*(b.x-a.x)-(d.x-c.x)*(b.y-a.y);
  if (std::abs(denominator)<1e-12) return false;
  t=((c.x-a.x)*(d.y-c.y)-(c.y-a.y)*(d.x-c.x))/denominator;
  u=((c.x-a.x)*(b.y-a.y)-(c.y-a.y)*(b.x-a.x))/denominator;
  if (t < -1e-9 || t > 1+1e-9 || u < -1e-9 || u > 1+1e-9) return false;
  x=a.x+t*(b.x-a.x); y=a.y+t*(b.y-a.y);
  return true;
}
class Kernel {
 public:
  std::vector<Segment> segments;
  std::vector<size_t> pathOffsets;
  std::vector<uint32_t> treeOrder;
  std::vector<Tree> tree;
  explicit Kernel(const double* xy,size_t points,const uint32_t* offsets,size_t pathCount) {
    if (points>MAX_POINTS || pathCount>points/2 || pathCount==0 || offsets[0]!=0 || offsets[pathCount]!=points)
      throw std::runtime_error("invalid geometry dimensions");
    for(size_t i=0;i<points;i++) {
      const double x=xy[2*i],y=xy[2*i+1];
      if (!std::isfinite(x)||!std::isfinite(y)||x<126.8||x>127.2||y<37.4||y>37.75)
        throw std::runtime_error("out-of-envelope point");
    }
    pathOffsets.reserve(pathCount+1); segments.reserve(points-pathCount);
    for(size_t p=0;p<pathCount;p++) {
      const size_t lo=offsets[p],hi=offsets[p+1];
      if (hi>points||hi<lo+2||hi-lo>500) throw std::runtime_error("invalid path offsets");
      pathOffsets.push_back(segments.size());
      for(size_t i=lo;i+1<hi;i++) {
        Point a{xy[2*i],xy[2*i+1]},b{xy[2*i+2],xy[2*i+3]};
        segments.push_back({a,b,static_cast<uint32_t>(p),static_cast<uint32_t>(i-lo),segmentBounds(a,b)});
      }
    }
    pathOffsets.push_back(segments.size()); treeOrder.resize(segments.size());
    std::iota(treeOrder.begin(),treeOrder.end(),0u); tree.reserve(segments.size()/4+1);
    if(!segments.empty()) build(0,segments.size());
  }
  int build(size_t begin,size_t end) {
    Bounds bd{INFINITY,INFINITY,-INFINITY,-INFINITY};
    for(size_t i=begin;i<end;i++) { auto b=segments[treeOrder[i]].bounds;
      bd.minX=std::min(bd.minX,b.minX);bd.minY=std::min(bd.minY,b.minY);
      bd.maxX=std::max(bd.maxX,b.maxX);bd.maxY=std::max(bd.maxY,b.maxY);
    }
    const int id=static_cast<int>(tree.size());tree.push_back({bd,begin,end});
    if(end-begin>16) {
      const bool x=bd.maxX-bd.minX>=bd.maxY-bd.minY;
      // Tree partition order is not externally observable; the final crossing
      // order is restored explicitly. Both versions use the same padded bounds.
      std::stable_sort(treeOrder.begin()+begin,treeOrder.begin()+end,[&](uint32_t a,uint32_t b){
        auto lhs=segments[a].bounds,rhs=segments[b].bounds;
        return x?lhs.minX+lhs.maxX<rhs.minX+rhs.maxX:lhs.minY+lhs.maxY<rhs.minY+rhs.maxY;
      });
      const size_t mid=begin+(end-begin)/2;
      const int left=build(begin,mid),right=build(mid,end);
      tree[id].left=left;tree[id].right=right;
    }
    return id;
  }
  void query(int id,const Segment &first,std::vector<Hit>& results) const {
    const Tree &node=tree[id];if(!overlap(node.bounds,first.bounds))return;
    if(node.left<0) {
      for(size_t i=node.begin;i<node.end;i++) {
        const Segment &second=segments[treeOrder[i]];
        if(second.path<=first.path||!overlap(second.bounds,first.bounds))continue;
        double t,u,x,y;
        if(intersection(first.a,first.b,second.a,second.b,t,u,x,y)) {
          if(results.size()>=MAX_RESULTS_PER_PATH)throw std::runtime_error("experimental native hit limit");
          results.push_back({first.path,first.index,second.path,second.index,t,u,x,y});
        }
      }
    } else { query(node.left,first,results);query(node.right,first,results); }
  }
  std::vector<Hit> collect(uint32_t firstPath) const {
    if(static_cast<size_t>(firstPath)+1>=pathOffsets.size())throw std::runtime_error("path index out of range");
    std::vector<Hit> results;
    for(size_t i=pathOffsets[firstPath];i<pathOffsets[firstPath+1];i++)query(0,segments[i],results);
    std::sort(results.begin(),results.end(),[](const Hit&a,const Hit&b){
      if(a.otherPath!=b.otherPath)return a.otherPath<b.otherPath;
      if(a.index!=b.index)return a.index<b.index;
      return a.otherIndex<b.otherIndex;
    });
    return results;
  }
};

void check(napi_status s) { if(s!=napi_ok)throw std::runtime_error("N-API operation failed"); }
struct Holder { std::unique_ptr<Kernel> kernel; };
const napi_type_tag KERNEL_TAG = {0x9fdd52f24b3e08caULL, 0xf0be939e2640a48eULL};
void finalize(napi_env,void* ptr,void*) { delete static_cast<Holder*>(ptr); }
Holder* getHolder(napi_env env,napi_value external) {
  bool tagged=false;check(napi_check_object_type_tag(env,external,&KERNEL_TAG,&tagged));
  if(!tagged)throw std::runtime_error("invalid kernel handle");
  void* ptr=nullptr;check(napi_get_value_external(env,external,&ptr));
  if(!ptr)throw std::runtime_error("null kernel handle");
  return static_cast<Holder*>(ptr);
}
struct Typed { napi_typedarray_type type; size_t count; void* data; };
Typed typed(napi_env env,napi_value v) {
  Typed a{};napi_value ab;size_t offset=0;
  check(napi_get_typedarray_info(env,v,&a.type,&a.count,&a.data,&ab,&offset));
  return a;
}
napi_value fail(napi_env env,const char* err) { napi_throw_error(env,nullptr,err);return nullptr; }
napi_value create(napi_env env,napi_callback_info info) {
  try {
    size_t n=2;napi_value args[2];check(napi_get_cb_info(env,info,&n,args,nullptr,nullptr));
    if(n!=2)throw std::runtime_error("expected coordinates and offsets");
    const auto xy=typed(env,args[0]),off=typed(env,args[1]);
    if(xy.type!=napi_float64_array||xy.count%2||off.type!=napi_uint32_array||off.count<2||!xy.data||!off.data)
      throw std::runtime_error("invalid coordinate/offset typed arrays");
    auto ptr=std::make_unique<Holder>();
    ptr->kernel=std::make_unique<Kernel>(static_cast<double*>(xy.data),xy.count/2,static_cast<uint32_t*>(off.data),off.count-1);
    napi_value external;check(napi_create_external(env,ptr.get(),finalize,nullptr,&external));ptr.release();
    check(napi_type_tag_object(env,external,&KERNEL_TAG));return external;
  } catch(const std::exception&e) {return fail(env,e.what());}
}
napi_value collect(napi_env env,napi_callback_info info) {
  try {
    size_t n=2;napi_value args[2];check(napi_get_cb_info(env,info,&n,args,nullptr,nullptr));
    if(n!=2)throw std::runtime_error("expected kernel and path index");
    auto* holder=getHolder(env,args[0]);double first;
    check(napi_get_value_double(env,args[1],&first));
    if(!holder->kernel||!std::isfinite(first)||first<0||first>std::numeric_limits<uint32_t>::max()||std::floor(first)!=first)
      throw std::runtime_error("invalid or disposed kernel/index");
    auto hits=holder->kernel->collect(static_cast<uint32_t>(first));
    const size_t count=hits.size()*7;void* output=nullptr;napi_value ab,arr;
    check(napi_create_arraybuffer(env,count*sizeof(double),&output,&ab));
    auto* out=static_cast<double*>(output);size_t i=0;
    for(const auto& h:hits){out[i++]=h.index;out[i++]=h.otherPath;out[i++]=h.otherIndex;out[i++]=h.t;out[i++]=h.u;out[i++]=h.x;out[i++]=h.y;}
    check(napi_create_typedarray(env,napi_float64_array,count,ab,0,&arr));return arr;
  } catch(const std::exception&e) {return fail(env,e.what());}
}
napi_value dispose(napi_env env,napi_callback_info info) {
  try {
    size_t n=1;napi_value arg;check(napi_get_cb_info(env,info,&n,&arg,nullptr,nullptr));
    if(n!=1)throw std::runtime_error("expected kernel");
    getHolder(env,arg)->kernel.reset();napi_value out;check(napi_get_undefined(env,&out));return out;
  } catch(const std::exception&e) {return fail(env,e.what());}
}
napi_value init(napi_env env,napi_value exports) {
  napi_property_descriptor descriptors[]={ {"createKernel",nullptr,create,nullptr,nullptr,nullptr,napi_default,nullptr}, {"collect",nullptr,collect,nullptr,nullptr,nullptr,napi_default,nullptr}, {"dispose",nullptr,dispose,nullptr,nullptr,nullptr,napi_default,nullptr} };
  if(napi_define_properties(env,exports,3,descriptors)!=napi_ok)return fail(env,"export failed");return exports;
}
} // namespace
NAPI_MODULE(NODE_GYP_MODULE_NAME,init)
