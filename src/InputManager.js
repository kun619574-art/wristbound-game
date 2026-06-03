const CONTROL_SCALE = 1.1;

export default class InputManager {
  constructor() {
    this.gx = 0;
    this.gy = 0;
    this.sensorGX = 0;
    this.sensorGY = 0;
    this.touchGX = 0;
    this.touchGY = 0;
    this.keys = {};
    this.hasGyro = false;
    this.gyroActive = false;
    this.touchActive = false;
    this.calibrationBeta = 0;
    this.calibrationGamma = 0;
    this.calibrationPending = false;
    this.lastOrientation = null;
    this.status = 'idle';
    this.statusListeners = new Set();
    this.touchTarget = null;
    this._gyroWaitTimer = null;

    this._onKeydown = (event) => {
      this.keys[event.key] = true;
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(event.key)) {
        event.preventDefault();
      }
    };
    this._onKeyup = (event) => { this.keys[event.key] = false; };
    this._onOrientationChange = () => {
      if (!this.gyroActive) return;
      this.calibrationPending = true;
      this._setStatus('gyro-calibrating');
    };

    window.addEventListener('keydown', this._onKeydown);
    window.addEventListener('keyup', this._onKeyup);
    window.addEventListener('orientationchange', this._onOrientationChange);
    if (screen.orientation) screen.orientation.addEventListener('change', this._onOrientationChange);
  }

  onStatusChange(listener) {
    this.statusListeners.add(listener);
    listener(this.getStatus());
    return () => this.statusListeners.delete(listener);
  }

  getStatus() {
    return {
      mode: this.status,
      secureContext: window.isSecureContext,
      gyroActive: this.gyroActive,
      touchActive: this.touchActive,
      angle: this._getScreenAngle(),
    };
  }

  attachTouchControls(target) {
    if (!target || this.touchTarget === target) return;
    this._detachTouchControls();
    this.touchTarget = target;
    this.touchTarget.style.touchAction = 'none';

    this._onPointerDown = (event) => {
      if (event.pointerType === 'mouse') return;
      this.touchActive = true;
      this.touchStartX = event.clientX;
      this.touchStartY = event.clientY;
      this.touchGX = 0;
      this.touchGY = 0;
      this.touchTarget.setPointerCapture?.(event.pointerId);
      if (!this.gyroActive) this._setStatus('touch');
    };
    this._onPointerMove = (event) => {
      if (!this.touchActive || event.pointerType === 'mouse') return;
      const maxDistance = Math.max(54, Math.min(window.innerWidth, window.innerHeight) * 0.18);
      this.touchGX = this._clamp((event.clientX - this.touchStartX) / maxDistance, -1, 1);
      this.touchGY = this._clamp((event.clientY - this.touchStartY) / maxDistance, -1, 1);
      event.preventDefault();
    };
    this._onPointerUp = (event) => {
      if (event.pointerType === 'mouse') return;
      this.touchActive = false;
      this.touchGX = 0;
      this.touchGY = 0;
      this.touchTarget.releasePointerCapture?.(event.pointerId);
    };

    this.touchTarget.addEventListener('pointerdown', this._onPointerDown);
    this.touchTarget.addEventListener('pointermove', this._onPointerMove);
    this.touchTarget.addEventListener('pointerup', this._onPointerUp);
    this.touchTarget.addEventListener('pointercancel', this._onPointerUp);
  }

  async requestGyroPermission() {
    if (!window.isSecureContext) {
      this._setStatus('insecure');
      return false;
    }
    if (typeof DeviceOrientationEvent === 'undefined') {
      this._setStatus('unsupported');
      return false;
    }

    this._setStatus('gyro-requesting');
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const response = await DeviceOrientationEvent.requestPermission();
        if (response !== 'granted') {
          this._setStatus('gyro-denied');
          return false;
        }
      } catch (error) {
        console.warn('陀螺仪权限请求失败:', error);
        this._setStatus('gyro-denied');
        return false;
      }
    }

    this._startGyro();
    return true;
  }

  _startGyro() {
    this.hasGyro = true;
    this.calibrationPending = true;
    this._setStatus('gyro-waiting');
    if (!this._onDeviceOrientation) {
      this._onDeviceOrientation = (event) => {
        if (!Number.isFinite(event.gamma) || !Number.isFinite(event.beta)) return;
        this.lastOrientation = { beta: event.beta, gamma: event.gamma };

        if (this.calibrationPending) {
          this.calibrationBeta = event.beta;
          this.calibrationGamma = event.gamma;
          this.calibrationPending = false;
          this.sensorGX = 0;
          this.sensorGY = 0;
        } else {
          this._updateSensorGravity(event.beta, event.gamma);
        }

        this.gyroActive = true;
        this._clearGyroWaitTimer();
        this._setStatus('gyro-active');
      };
      window.addEventListener('deviceorientation', this._onDeviceOrientation);
    }

    this._clearGyroWaitTimer();
    this._gyroWaitTimer = window.setTimeout(() => {
      if (!this.gyroActive) this._setStatus('gyro-missing');
    }, 2400);
  }

  calibrate() {
    if (!this.gyroActive || !this.lastOrientation) return false;
    this.calibrationBeta = this.lastOrientation.beta;
    this.calibrationGamma = this.lastOrientation.gamma;
    this.sensorGX = 0;
    this.sensorGY = 0;
    this._setStatus('gyro-calibrated');
    window.setTimeout(() => {
      if (this.gyroActive) this._setStatus('gyro-active');
    }, 1100);
    return true;
  }

  update() {
    if (this.touchActive) {
      this.gx = this.touchGX * CONTROL_SCALE;
      this.gy = this.touchGY * CONTROL_SCALE;
      return;
    }
    if (this.gyroActive) {
      this.gx = this.sensorGX * CONTROL_SCALE;
      this.gy = this.sensorGY * CONTROL_SCALE;
      return;
    }

    let kx = 0;
    let ky = 0;
    if (this.keys.ArrowLeft || this.keys.a || this.keys.A) kx -= 1;
    if (this.keys.ArrowRight || this.keys.d || this.keys.D) kx += 1;
    if (this.keys.ArrowUp || this.keys.w || this.keys.W) ky -= 1;
    if (this.keys.ArrowDown || this.keys.s || this.keys.S) ky += 1;
    if (kx !== 0 && ky !== 0) {
      const length = Math.sqrt(kx * kx + ky * ky);
      kx /= length;
      ky /= length;
    }
    this.gx = kx * CONTROL_SCALE;
    this.gy = ky * CONTROL_SCALE;
  }

  getGravity() {
    return { x: this.gx, y: this.gy };
  }

  destroy() {
    window.removeEventListener('keydown', this._onKeydown);
    window.removeEventListener('keyup', this._onKeyup);
    window.removeEventListener('orientationchange', this._onOrientationChange);
    if (screen.orientation) screen.orientation.removeEventListener('change', this._onOrientationChange);
    if (this._onDeviceOrientation) {
      window.removeEventListener('deviceorientation', this._onDeviceOrientation);
    }
    this._clearGyroWaitTimer();
    this._detachTouchControls();
    this.statusListeners.clear();
  }

  _updateSensorGravity(beta, gamma) {
    const betaRad = (beta - this.calibrationBeta) * Math.PI / 180;
    const gammaRad = (gamma - this.calibrationGamma) * Math.PI / 180;
    const baseX = Math.sin(gammaRad) * Math.cos(betaRad);
    const baseY = Math.sin(betaRad);
    const angle = this._getScreenAngle() * Math.PI / 180;
    let gx = baseX * Math.cos(angle) + baseY * Math.sin(angle);
    let gy = -baseX * Math.sin(angle) + baseY * Math.cos(angle);
    const deadZone = 0.035;
    if (Math.abs(gx) < deadZone) gx = 0;
    if (Math.abs(gy) < deadZone) gy = 0;
    this.sensorGX = this._clamp(gx, -1, 1);
    this.sensorGY = this._clamp(gy, -1, 1);
  }

  _getScreenAngle() {
    return screen.orientation?.angle ?? window.orientation ?? 0;
  }

  _setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    const snapshot = this.getStatus();
    this.statusListeners.forEach(listener => listener(snapshot));
  }

  _clearGyroWaitTimer() {
    if (!this._gyroWaitTimer) return;
    window.clearTimeout(this._gyroWaitTimer);
    this._gyroWaitTimer = null;
  }

  _detachTouchControls() {
    if (!this.touchTarget) return;
    this.touchTarget.removeEventListener('pointerdown', this._onPointerDown);
    this.touchTarget.removeEventListener('pointermove', this._onPointerMove);
    this.touchTarget.removeEventListener('pointerup', this._onPointerUp);
    this.touchTarget.removeEventListener('pointercancel', this._onPointerUp);
    this.touchTarget = null;
  }

  _clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }
}
