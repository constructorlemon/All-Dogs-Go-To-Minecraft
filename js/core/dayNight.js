(function () {
  'use strict';
  var AllDogs = (window.AllDogs = window.AllDogs || {});
  var THREE = window.THREE;

  var DAY_LENGTH_SECONDS = 600; // 10 minutes total
  var TICKS_PER_SECOND = 2400 / DAY_LENGTH_SECONDS; // 4 ticks/sec

  function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function smoothstep(a, b, t) {
    t = clamp01((t - a) / (b - a || 1));
    return t * t * (3 - 2 * t);
  }

  function colorLerp(hexA, hexB, t) {
    var ar = (hexA >> 16) & 255, ag = (hexA >> 8) & 255, ab = hexA & 255;
    var br = (hexB >> 16) & 255, bg = (hexB >> 8) & 255, bb = hexB & 255;
    var r = Math.round(lerp(ar, br, t));
    var g = Math.round(lerp(ag, bg, t));
    var b = Math.round(lerp(ab, bb, t));
    return (r << 16) | (g << 8) | b;
  }

  class DayNight {
    constructor(scene, camera) {
      this.scene = scene;
      this.camera = camera;
      this.time = 600; // noon
      this.cycleSeconds = DAY_LENGTH_SECONDS;

      this.ambient = new THREE.HemisphereLight(0xcfe8ff, 0x6a6258, 0.95);
      this.sunLight = new THREE.DirectionalLight(0xfff2dc, 1.1);
      this.sunLight.position.set(60, 130, 40);
      this.moonLight = new THREE.DirectionalLight(0x9bb7ff, 0.0);
      this.moonLight.position.set(-60, 80, -40);
      scene.add(this.ambient);
      scene.add(this.sunLight);
      scene.add(this.sunLight.target);
      scene.add(this.moonLight);
      scene.add(this.moonLight.target);

      this.skyGroup = new THREE.Group();
      this.skyGroup.renderOrder = -10;
      scene.add(this.skyGroup);

      this._buildCelestials();
      this._buildClouds();
      this._buildStars();
      this.apply(true);
    }

    _buildCelestials() {
      var sunGeo = new THREE.SphereGeometry(7, 16, 16);
      var sunMat = new THREE.MeshBasicMaterial({ color: 0xfff59a, fog: false });
      this.sunMesh = new THREE.Mesh(sunGeo, sunMat);
      this.skyGroup.add(this.sunMesh);

      var sunGlowGeo = new THREE.SphereGeometry(10, 16, 16);
      var sunGlowMat = new THREE.MeshBasicMaterial({
        color: 0xffe07a, transparent: true, opacity: 0.25, fog: false, depthWrite: false
      });
      this.sunGlow = new THREE.Mesh(sunGlowGeo, sunGlowMat);
      this.skyGroup.add(this.sunGlow);

      var moonGeo = new THREE.SphereGeometry(5.2, 20, 20);
      this.moonMat = new THREE.MeshBasicMaterial({ color: 0xe6edf7, fog: false });
      this.moonMesh = new THREE.Mesh(moonGeo, this.moonMat);
      this.skyGroup.add(this.moonMesh);

      // Simple crater markings using a small canvas texture
      var c = document.createElement('canvas');
      c.width = 64; c.height = 64;
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#e3e8f0';
      ctx.fillRect(0, 0, 64, 64);
      function crater(x, y, r, col) {
        ctx.fillStyle = col;
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      }
      crater(18, 20, 6, '#cfd6e2');
      crater(42, 18, 4, '#d4dbe6');
      crater(34, 38, 8, '#c8d1dd');
      crater(20, 44, 3, '#d8dee8');
      crater(48, 44, 5, '#ccd5e1');
      crater(30, 14, 2, '#d0d7e2');
      crater(12, 36, 2.5, '#d0d7e2');
      // subtle shading
      var grd = ctx.createRadialGradient(24, 24, 8, 32, 32, 36);
      grd.addColorStop(0, 'rgba(255,255,255,0.15)');
      grd.addColorStop(1, 'rgba(40,50,70,0.25)');
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, 64, 64);
      var tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.colorSpace = THREE.SRGBColorSpace;
      this.moonMat.map = tex;
      this.moonMat.needsUpdate = true;

      var moonGlowGeo = new THREE.SphereGeometry(7.5, 16, 16);
      var moonGlowMat = new THREE.MeshBasicMaterial({
        color: 0xb9ccff, transparent: true, opacity: 0.12, fog: false, depthWrite: false
      });
      this.moonGlow = new THREE.Mesh(moonGlowGeo, moonGlowMat);
      this.skyGroup.add(this.moonGlow);
    }

    _buildClouds() {
      this.cloudGroup = new THREE.Group();
      this.skyGroup.add(this.cloudGroup);
      var mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.88, fog: false });
      var mat2 = new THREE.MeshLambertMaterial({ color: 0xf2f6fb, transparent: true, opacity: 0.82, fog: false });

      function puff(w, h, d) {
        return new THREE.BoxGeometry(w, h, d);
      }

      var configs = [
        { x: -120, y: 70, z: -60, s: 1.0 }, { x: -40, y: 78, z: -140, s: 1.3 },
        { x: 80, y: 72, z: -110, s: 0.9 }, { x: 150, y: 82, z: -20, s: 1.2 },
        { x: 40, y: 76, z: 120, s: 1.1 }, { x: -100, y: 74, z: 130, s: 1.0 },
        { x: -160, y: 80, z: 30, s: 1.4 }, { x: 130, y: 68, z: 140, s: 0.8 },
        { x: 0, y: 84, z: -170, s: 1.5 }, { x: -70, y: 66, z: 60, s: 0.85 }
      ];

      for (var i = 0; i < configs.length; i++) {
        var cfg = configs[i];
        var g = new THREE.Group();
        var baseW = 22 * cfg.s;
        var baseH = 4.5 * cfg.s;
        var baseD = 10 * cfg.s;
        var parts = [
          [0, 0, 0, baseW, baseH, baseD, mat],
          [-baseW * 0.35, -0.4 * cfg.s, 1.5 * cfg.s, baseW * 0.55, baseH * 0.75, baseD * 0.8, mat2],
          [baseW * 0.32, -0.6 * cfg.s, -1 * cfg.s, baseW * 0.5, baseH * 0.7, baseD * 0.85, mat2],
          [baseW * 0.05, baseH * 0.35, 0, baseW * 0.45, baseH * 0.55, baseD * 0.7, mat],
          [-baseW * 0.1, -0.2 * cfg.s, -baseD * 0.35, baseW * 0.35, baseH * 0.6, baseD * 0.5, mat2]
        ];
        for (var p = 0; p < parts.length; p++) {
          var pp = parts[p];
          var m = new THREE.Mesh(puff(pp[3], pp[4], pp[5]), pp[6]);
          m.position.set(pp[0], pp[1], pp[2]);
          g.add(m);
        }
        g.position.set(cfg.x, cfg.y, cfg.z);
        g.userData.baseY = cfg.y;
        g.userData.phase = i * 0.7;
        g.userData.speed = 0.6 + (i % 3) * 0.15;
        this.cloudGroup.add(g);
      }
    }

    _buildStars() {
      var count = 300;
      var pos = new Float32Array(count * 3);
      for (var i = 0; i < count; i++) {
        // distribute on upper hemisphere
        var u = Math.random();
        var v = Math.random();
        var theta = 2 * Math.PI * u;
        var phi = Math.acos(lerp(0.05, 1, v)); // above horizon mostly
        var r = 220;
        pos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        pos[i * 3 + 1] = Math.abs(r * Math.cos(phi)) + 20;
        pos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
      }
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      var mat = new THREE.PointsMaterial({ color: 0xffffff, size: 1.6, sizeAttenuation: true, fog: false, transparent: true, opacity: 0.9 });
      this.stars = new THREE.Points(geo, mat);
      this.skyGroup.add(this.stars);
    }

    setTime(t) {
      t = Number(t);
      if (!isFinite(t)) return;
      t = t % 2400;
      if (t < 0) t += 2400;
      this.time = t;
      this.apply(true);
    }

    getTime() { return this.time; }

    timeString() {
      var t = Math.floor(this.time) % 2400;
      var totalMinutes = Math.floor((t / 2400) * 24 * 60);
      var hh = Math.floor(totalMinutes / 60);
      var mm = totalMinutes % 60;
      var h12 = hh % 12;
      if (h12 === 0) h12 = 12;
      var ampm = hh < 12 ? 'AM' : 'PM';
      return String(t).padStart(4, '0') + ' (' + h12 + ':' + String(mm).padStart(2, '0') + ' ' + ampm + ')';
    }

    update(dt) {
      this.time = (this.time + dt * TICKS_PER_SECOND) % 2400;
      if (this.time < 0) this.time += 2400;
      this.apply(false);
    }

    // 0 = sunrise, 600 = noon, 1200 = sunset, 1800 = midnight
    sunFactor() {
      var t = this.time;
      var angle = ((t - 600) / 2400) * Math.PI * 2;
      var h = Math.cos(angle); // 1 at noon, -1 at midnight
      return clamp01((h + 0.1) / 1.1);
    }

    apply(force) {
      var t = this.time;
      var sun = this.sunFactor();
      // Sky color
      var nightSky = 0x0b1630;
      var dawnSky = 0x7a5a7a;
      var daySky = 0x8fc7ff;
      var duskSky = 0xc86f52;
      var sky;
      if (t < 500) {
        // late night -> dawn -> morning
        sky = colorLerp(nightSky, dawnSky, smoothstep(0, 300, t));
        sky = colorLerp(sky, daySky, smoothstep(250, 500, t));
      } else if (t < 1000) {
        sky = daySky;
      } else if (t < 1300) {
        sky = colorLerp(daySky, duskSky, smoothstep(1000, 1200, t));
        sky = colorLerp(sky, nightSky, smoothstep(1180, 1350, t));
      } else {
        sky = colorLerp(nightSky, nightSky, 0);
        if (t < 1500) sky = colorLerp(duskSky, nightSky, smoothstep(1300, 1500, t));
        else sky = nightSky;
      }

      // fine tune with sun factor for smoothness
      var targetSky = colorLerp(nightSky, daySky, smoothstep(0.0, 0.45, sun));
      var warm = 0;
      if (t > 350 && t < 700) warm = smoothstep(350, 500, t) * (1 - smoothstep(550, 700, t));
      if (t > 1050 && t < 1350) warm = smoothstep(1050, 1200, t) * (1 - smoothstep(1200, 1350, t));
      sky = colorLerp(targetSky, (t < 900 ? dawnSky : duskSky), warm * 0.55);

      var fogColor = colorLerp(0x0a1020, 0xcfe6ff, smoothstep(0.05, 0.5, sun));
      fogColor = colorLerp(fogColor, (t < 900 ? 0xd89a7a : 0xd07a62), warm * 0.35);

      if (this.scene.background && this.scene.background.isColor) {
        this.scene.background.setHex(sky);
      } else {
        this.scene.background = new THREE.Color(sky);
      }
      if (this.scene.fog) {
        this.scene.fog.color.setHex(fogColor);
        this.scene.fog.near = lerp(30, 60, smoothstep(0.05, 0.6, sun));
        this.scene.fog.far = lerp(90, 170, smoothstep(0.05, 0.6, sun));
      }

      // Lights
      var ambientIntensity = lerp(0.18, 0.95, smoothstep(0.0, 0.45, sun));
      var sunIntensity = lerp(0.0, 1.15, smoothstep(0.08, 0.55, sun));
      var moonIntensity = lerp(0.22, 0.0, smoothstep(0.1, 0.5, sun));

      this.ambient.intensity = ambientIntensity;
      this.ambient.color.setHex(colorLerp(0x3a4f7a, 0xcfe8ff, smoothstep(0.0, 0.5, sun)));
      this.ambient.groundColor.setHex(colorLerp(0x1a1d28, 0x8a7f6a, smoothstep(0.0, 0.5, sun)));

      this.sunLight.intensity = sunIntensity;
      this.sunLight.color.setHex(colorLerp(0xffb07a, 0xfff2dc, smoothstep(0.2, 0.8, sun)));
      this.moonLight.intensity = moonIntensity;
      this.moonLight.color.setHex(0x9bb7ff);

      // Celestial positions (orbit around player)
      var px = this.camera.position.x;
      var py = this.camera.position.y;
      var pz = this.camera.position.z;
      var angle = ((t / 2400) * Math.PI * 2) - Math.PI / 2; // 600=noon overhead
      var radius = 180;
      var sx = px + Math.cos(angle) * radius;
      var sy = py + Math.sin(angle) * radius;
      var sz = pz - 40;
      var mx = px + Math.cos(angle + Math.PI) * radius;
      var my = py + Math.sin(angle + Math.PI) * radius;
      var mz = pz + 40;

      this.sunMesh.position.set(sx, sy, sz);
      this.sunGlow.position.copy(this.sunMesh.position);
      this.moonMesh.position.set(mx, my, mz);
      this.moonGlow.position.copy(this.moonMesh.position);

      this.sunLight.position.set(sx, sy, sz);
      this.sunLight.target.position.set(px, py, pz);
      this.sunLight.target.updateMatrixWorld();
      this.moonLight.position.set(mx, my, mz);
      this.moonLight.target.position.set(px, py, pz);
      this.moonLight.target.updateMatrixWorld();

      var sunVisible = sy > py - 140;
      var moonVisible = my > py - 140;
      this.sunMesh.visible = sunVisible;
      this.sunGlow.visible = sunVisible;
      this.moonMesh.visible = moonVisible;
      this.moonGlow.visible = moonVisible;

      // Stars
      this.stars.visible = sun < 0.35;
      this.stars.material.opacity = clamp01((0.35 - sun) / 0.35) * 0.95;

      // Clouds: drift and tint
      var cloudTint = colorLerp(0x4a5670, 0xffffff, smoothstep(0.05, 0.45, sun));
      cloudTint = colorLerp(cloudTint, (t < 900 ? 0xffc8a0 : 0xff9a7a), warm * 0.35);
      for (var i = 0; i < this.cloudGroup.children.length; i++) {
        var cloud = this.cloudGroup.children[i];
        cloud.position.x += cloud.userData.speed * 0.01;
        if (cloud.position.x > px + 220) cloud.position.x = px - 220;
        if (cloud.position.x < px - 220) cloud.position.x = px + 220;
        // keep clouds roughly around player
        var dz = cloud.position.z - pz;
        if (dz > 220) cloud.position.z -= 440;
        if (dz < -220) cloud.position.z += 440;
        cloud.position.y = cloud.userData.baseY + Math.sin(t * 0.01 + cloud.userData.phase) * 0.8;
        for (var j = 0; j < cloud.children.length; j++) {
          var part = cloud.children[j];
          if (part.material && part.material.color) part.material.color.setHex(cloudTint);
          if (part.material) part.material.opacity = lerp(0.45, 0.9, smoothstep(0.0, 0.4, sun));
        }
      }

      this.skyFactorValue = sun;
    }
  }

  AllDogs.DayNight = DayNight;
})();
