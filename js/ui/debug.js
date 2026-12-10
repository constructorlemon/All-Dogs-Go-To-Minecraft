(function () {
  'use strict';
  var AllDogs = (window.AllDogs = window.AllDogs || {});

  var WORLD_HEIGHT = AllDogs.constants.WORLD_HEIGHT;

  class DebugHud {
    constructor() {
      this.visible = false;
      this.onCommand = null;

      this.el = document.createElement('div');
      this.el.id = 'debug';
      this.el.className = 'debug hidden';
      var self = this;
      this.el.addEventListener('click', function (e) {
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON')) return;
        // Don't hide when clicking command area; keep debug usable.
      });

      this.list = document.createElement('div');
      this.el.appendChild(this.list);
      document.body.appendChild(this.el);

      this.vals = {};

      this.addRow('fps', 'FPS');
      this.addRow('pos', 'XYZ');
      this.addRow('cell', 'Block');
      this.addRow('state', 'State');
      this.addRow('chunk', 'Chunk');
      this.addRow('facing', 'Facing');
      this.addRow('world', 'World');
      this.addRow('chunks', 'Chunk meshes');
      this.addRow('render', 'Render');
      this.addRow('drops', 'Drops');
      this.addRow('entities', 'Entities');
      this.addRow('inventory', 'Inventory');
      this.addRow('time', 'Time');
      this.addRow('light', 'Lighting');
      this.addRow('perf', 'Perf');
      this.addRow('chunks', 'Chunks/Meshes');

      var cmdWrap = document.createElement('div');
      cmdWrap.className = 'debug-command';
      var cmdLabel = document.createElement('div');
      cmdLabel.className = 'debug-command-label';
      cmdLabel.textContent = 'Command';
      this.cmdInput = document.createElement('input');
      this.cmdInput.className = 'debug-command-input';
      this.cmdInput.type = 'text';
      this.cmdInput.placeholder = '/time 0-2400';
      this.cmdInput.autocomplete = 'off';
      this.cmdInput.spellcheck = false;
      this.cmdLog = document.createElement('div');
      this.cmdLog.className = 'debug-command-log';
      this.cmdLog.textContent = 'Try: /time 600, /light moody, /spectator, /survival';
      cmdWrap.appendChild(cmdLabel);
      cmdWrap.appendChild(this.cmdInput);
      cmdWrap.appendChild(this.cmdLog);
      this.el.appendChild(cmdWrap);

      this.cmdInput.addEventListener('keydown', function (e) {
        e.stopPropagation();
        if (e.code === 'Enter') {
          e.preventDefault();
          var cmd = self.cmdInput.value.trim();
          if (!cmd) return;
          var msg = self.runCommand(cmd);
          self.cmdLog.textContent = msg;
          self.cmdInput.value = '';
        } else if (e.code === 'Escape') {
          e.preventDefault();
          self.cmdInput.blur();
        }
      });
      this.cmdInput.addEventListener('keyup', function (e) { e.stopPropagation(); });
      this.cmdInput.addEventListener('keypress', function (e) { e.stopPropagation(); });
    }

    addRow(id, label) {
      var row = document.createElement('div');
      row.className = 'debug-row';
      var key = document.createElement('span');
      key.className = 'debug-key';
      key.textContent = label + ': ';
      var val = document.createElement('span');
      val.className = 'debug-val';
      row.appendChild(key);
      row.appendChild(val);
      this.list.appendChild(row);
      this.vals[id] = val;
    }

    setRow(id, text) {
      if (this.vals[id]) this.vals[id].textContent = text;
    }

    show() {
      this.visible = true;
      this.el.classList.remove('hidden');
    }

    hide() {
      this.visible = false;
      this.el.classList.add('hidden');
    }

    toggle() {
      if (this.visible) this.hide();
      else this.show();
      return this.visible;
    }

    runCommand(cmd) {
      if (this.onCommand) return this.onCommand(cmd);
      return 'No command handler.';
    }

    update(game, dt) {
      if (!this.visible) return;
      this.game = game;

      var fps = Math.round(1 / Math.max(dt, 1e-4));
      this.setRow('fps', fps + '  (' + (dt * 1000).toFixed(1) + ' ms)');

      var p = game.player.pos;
      this.setRow('pos', this._f(p.x) + ' / ' + this._f(p.y) + ' / ' + this._f(p.z));
      this.setRow('cell', Math.floor(p.x) + ' / ' + Math.floor(p.y) + ' / ' + Math.floor(p.z));

      var pl = game.player;
      this.setRow('state', pl.state + '  h=' + pl.height().toFixed(1) + '  v=' + pl.vel.length().toFixed(1) + (pl.dashRemain > 0 ? '  DASH' : ''));

      var cx = Math.floor(p.x / game.chunkSize);
      var cz = Math.floor(p.z / game.chunkSize);
      this.setRow('chunk', '(' + cx + ', ' + cz + ')  ' + game.chunkSize + '-block chunks');

      var yawDeg = ((game.player.yaw * 180 / Math.PI) % 360 + 360) % 360;
      var pitchDeg = Math.round(game.player.pitch * 180 / Math.PI);
      this.setRow('facing', this._facing(game.player.yaw) + '  yaw ' + Math.round(yawDeg) + '\u00b0  pitch ' + pitchDeg + '\u00b0');

      this.setRow('world', 'infinite x ' + WORLD_HEIGHT + ' x infinite');

      var chunks = {};
      for (var i = 0; i < game.worldMeshes.length; i++) {
        var md = game.worldMeshes[i].userData;
        chunks[md.chunkX + ',' + md.chunkZ] = true;
      }
      this.setRow('chunks', game.worldMeshes.length + ' meshes / ' + Object.keys(chunks).length + ' chunks  r=' + game.renderDistance);

      var info = game.renderer.info.render;
      this.setRow('render', info.calls + ' calls, ' + info.triangles + ' tri');

      var total = 0;
      for (var j = 0; j < game.drops.stacks.length; j++) total += game.drops.stacks[j].qty;
      this.setRow('drops', game.drops.stacks.length + ' stacks (' + total + ' items)');

      var entries = game.inventory.entries();
      var sum = 0;
      for (var k = 0; k < entries.length; k++) sum += entries[k][1];
      this.setRow('inventory', entries.length + ' item types, ' + sum + ' total');

      this.setRow('entities', game.entityManager.entities.length);

      if (game.dayNight) {
        this.setRow('time', game.dayNight.timeString());
      } else {
        this.setRow('time', 'n/a');
      }
      this.setRow('light', (game.world && game.world.lightingMode) || 'moody');
      var p = game.perf || {};
      if (p.avgFrameMs) {
        this.setRow('perf', (p.fps || 0).toFixed(1) + ' fps | frame ' + p.avgFrameMs.toFixed(1) + 'ms | chunks ' + (p.avgChunksMs || 0).toFixed(1) + 'ms | render ' + (p.avgRenderMs || 0).toFixed(1) + 'ms');
      }
      if (game.world) {
        var chunkCount = game.world.chunkMeshes ? game.world.chunkMeshes.size : 0;
        var meshCount = (game.worldMeshes && game.worldMeshes.length) || 0;
        this.setRow('chunks', chunkCount + ' chunks, ' + meshCount + ' meshes');
      }
    }

    _f(v) {
      return v.toFixed(2);
    }

    _facing(yaw) {
      var fx = -Math.sin(yaw);
      var fz = -Math.cos(yaw);
      if (Math.abs(fx) >= Math.abs(fz)) return fx >= 0 ? 'east (+X)' : 'west (-X)';
      return fz >= 0 ? 'south (+Z)' : 'north (-Z)';
    }
  }

  AllDogs.DebugHud = DebugHud;
})();