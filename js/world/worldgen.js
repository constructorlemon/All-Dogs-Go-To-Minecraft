(function () {
  'use strict';
  var AllDogs = (window.AllDogs = window.AllDogs || {});
  var BLOCK = AllDogs.blocks.BLOCK;
  var WORLD_HEIGHT = AllDogs.constants.WORLD_HEIGHT;

  var TREE_MIN_GROUND = 4;

  var SEED = AllDogs.constants.SEED || 0;
  var SEED_X = 0;
  var SEED_Z = 0;
  var _heightCache = new Map();
  var _treeCache = new Map();

  function hashStringSeed(str) {
    var s = String(str);
    var h = 2166136261 >>> 0; // FNV-1a 32-bit
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h | 0;
  }

  function coerceSeed(value) {
    if (value === null || value === undefined || value === '') return (AllDogs.constants.SEED || 0) | 0;
    if (typeof value === 'number') {
      return isFinite(value) ? (value | 0) : ((AllDogs.constants.SEED || 0) | 0);
    }
    var s = String(value).trim();
    if (s === '') return (AllDogs.constants.SEED || 0) | 0;
    if (/^[+-]?\d+$/.test(s)) {
      var n = Number(s);
      if (isFinite(n)) return n | 0;
    }
    return hashStringSeed(s);
  }

  function setSeed(value) {
    SEED = coerceSeed(value);
    SEED_X = (SEED * 374761393) | 0;
    SEED_Z = (SEED * 668265263) | 0;
    _heightCache.clear();
    _treeCache.clear();
  }

  function getSeed() {
    return SEED;
  }

  setSeed(SEED);

  function hash2(x, z) {
    var h = (Math.imul((x | 0) + SEED_X, 374761393) + Math.imul((z | 0) + SEED_Z, 668265263)) | 0;
    h = (h ^ (h >>> 13)) | 0;
    h = Math.imul(h, 1274126177);
    h = (h ^ (h >>> 16)) >>> 0;
    return h / 4294967296;
  }

  function smoothNoise(x, z) {
    var ix = Math.floor(x);
    var iz = Math.floor(z);
    var fx = x - ix;
    var fz = z - iz;
    var sx = fx * fx * (3 - 2 * fx);
    var sz = fz * fz * (3 - 2 * fz);
    var a = hash2(ix, iz);
    var b = hash2(ix + 1, iz);
    var c = hash2(ix, iz + 1);
    var d = hash2(ix + 1, iz + 1);
    var top = a + (b - a) * sx;
    var bottom = c + (d - c) * sx;
    return top + (bottom - top) * sz;
  }

  function fbm(x, z, octaves) {
    var total = 0;
    var amp = 1;
    var norm = 0;
    for (var i = 0; i < octaves; i++) {
      total += smoothNoise(x * Math.pow(2, i), z * Math.pow(2, i)) * amp;
      norm += amp;
      amp *= 0.5;
    }
    return total / norm;
  }

  function heightAt(x, z) {
    var key = x + ',' + z;
    var cached = _heightCache.get(key);
    if (cached !== undefined) return cached;
    var n = fbm(x * 0.03, z * 0.03, 4);
    var hills = fbm(x * 0.012 + 100, z * 0.012 - 100, 3);
    var mountainNoise = fbm(x * 0.008 - 50, z * 0.008 + 50, 3);
    var mountain = Math.max(0, mountainNoise - 0.48);
    mountain = mountain * mountain * 2.2;
    var h = Math.round(28 + (n - 0.5) * 18 + (hills - 0.5) * 24 + mountain * 90);
    if (h < 8) h = 8;
    if (h > WORLD_HEIGHT - 10) h = WORLD_HEIGHT - 10;
    _heightCache.set(key, h);
    return h;
  }

  function isSandPatch(x, z) {
    return hash2(x * 3 + 77, z * 3 + 11) > 0.995;
  }

  function hasTree(x, z) {
    var key = x + ',' + z;
    var cached = _treeCache.get(key);
    if (cached !== undefined) return cached;
    var h = heightAt(x, z);
    var v = false;
    if (h >= 10 && h <= 70 && !isSandPatch(x, z)) {
      v = hash2(x * 5 + 31, z * 5 + 57) > 0.975;
    }
    _treeCache.set(key, v);
    return v;
  }

  function trunkHeight(x, z) {
    return 4 + Math.floor(hash2(x * 11 + 17, z * 11 + 29) * 3);
  }

  function caveNoise(x, y, z) {
    // Cheap layered 3D-ish noise for simple caves.
    var n1 = fbm((x + y * 0.18) * 0.055, (z + y * 0.14) * 0.055, 3);
    var n2 = fbm((x - z * 0.15) * 0.04 + 200, (y * 0.9) * 0.04 - 200, 2);
    return n1 * 0.7 + n2 * 0.3;
  }

  function isCave(x, y, z, surfaceH) {
    if (y < 3) return false;
    if (y >= surfaceH - 1) return false; // keep the top surface block intact
    var n = caveNoise(x, y, z);
    var tunnel = Math.abs(n - 0.53) < 0.075;
    // More common near-surface openings/entrances.
    var entrance = Math.abs(n - 0.53) < 0.12 && y > surfaceH - 10;
    if (!(tunnel || entrance)) return false;
    if (y > 95) return Math.abs(n - 0.53) < 0.085;
    return true;
  }

  function treeBlockAt(x, y, z) {
    for (var tx = x - 2; tx <= x + 2; tx++) {
      for (var tz = z - 2; tz <= z + 2; tz++) {
        if (!hasTree(tx, tz)) continue;
        var ground = heightAt(tx, tz);
        var trunk = trunkHeight(tx, tz);
        var top = ground + trunk;
        if (x === tx && z === tz && y > ground && y <= top) return BLOCK.LOG;
        var dy = y - top;
        if (dy < -1 || dy > 2) continue;
        var rad = dy <= 0 ? 2 : dy === 1 ? 1 : 0;
        if (Math.abs(x - tx) <= rad && Math.abs(z - tz) <= rad) return BLOCK.LEAVES;
      }
    }
    return BLOCK.AIR;
  }

  function blockAt(x, y, z) {
    if (y < 0) return BLOCK.BEDROCK;
    if (y >= WORLD_HEIGHT) return BLOCK.AIR;
    var h = heightAt(x, z);
    if (y <= h) {
      if (y === 0) return BLOCK.BEDROCK;
      if (isCave(x, y, z, h)) return BLOCK.AIR;
      if (y === h) {
        if (isSandPatch(x, z) && h < 40) return BLOCK.SAND;
        if (h >= 78) return BLOCK.STONE;
        if (h >= 68 && hash2(x * 7 + 13, z * 7 - 9) > 0.35) return BLOCK.STONE;
        return BLOCK.GRASS;
      }
      if (y > h - 3) {
        if (h >= 78) return BLOCK.STONE;
        if (h >= 68 && y > h - 2) return BLOCK.STONE;
        return BLOCK.DIRT;
      }
      return BLOCK.STONE;
    }
    if (y > h + 8) return BLOCK.AIR; // above any possible tree
    return treeBlockAt(x, y, z);
  }

  AllDogs.worldgen = {
    setSeed: setSeed,
    getSeed: getSeed,
    coerceSeed: coerceSeed,
    hashStringSeed: hashStringSeed,
    hash2: hash2,
    fbm: fbm,
    heightAt: heightAt,
    isSandPatch: isSandPatch,
    hasTree: hasTree,
    trunkHeight: trunkHeight,
    treeBlockAt: treeBlockAt,
    blockAt: blockAt
  };
})();
