/* Chunk mesh builder worker (classic worker). */
self.window = self;
self.AllDogs = self.AllDogs || {};
try {
  importScripts('../core/constants.js', './blocks.js', './worldgen.js');
} catch (e) {
  // If importScripts fails, worker will report errors per request.
}

(function () {
  'use strict';
  var AllDogs = self.AllDogs || {};
  var blocks = AllDogs.blocks || {};
  var BLOCK = (blocks.BLOCK) || { AIR: 0 };
  var BLOCK_DEFS = blocks.BLOCK_DEFS || {};
  var CHUNK_SIZE = (AllDogs.constants && AllDogs.constants.CHUNK_SIZE) || 16;
  var WORLD_HEIGHT = (AllDogs.constants && AllDogs.constants.WORLD_HEIGHT) || 128;

  function occludesTexture(key) {
    if (key === 'leaves') return false;
    // mod textures: assume occluding (main thread has full texture info)
    return true;
  }
  AllDogs.textures = AllDogs.textures || { occludesTexture: occludesTexture };

  var FACES = [
    { d: [1, 0, 0], planeIdx: 0, uIdx: 2, vIdx: 1, corners: [[0, 0], [0, 1], [1, 1], [1, 0]] },
    { d: [-1, 0, 0], planeIdx: 0, uIdx: 2, vIdx: 1, corners: [[1, 0], [1, 1], [0, 1], [0, 0]] },
    { d: [0, 1, 0], planeIdx: 1, uIdx: 0, vIdx: 2, corners: [[0, 1], [1, 1], [1, 0], [0, 0]] },
    { d: [0, -1, 0], planeIdx: 1, uIdx: 0, vIdx: 2, corners: [[0, 0], [1, 0], [1, 1], [0, 1]] },
    { d: [0, 0, 1], planeIdx: 2, uIdx: 0, vIdx: 1, corners: [[1, 0], [1, 1], [0, 1], [0, 0]] },
    { d: [0, 0, -1], planeIdx: 2, uIdx: 0, vIdx: 1, corners: [[0, 0], [0, 1], [1, 1], [1, 0]] }
  ];

  function capFace(axis, dir) {
    if (axis === 'x') return dir[0] !== 0;
    if (axis === 'z') return dir[2] !== 0;
    return dir[1] !== 0;
  }
  var AXIS_FACE_CELLS = { x: [2,3,1,0,4,5], y: [0,1,2,3,4,5], z: [0,1,5,4,2,3] };
  function rotateY(d, turns) {
    var x=d[0], z=d[2];
    for (var i=0;i<((turns%4)+4)%4;i++){ var nx=z; z=-x; x=nx; }
    return [x,d[1],z];
  }
  function sameDir(a,b){ return a[0]===b[0]&&a[1]===b[1]&&a[2]===b[2]; }
  var YAW_FACE_CELLS = [];
  for (var yq=0;yq<4;yq++){ var yremap=[]; for (var yf=0;yf<6;yf++){ var want=rotateY(FACES[yf].d,4-yq); for (var yc=0;yc<6;yc++){ if (sameDir(FACES[yc].d,want)){ yremap[yf]=yc; break; } } } YAW_FACE_CELLS.push(yremap); }
  function faceKey(tex, f, axis, yaw) {
    if (tex === 'grass') return f === 2 ? 'grass_top' : 'grass_side';
    if (tex === 'log') return capFace(axis || 'y', FACES[f].d) ? 'log_top' : 'log_side';
    if (blocks.isModTextureKey && blocks.isModTextureKey(tex)) {
      var cell = f;
      if (yaw != null && YAW_FACE_CELLS[yaw]) cell = YAW_FACE_CELLS[yaw][f];
      else if (blocks.isDirectionalKey && blocks.isDirectionalKey(tex)) { var remap = AXIS_FACE_CELLS[axis]; if (remap) cell = remap[f]; }
      return tex + '#' + cell;
    }
    return tex;
  }
  function axisSize(axis, chunkSize, worldHeight) { return axis === 1 ? worldHeight : chunkSize; }
  function makeGrid(u,v){ return {u:u,v:v,data:new Int32Array(u*v)}; }

  function buildMesh(payload) {
    var cx = payload.cx|0, cz = payload.cz|0;
    var chunkSize = payload.chunkSize || CHUNK_SIZE;
    var worldHeight = payload.worldHeight || WORLD_HEIGHT;
    var lightingMode = payload.lightingMode || 'moody';
    var data = new Int16Array(payload.data);
    var neighborData = payload.neighborData || {};
    var cx0 = cx*chunkSize, cz0 = cz*chunkSize;
    var skyTop = new Map();

    if (AllDogs.worldgen && AllDogs.worldgen.setSeed && payload.seed !== undefined) {
      AllDogs.worldgen.setSeed(payload.seed);
    }

    function getArr(ccx, ccz) {
      if (ccx === cx && ccz === cz) return data;
      var nd = neighborData[ccx+','+ccz];
      if (!nd) return null;
      return (nd instanceof Int16Array) ? nd : new Int16Array(nd);
    }

    function get(x,y,z){
      if (y < 0) return BLOCK.BEDROCK;
      if (y >= worldHeight) return BLOCK.AIR;
      var ccx = Math.floor(x / chunkSize);
      var ccz = Math.floor(z / chunkSize);
      var arr = getArr(ccx, ccz);
      if (arr) {
        var lx = x - ccx*chunkSize;
        var lz = z - ccz*chunkSize;
        return arr[(lx*chunkSize + lz)*worldHeight + y];
      }
      if (AllDogs.worldgen && AllDogs.worldgen.blockAt) return AllDogs.worldgen.blockAt(x,y,z);
      return BLOCK.AIR;
    }

    function isFaceExposed(x,y,z){
      if (y < 0 || y >= worldHeight) return true;
      var id = get(x,y,z);
      if (id === BLOCK.AIR) return true;
      var def = BLOCK_DEFS[id];
      if (!def) return true;
      return !occludesTexture(def.texture);
    }

    function skyTopY(x,z){
      var key=x+','+z;
      var cached=skyTop.get(key); if (cached!==undefined) return cached;
      var top=-1;
      for (var y=worldHeight-1;y>=0;y--){
        var id=get(x,y,z); if (id===BLOCK.AIR) continue;
        var def=BLOCK_DEFS[id];
        if (def && !occludesTexture(def.texture)) continue;
        top=y; break;
      }
      skyTop.set(key,top); return top;
    }

    function skyExposureAt(x,y,z){
      if (y < 0) return 0.06;
      if (y >= worldHeight) return 1;
      var top = skyTopY(x,z);
      var mode = lightingMode;
      if (y > top) return mode === 'flat' ? 0.95 : 1.0;
      var depth = top - y;
      if (mode === 'bright') { if (depth<=2) return 0.55; if (depth<=5) return 0.38; return 0.28; }
      if (mode === 'flat') return 0.85;
      if (depth<=1) return 0.32; if (depth<=3) return 0.16; if (depth<=6) return 0.08; return 0.04;
    }

    function occludesAO(x,y,z){
      var id=get(x,y,z); if (id===BLOCK.AIR) return false;
      var def=BLOCK_DEFS[id]; if (!def) return true;
      return occludesTexture(def.texture);
    }

    function aoForFace(x,y,z,f){
      var face=FACES[f], n=face.d, uIdx=face.uIdx, vIdx=face.vIdx, out=0;
      for (var c=0;c<4;c++){
        var cv=face.corners[c]; var su=cv[0]===0?-1:1; var sv=cv[1]===0?-1:1;
        var ax=x+n[0], ay=y+n[1], az=z+n[2];
        var ux=ax,uy=ay,uz=az; if(uIdx===0) ux+=su; else if(uIdx===1) uy+=su; else uz+=su;
        var vx=ax,vy=ay,vz=az; if(vIdx===0) vx+=sv; else if(vIdx===1) vy+=sv; else vz+=sv;
        var cx2=ux+(vx-ax), cy2=uy+(vy-ay), cz2=uz+(vz-az);
        var s1=occludesAO(ux,uy,uz)?1:0; var s2=occludesAO(vx,vy,vz)?1:0; var sc=occludesAO(cx2,cy2,cz2)?1:0;
        var ao=(s1&&s2)?0:(3-(s1+s2+sc));
        out |= (ao&3) << (c*2);
      }
      return out;
    }

    var faceGrids=[]; for (var f2=0;f2<FACES.length;f2++) faceGrids.push(new Map());
    for (var f3=0;f3<FACES.length;f3++){ FACES[f3].uSize=axisSize(FACES[f3].uIdx,chunkSize,worldHeight); FACES[f3].vSize=axisSize(FACES[f3].vIdx,chunkSize,worldHeight); }
    var keyIds=new Map(); var idToKey=[]; function keyId(key){ var id=keyIds.get(key); if(!id){ idToKey.push(key); id=idToKey.length; keyIds.set(key,id);} return id; }

    for (var lx=0; lx<chunkSize; lx++){
      var x=cx0+lx;
      for (var lz=0; lz<chunkSize; lz++){
        var z=cz0+lz;
        var col=(lx*chunkSize+lz)*worldHeight;
        for (var y=0;y<worldHeight;y++){
          var id=data[col+y]; if (id===BLOCK.AIR) continue;
          var def=BLOCK_DEFS[id]; if(!def) continue;
          var tex=def.texture;
          for (var fi=0; fi<FACES.length; fi++){
            var face=FACES[fi]; var nx=x+face.d[0], ny=y+face.d[1], nz=z+face.d[2];
            if (!isFaceExposed(nx,ny,nz)) continue;
            var plane=(face.planeIdx===0?nx:(face.planeIdx===1?ny:nz)) + (face.d[face.planeIdx]>0?1:0);
            var u=(face.uIdx===0?x:(face.uIdx===1?y:z));
            var v=(face.vIdx===0?x:(face.vIdx===1?y:z));
            var grids=faceGrids[fi]; var grid=grids.get(plane);
            if(!grid){ grid=makeGrid(face.uSize,face.vSize); grids.set(plane,grid); }
            var gridU = (face.uIdx===1?u:(u - (face.uIdx===0?cx0:cz0)));
            var gridV = (face.vIdx===1?v:(v - (face.vIdx===0?cx0:cz0)));
            var ao = aoForFace(x,y,z,fi);
            grid.data[gridV*grid.u + gridU] = keyId(faceKey(tex,fi,def.axis||'y',def.yaw) + '|' + ao);
          }
        }
      }
    }

    var meshesOutByKey = new Map();
    var FACE_SHADE=[0.82,0.82,1.0,0.55,0.86,0.76];

    function ensureMesh(key){
      var m = meshesOutByKey.get(key);
      if (!m){ m={key:key,positions:[],normals:[],uvs:[],colors:[],indices:[],verts:0}; meshesOutByKey.set(key,m); }
      return m;
    }

    function pushQuad(m, qFace, f, plane, u0, v0, w, h, aoPacked){
      var uMin = qFace.uIdx === 1 ? u0 : (qFace.uIdx === 0 ? cx0 : cz0) + u0;
      var vMin = qFace.vIdx === 1 ? v0 : (qFace.vIdx === 0 ? cx0 : cz0) + v0;
      var axis = qFace.planeIdx; var airAxis = plane + (qFace.d[axis] > 0 ? 0 : -1);
      var sx=0,sy=0,sz=0;
      if (axis === 0) { sx = airAxis; sy = (qFace.uIdx === 1 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); sz = (qFace.uIdx === 2 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); }
      else if (axis === 1) { sy = airAxis; sx = (qFace.uIdx === 0 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); sz = (qFace.uIdx === 2 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); }
      else { sz = airAxis; sx = (qFace.uIdx === 0 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); sy = (qFace.uIdx === 1 ? Math.floor(uMin + w * 0.5) : Math.floor(vMin + h * 0.5)); }
      var exposure = skyExposureAt(sx,sy,sz);
      var baseShade = FACE_SHADE[f] * (0.25 + 0.75 * exposure);
      var ao0=(aoPacked>>0)&3, ao1=(aoPacked>>2)&3, ao2=(aoPacked>>4)&3, ao3=(aoPacked>>6)&3;
      var aoShade=[0.55+0.15*ao0,0.55+0.15*ao1,0.55+0.15*ao2,0.55+0.15*ao3];
      var base=m.verts;
      for (var c=0;c<4;c++){
        var cv=qFace.corners[c]; var px=0,py=0,pz=0;
        if(qFace.planeIdx===0) px=plane; else if(qFace.planeIdx===1) py=plane; else pz=plane;
        if(qFace.uIdx===0) px=uMin+cv[0]*w; else if(qFace.uIdx===1) py=uMin+cv[0]*w; else pz=uMin+cv[0]*w;
        if(qFace.vIdx===0) px=vMin+cv[1]*h; else if(qFace.vIdx===1) py=vMin+cv[1]*h; else pz=vMin+cv[1]*h;
        m.positions.push(px,py,pz); m.normals.push(qFace.d[0],qFace.d[1],qFace.d[2]); m.uvs.push(cv[0]*w,cv[1]*h);
        var shade=baseShade*aoShade[c]; m.colors.push(shade,shade,shade);
      }
      if (ao0+ao2 > ao1+ao3) m.indices.push(base,base+1,base+3,base+1,base+2,base+3);
      else m.indices.push(base,base+1,base+2,base,base+2,base+3);
      m.verts += 4;
    }

    for (var f4=0; f4<FACES.length; f4++){
      var grids4 = faceGrids[f4];
      var qFace=FACES[f4];
      grids4.forEach(function(grid, plane){
        var handled = new Uint8Array(grid.data.length);
        for (var v=0; v<grid.v; v++){
          for (var u=0; u<grid.u; u++){
            var idx=v*grid.u+u; if (handled[idx]) continue;
            var kid=grid.data[idx]; if (!kid) continue;
            var w=1; while(u+w<grid.u && !handled[v*grid.u+u+w] && grid.data[v*grid.u+u+w]===kid) w++;
            var h=1; var ok=true; while(v+h<grid.v && ok){ for(var uu=0;uu<w;uu++){ var i2=(v+h)*grid.u+u+uu; if(handled[i2]||grid.data[i2]!==kid){ok=false;break;} } if(ok) h++; }
            for (var yy=v; yy<v+h; yy++) for (var xx=u; xx<u+w; xx++) handled[yy*grid.u+xx]=1;
            var rawKey=idToKey[kid-1]; var aoSep=rawKey.lastIndexOf('|');
            var key=aoSep>=0?rawKey.slice(0,aoSep):rawKey;
            var aoPacked=aoSep>=0?(parseInt(rawKey.slice(aoSep+1),10)||0):0xff;
            var m = ensureMesh(key);
            pushQuad(m, qFace, f4, plane, u, v, w, h, aoPacked);
          }
        }
      });
    }

    var outMeshes = [];
    meshesOutByKey.forEach(function(m){
      outMeshes.push({
        key: m.key,
        positions: new Float32Array(m.positions),
        normals: new Float32Array(m.normals),
        uvs: new Float32Array(m.uvs),
        colors: new Float32Array(m.colors),
        indices: new Uint32Array(m.indices)
      });
    });

    return { meshes: outMeshes };
  }

  self.onmessage = function (e) {
    var msg = e.data || {};
    if (msg.type !== 'mesh') return;
    try {
      var result = buildMesh(msg);
      var transfer = [];
      for (var i=0;i<result.meshes.length;i++){
        var m=result.meshes[i];
        transfer.push(m.positions.buffer, m.normals.buffer, m.uvs.buffer, m.colors.buffer, m.indices.buffer);
      }
      self.postMessage({ type:'meshResult', id: msg.id, cx: msg.cx, cz: msg.cz, meshes: result.meshes }, transfer);
    } catch (err) {
      self.postMessage({ type:'meshError', id: msg.id, cx: msg.cx, cz: msg.cz, error: String(err && err.message || err) });
    }
  };
})();
