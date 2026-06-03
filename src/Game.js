import { CELL, LEVELS, FACE_COLORS, getStartPosition, getMovingTrapPaths } from './LevelData.js';
import { CELL_SIZE } from './Physics.js';
import Physics from './Physics.js';
import LiteRenderer, { shouldUseLiteRenderer } from './LiteRenderer.js';
import InputManager from './InputManager.js';
import AudioManager from './AudioManager.js';
import Transition from './Transition.js';

const State = {
  START: 'START',
  PLAYING: 'PLAYING',
  FALLING: 'FALLING',
  DEAD: 'DEAD',
  TRANSITION: 'TRANSITION',
  COMPLETE: 'COMPLETE',
};

const CHASE_SPAWN_DISTANCE = CELL_SIZE * 2;
const CHASE_SPEED = 58;
const FRAME_DURATION_MS = 1000 / 60;
const FACE_TIME_LIMITS_SECONDS = [24, 36, 48, 72, 144, 216];

export default class Game {
  constructor() {
    this.canvas = document.getElementById('game-canvas');
    this.physics = new Physics();
    this.renderer = null;
    this._rendererPromise = this._createRenderer();
    this.input = new InputManager();
    this.audio = new AudioManager();
    this.transition = new Transition();

    this.state = State.START;
    this.currentFace = 0;
    this.startTime = 0;
    this.elapsedTime = 0;
    this.faceTimes = [];
    this.grid = LEVELS[0].grid.map(row => [...row]);
    this.movingTraps = [];
    this.pendingChaseTraps = [];
    this.collectedStars = 0;
    this.totalStars = 0;
    this.goalUnlocked = true;
    this.deathTimer = 0;
    this._nextTrapId = 1;
    this._lastFrameMs = performance.now();
    this._animFrame = null;
    this._boundLoop = this._loop.bind(this);
    this._toastToken = 0;
    this._goalToastToken = 0;
    this._gridRevision = 0;
    this._lastTimerText = '';
    this._lastCountdownText = '';
    this._lastCountdownSecond = null;
    this._countdownAlertActive = null;
    this.faceTimeRemainingMs = 0;
    this.deathReason = null;

    this.startScreen = document.getElementById('start-screen');
    this.gameScreen = document.getElementById('game-screen');
    this.completeScreen = document.getElementById('complete-screen');
    this.timerEl = document.getElementById('timer');
    this.countdownBar = document.getElementById('countdown-bar');
    this.countdownEl = document.getElementById('countdown');
    this.totalTimeEl = document.getElementById('total-time');
    this.faceToast = document.getElementById('face-toast');
    this.faceToastText = document.getElementById('face-toast-text');
    this.faceToastKicker = document.querySelector('.toast-kicker');
    this.goalToast = document.getElementById('goal-toast');
    this.levelLabel = document.getElementById('level-label');
    this.faceNameEl = document.getElementById('face-name');
    this.starCounterEl = document.getElementById('star-counter');
    this.mechanicHintEl = document.getElementById('mechanic-hint');
    this.sensorStatusEl = document.getElementById('sensor-status');
    this.calibrateButton = document.getElementById('btn-calibrate');
    this.progressDots = document.querySelectorAll('#progress-dots .dot');
    this.levelMenuButton = document.getElementById('btn-level-menu');
    this.levelMenuPanel = document.getElementById('level-menu-panel');
    this.levelMenuButtons = document.querySelectorAll('[data-jump-face]');

    this.levelMenuButton.addEventListener('click', (event) => {
      event.stopPropagation();
      this._toggleLevelMenu();
    });
    this.levelMenuPanel.addEventListener('click', event => event.stopPropagation());
    this.levelMenuButtons.forEach((button) => {
      button.addEventListener('click', () => this.jumpToFace(Number(button.dataset.jumpFace)));
    });
    this.calibrateButton.addEventListener('click', () => this.input.calibrate());
    document.addEventListener('click', () => this._closeLevelMenu());
    this.input.attachTouchControls(this.canvas);
    this.input.onStatusChange(status => this._updateInputStatus(status));
  }

  start() {
    this._showScreen('start');
  }

  async startGame() {
    this.audio.playBackgroundMusic();
    this.audio.unlock().then((unlocked) => {
      if (unlocked) this.audio.playReady();
    });
    await this.input.requestGyroPermission();
    await this._rendererPromise;
    this.currentFace = 0;
    this.faceTimes = [];
    this.startTime = Date.now();
    this.elapsedTime = 0;
    this._lastTimerText = '';
    this._showScreen('game');
    this.renderer.resize();
    this._loadFace(0);
    this._showFaceToast(LEVELS[0].name, 'TUTORIAL');
    this.state = State.PLAYING;
    this._lastFrameMs = performance.now();
    this._startLoop();
  }

  _loadFace(index) {
    const level = LEVELS[index];
    const start = getStartPosition(index);
    this.currentFace = index;
    this.grid = level.grid.map(row => [...row]);
    this._gridRevision++;
    this.physics.reset(start.col, start.row);
    this.movingTraps = this._createPatrolTraps(getMovingTrapPaths(index));
    this.pendingChaseTraps = [];
    this.totalStars = this._countStars();
    this.collectedStars = 0;
    this.goalUnlocked = this.totalStars === 0;
    this.deathTimer = 0;
    this.deathReason = null;
    this.faceTimeRemainingMs = FACE_TIME_LIMITS_SECONDS[index] * 1000;
    this._lastCountdownText = '';
    this._lastCountdownSecond = Math.ceil(this.faceTimeRemainingMs / 1000);
    this._setCountdownAlert(false);
    this._hideGoalToast();
    this._updateCountdownHUD();

    this.levelLabel.textContent = index === 0 ? 'TUTORIAL' : `LEVEL ${String(index).padStart(2, '0')}`;
    this.faceNameEl.textContent = level.name;
    this._setFaceTheme(level);
    this._updateProgressDots(index);
    this._updateStarHUD();
    this._updateMechanicHint();
    this._updateLevelMenuButtons();
    this.renderer.resetLevelEffects();
  }

  _loop(now = performance.now()) {
    if (this.state === State.START || this.state === State.COMPLETE) return;

    const frameDt = Math.max(0, now - this._lastFrameMs);
    const dt = Math.min(50, frameDt);
    this._lastFrameMs = now;
    this.input.update();
    const frameScale = dt / FRAME_DURATION_MS;

    if (this.state === State.DEAD) {
      this.physics.update(0, 0, this.grid, [], false, frameScale);
      this.deathTimer -= dt;
      this._renderFrame();
      if (this.deathTimer <= 0) {
        const wasTimeout = this.deathReason === 'timeout';
        const resetFace = this.currentFace;
        const resetText = resetFace === 0 ? '留在教学关' : `留在第 ${resetFace} 关`;
        this._loadFace(resetFace);
        this._showFaceToast(
          `${wasTimeout ? '时间耗尽' : '陷阱吞噬'} · ${resetText}`,
          wasTimeout ? 'TIME OUT' : 'TRY AGAIN',
          'danger'
        );
        this.state = State.PLAYING;
      }
      this._animFrame = requestAnimationFrame(this._boundLoop);
      return;
    }

    if (this.state === State.PLAYING || this.state === State.FALLING) {
      const { x: gx, y: gy } = this.input.getGravity();
      if (this.state === State.PLAYING) {
        if (!this._updateCountdown(frameDt)) {
          this._renderFrame(gx, gy);
          this._animFrame = requestAnimationFrame(this._boundLoop);
          return;
        }
        this._updatePatrolTraps(dt);
        this._spawnReadyChaseTraps();
        this._updateChaseTraps(dt);
      }

      const result = this.physics.update(gx, gy, this.grid, this.movingTraps, this.goalUnlocked, frameScale);
      if (this.state === State.PLAYING) this._handlePlayingResult(result);
      if (this.state === State.FALLING && result.complete) this._onFaceComplete();
      this._renderFrame(gx, gy);
    }

    this._animFrame = requestAnimationFrame(this._boundLoop);
  }

  _handlePlayingResult(result) {
    if (result.hit) {
      this.audio.playHit(result.speed);
      this._vibrateHit(result.speed);
      this._shakeScreen();
      for (let index = 0; index < this.physics.hitWalls.length; index++) {
        const { col, row } = this.physics.hitWalls[index];
        this.renderer.addFlash(col, row);
      }
    }

    if (result.hitTrap || result.hitMovingTrap) {
      this._onTrapDeath(result.trapPosition);
      return;
    }

    if (result.collectedStar) this._collectStar(result.collectedStar);
    if (result.goalReached && this.goalUnlocked) {
      this.state = State.FALLING;
      this.audio.playFall();
    }
  }

  _collectStar({ col, row }) {
    if (this.grid[row][col] !== CELL.STAR) return;
    this.grid[row][col] = CELL.EMPTY;
    this._gridRevision++;
    this.collectedStars++;
    this.audio.playStarCollect();
    this.renderer.notifyStarCollected(col, row);

    if (LEVELS[this.currentFace].chaseStars) {
      this.pendingChaseTraps.push({ col, row, x: this._cellCenter(col), y: this._cellCenter(row) });
    }

    if (this.collectedStars >= this.totalStars) {
      this.goalUnlocked = true;
      this.audio.playGoalUnlock();
      this._showGoalToast();
    }

    this._updateStarHUD();
  }

  _createPatrolTraps(paths) {
    return paths.map(path => ({
      id: path.id || `patrol-${this._nextTrapId++}`,
      kind: 'patrol',
      active: true,
      x: this._cellCenter(path.startCol),
      y: this._cellCenter(path.startRow),
      waypoints: path.waypoints,
      waypointIndex: 1,
      speed: path.speed,
      radius: 13,
      spawnFlash: 1,
    }));
  }

  _updatePatrolTraps(dt) {
    for (const trap of this.movingTraps) {
      if (trap.kind !== 'patrol' || !trap.active) continue;
      const target = trap.waypoints[trap.waypointIndex];
      if (!target) continue;
      const reached = this._moveTrapToward(trap, this._cellCenter(target.col), this._cellCenter(target.row), trap.speed, dt);
      if (reached) trap.waypointIndex = (trap.waypointIndex + 1) % trap.waypoints.length;
    }
  }

  _spawnReadyChaseTraps() {
    let pendingCount = 0;
    for (let index = 0; index < this.pendingChaseTraps.length; index++) {
      const spawn = this.pendingChaseTraps[index];
      const dx = this.physics.x - spawn.x;
      const dy = this.physics.y - spawn.y;
      if (Math.sqrt(dx * dx + dy * dy) < CHASE_SPAWN_DISTANCE) {
        this.pendingChaseTraps[pendingCount++] = spawn;
        continue;
      }
      this.movingTraps.push({
        id: `chase-${this._nextTrapId++}`,
        kind: 'chase',
        active: true,
        x: spawn.x,
        y: spawn.y,
        speed: CHASE_SPEED,
        radius: 13,
        repathTimer: 0,
        path: [],
        pathIndex: 0,
        spawnFlash: 1,
      });
    }
    this.pendingChaseTraps.length = pendingCount;
  }

  _updateChaseTraps(dt) {
    for (const trap of this.movingTraps) {
      if (trap.kind !== 'chase' || !trap.active) continue;
      trap.repathTimer -= dt;
      if (trap.repathTimer <= 0 || trap.pathIndex >= trap.path.length) {
        trap.path = this._findPath(
          this._toCell(trap.x),
          this._toCell(trap.y),
          this._toCell(this.physics.x),
          this._toCell(this.physics.y)
        );
        trap.pathIndex = Math.min(1, trap.path.length - 1);
        trap.repathTimer = 280;
      }
      const target = trap.path[trap.pathIndex];
      if (!target) continue;
      const reached = this._moveTrapToward(trap, this._cellCenter(target.col), this._cellCenter(target.row), trap.speed, dt);
      if (reached) trap.pathIndex++;
    }
  }

  _moveTrapToward(trap, x, y, speed, dt) {
    const dx = x - trap.x;
    const dy = y - trap.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    if (distance < 0.01) return true;
    const step = speed * (dt / 1000);
    if (step >= distance) {
      trap.x = x;
      trap.y = y;
      return true;
    }
    trap.x += (dx / distance) * step;
    trap.y += (dy / distance) * step;
    return false;
  }

  _findPath(startCol, startRow, endCol, endRow) {
    const cols = this.grid[0].length;
    const queue = [{ col: startCol, row: startRow }];
    const startKey = startRow * cols + startCol;
    const previous = new Map([[startKey, -1]]);
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    for (let index = 0; index < queue.length; index++) {
      const current = queue[index];
      if (current.col === endCol && current.row === endRow) {
        const path = [];
        let key = current.row * cols + current.col;
        while (key >= 0) {
          const col = key % cols;
          const row = Math.floor(key / cols);
          path.push({ col, row });
          key = previous.get(key);
        }
        return path.reverse();
      }

      for (const [dc, dr] of directions) {
        const col = current.col + dc;
        const row = current.row + dr;
        if (row < 0 || col < 0 || row >= this.grid.length || col >= this.grid[row].length) continue;
        const key = row * cols + col;
        if (this.grid[row][col] === CELL.WALL || previous.has(key)) continue;
        previous.set(key, current.row * cols + current.col);
        queue.push({ col, row });
      }
    }
    return [];
  }

  _onTrapDeath(trapPosition) {
    this.state = State.DEAD;
    this.deathTimer = 680;
    this.deathReason = 'trap';
    this._setCountdownAlert(false);
    if (trapPosition) this.renderer.notifyTrapSuction(trapPosition.x, trapPosition.y);
    this.audio.playTrapSuction();
    this.audio.playTrapDeath();
    this._vibrateDeath();
    this._shakeScreen();
  }

  async _onFaceComplete() {
    this.state = State.TRANSITION;
    this._setCountdownAlert(false);
    const previousTotal = this.faceTimes.reduce((sum, value) => sum + value, 0);
    this.faceTimes.push(Date.now() - this.startTime - previousTotal);

    if (this.currentFace >= LEVELS.length - 1) {
      this._onGameComplete();
      return;
    }

    this.audio.playFlip();
    this.transition.show();
    await this.transition.play(this.currentFace, this.currentFace + 1);
    this._loadFace(this.currentFace + 1);
    this._showFaceToast(LEVELS[this.currentFace].name);
    this.transition.hide();
    this.state = State.PLAYING;
  }

  _renderFrame(gx = this.input.gx, gy = this.input.gy) {
    this.elapsedTime = Date.now() - this.startTime;
    const timerText = this._formatTime(this.elapsedTime);
    if (timerText !== this._lastTimerText) {
      this._lastTimerText = timerText;
      this.timerEl.textContent = timerText;
    }
    this.renderer.draw(
      this.currentFace,
      this.physics,
      gx,
      gy,
      this.goalUnlocked,
      this.movingTraps,
      this.grid,
      this._gridRevision
    );
  }

  _onGameComplete() {
    this._stopLoop();
    this._setCountdownAlert(false);
    this.audio.stopBackgroundMusic();
    this.audio.playComplete();
    this.totalTimeEl.textContent = this._formatTime(this.elapsedTime);
    this._showScreen('complete');
    this.state = State.COMPLETE;
  }

  _countStars() {
    let count = 0;
    for (let row = 0; row < this.grid.length; row++) {
      for (let col = 0; col < this.grid[row].length; col++) {
        if (this.grid[row][col] === CELL.STAR) count++;
      }
    }
    return count;
  }

  _updateStarHUD() {
    this.starCounterEl.textContent = `★ ${this.collectedStars}/${this.totalStars}`;
    this.starCounterEl.classList.toggle('hidden', this.totalStars === 0);
    this.starCounterEl.classList.toggle('unlocked', this.totalStars > 0 && this.goalUnlocked);
  }

  _updateMechanicHint() {
    const level = LEVELS[this.currentFace];
    let text = '倾斜手机控制金属球 · 桌面端使用 WASD';
    if (this.totalStars > 0) text = '收集全部星星后进入终点暗井';
    if (this.movingTraps.length > 0) text = '红色陷阱会来回巡游 · 先收集星星';
    if (level.chaseStars) text = '收集星星后尽快离开 · 紫色陷阱会从原地追来';
    this.mechanicHintEl.textContent = text;
  }

  _updateInputStatus({ mode }) {
    const messages = {
      idle: '手机端将自动检测体感',
      insecure: '局域网 HTTP 无法启用体感 · 可在迷宫上拖动控制',
      unsupported: '当前浏览器未提供体感 · 可在迷宫上拖动控制',
      'gyro-requesting': '正在请求体感权限…',
      'gyro-denied': '体感权限未允许 · 可在迷宫上拖动控制',
      'gyro-waiting': '等待体感数据 · 可先在迷宫上拖动',
      'gyro-missing': '未收到体感数据 · 请检查权限或使用触控拖动',
      'gyro-calibrating': '屏幕方向已改变 · 正在重新校准',
      'gyro-calibrated': '体感已校准',
      'gyro-active': '体感已连接 · 保持当前姿态开始倾斜',
      touch: '触控模式 · 在迷宫上拖动控制',
    };
    const good = mode === 'gyro-active' || mode === 'gyro-calibrated';
    this.sensorStatusEl.textContent = messages[mode] || messages.idle;
    this.sensorStatusEl.classList.toggle('sensor-good', good);
    this.sensorStatusEl.classList.toggle('sensor-warn', !good && mode !== 'idle');
    this.calibrateButton.classList.toggle('hidden', !this.input.gyroActive);
  }

  _updateProgressDots(currentIndex) {
    this.progressDots.forEach((dot, index) => {
      dot.classList.remove('active', 'done');
      dot.style.borderColor = '';
      dot.style.background = '';
      dot.style.boxShadow = '';
      const color = FACE_COLORS[index].color;
      if (index < currentIndex) {
        dot.classList.add('done');
        dot.style.background = color;
        dot.style.borderColor = color;
      } else if (index === currentIndex) {
        dot.classList.add('active');
        dot.style.borderColor = color;
        dot.style.boxShadow = `0 0 6px ${color}80`;
      }
    });
  }

  _setFaceTheme(level) {
    const hex = level.color.replace('#', '');
    const rgb = [0, 2, 4].map(offset => parseInt(hex.slice(offset, offset + 2), 16)).join(', ');
    this.gameScreen.style.setProperty('--face-color', level.color);
    this.gameScreen.style.setProperty('--face-rgb', rgb);
  }

  _showFaceToast(text, kicker = 'NEW FACE UNLOCKED', variant = '') {
    const token = ++this._toastToken;
    this.faceToastText.textContent = text;
    this.faceToastKicker.textContent = kicker;
    this.faceToast.classList.toggle('danger', variant === 'danger');
    this.faceToast.classList.toggle('success', variant === 'success');
    this.faceToast.classList.remove('hidden');
    this.faceToast.classList.add('show');
    setTimeout(() => {
      if (token !== this._toastToken) return;
      this.faceToast.classList.remove('show');
      setTimeout(() => {
        if (token === this._toastToken) this.faceToast.classList.add('hidden');
      }, 300);
    }, 1200);
  }

  _showGoalToast() {
    const token = ++this._goalToastToken;
    this.goalToast.classList.remove('hidden');
    requestAnimationFrame(() => {
      if (token === this._goalToastToken) this.goalToast.classList.add('show');
    });
    setTimeout(() => {
      if (token !== this._goalToastToken) return;
      this.goalToast.classList.remove('show');
      setTimeout(() => {
        if (token === this._goalToastToken) this.goalToast.classList.add('hidden');
      }, 220);
    }, 1400);
  }

  _hideGoalToast() {
    this._goalToastToken++;
    this.goalToast.classList.remove('show');
    this.goalToast.classList.add('hidden');
  }

  _showScreen(name) {
    [this.startScreen, this.gameScreen, this.completeScreen, this.transition.screen]
      .forEach(screen => screen.classList.remove('active'));
    if (name === 'start') this.startScreen.classList.add('active');
    if (name === 'game') this.gameScreen.classList.add('active');
    if (name === 'complete') this.completeScreen.classList.add('active');
  }

  _startLoop() {
    if (this._animFrame) cancelAnimationFrame(this._animFrame);
    this._animFrame = requestAnimationFrame(this._boundLoop);
  }

  _stopLoop() {
    if (!this._animFrame) return;
    cancelAnimationFrame(this._animFrame);
    this._animFrame = null;
  }

  restart() {
    this.startGame();
  }

  jumpToFace(index) {
    if (!Number.isInteger(index) || index < 0 || index >= LEVELS.length) return;
    if (!this.renderer) {
      this._rendererPromise.then(() => this.jumpToFace(index));
      return;
    }
    this._closeLevelMenu();
    this.transition.hide();
    this._showScreen('game');
    this._loadFace(index);
    this._showFaceToast(LEVELS[index].name, index === 0 ? 'TUTORIAL' : 'LEVEL JUMP');
    this.state = State.PLAYING;
    this._lastFrameMs = performance.now();
    if (!this._animFrame) this._startLoop();
  }

  _updateCountdown(dt) {
    this.faceTimeRemainingMs = Math.max(0, this.faceTimeRemainingMs - dt);
    const seconds = Math.ceil(this.faceTimeRemainingMs / 1000);

    if (seconds > 0 && seconds <= 5 && seconds !== this._lastCountdownSecond) {
      this.audio.playCountdownTick(seconds);
      this._vibrateCountdown();
      this._shakeCountdownScreen();
    }
    this._lastCountdownSecond = seconds;
    this._setCountdownAlert(seconds > 0 && seconds <= 5);
    this._updateCountdownHUD();

    if (this.faceTimeRemainingMs > 0) return true;
    this._onTimeoutDeath();
    return false;
  }

  _updateCountdownHUD() {
    const text = this._formatCountdown(this.faceTimeRemainingMs);
    if (text === this._lastCountdownText) return;
    this._lastCountdownText = text;
    this.countdownEl.textContent = text;
  }

  _setCountdownAlert(active) {
    if (active === this._countdownAlertActive) return;
    this._countdownAlertActive = active;
    this.countdownBar.classList.toggle('countdown-alert', active);
    this.gameScreen.classList.toggle('countdown-alert', active);
  }

  _onTimeoutDeath() {
    this.state = State.DEAD;
    this.deathTimer = 680;
    this.deathReason = 'timeout';
    this._setCountdownAlert(false);
    this.physics.beginFall('timeout', this.physics.x, this.physics.y);
    this.audio.playTimeout();
    this._vibrateDeath();
    this._shakeScreen();
  }

  _toggleLevelMenu() {
    const hidden = this.levelMenuPanel.classList.toggle('hidden');
    this.levelMenuButton.setAttribute('aria-expanded', String(!hidden));
  }

  _closeLevelMenu() {
    this.levelMenuPanel.classList.add('hidden');
    this.levelMenuButton.setAttribute('aria-expanded', 'false');
  }

  _updateLevelMenuButtons() {
    this.levelMenuButtons.forEach((button) => {
      button.classList.toggle('active', Number(button.dataset.jumpFace) === this.currentFace);
    });
  }

  _vibrateHit(speed = 0) {
    const intensity = Math.min(speed / this.physics.maxSpeed, 1);
    const pattern = 30 + Math.round(intensity * 90);
    if (!this._tryVibrate(pattern)) this.audio.playBuzz(Math.max(0.25, intensity), 0.65);
  }

  _vibrateDeath() {
    if (!this._tryVibrate([70, 45, 150])) this.audio.playBuzz(1, 1.25);
  }

  _vibrateCountdown() {
    if (!this._tryVibrate([210, 55, 210])) this.audio.playBuzz(1, 1.05);
  }

  _tryVibrate(pattern) {
    if (typeof navigator.vibrate !== 'function') return false;
    try {
      return navigator.vibrate(pattern) !== false;
    } catch {
      return false;
    }
  }

  _shakeScreen() {
    this.canvas.classList.add('shake');
    setTimeout(() => this.canvas.classList.remove('shake'), 100);
  }

  _shakeCountdownScreen() {
    this.gameScreen.classList.remove('countdown-tick-shake');
    this.countdownBar.classList.remove('countdown-tick-pulse');
    void this.gameScreen.offsetWidth;
    this.gameScreen.classList.add('countdown-tick-shake');
    this.countdownBar.classList.add('countdown-tick-pulse');
    setTimeout(() => {
      this.gameScreen.classList.remove('countdown-tick-shake');
      this.countdownBar.classList.remove('countdown-tick-pulse');
    }, 180);
  }

  _cellCenter(value) {
    return value * CELL_SIZE + CELL_SIZE / 2;
  }

  _toCell(value) {
    return Math.max(0, Math.min(14, Math.floor(value / CELL_SIZE)));
  }

  _formatTime(ms) {
    const totalSeconds = Math.floor(ms / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  _formatCountdown(ms) {
    const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  }

  _createRenderer() {
    if (shouldUseLiteRenderer()) {
      this.renderer = new LiteRenderer(this.canvas);
      return Promise.resolve(this.renderer);
    }

    return import('./Renderer.js')
      .then(({ default: Renderer }) => {
        this.renderer = new Renderer(this.canvas);
        return this.renderer;
      })
      .catch((error) => {
        console.warn('WebGL renderer failed, using lightweight renderer:', error);
        this.renderer = new LiteRenderer(this.canvas);
        return this.renderer;
      });
  }
}
