package com.tokenpet.pet

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.SystemClock
import android.view.Surface
import android.view.WindowManager
import kotlin.math.sqrt

/**
 * 手机倾斜（让宠物往低处看）和摇晃（头晕）。
 * 优先用系统的重力和线性加速度传感器；没有的机型退回加速度计，自己用低通滤波分出重力。
 * 回调都在主线程。不需要权限。
 */
class MotionSensor(context: Context) : SensorEventListener {
    private val manager = context.applicationContext.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    private val gravitySensor = manager?.getDefaultSensor(Sensor.TYPE_GRAVITY)
    private val linearSensor = manager?.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION)
    private val accelSensor = if (gravitySensor == null || linearSensor == null) manager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER) else null

    private val windows = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var rotation = -1

    private var lastShake = -1e12
    private var shakeEnergy = 0.0
    private var baseX = 0.0
    private var baseZ = 0.0
    private var hasBase = false

    // 退回加速度计时自己估的重力
    private val grav = DoubleArray(3)
    private var hasGrav = false

    /** 倾斜量，-1...1，当前屏幕坐标：x 往右为正，y 往下为正 */
    var tilt: Vec = Vec.Zero
        private set
    var onShake: (() -> Unit)? = null

    var isRunning = false
        private set

    fun start() {
        val m = manager ?: return
        if (isRunning) return
        val period = 1_000_000 / 30 // 每秒 30 次，下面的滤波系数按这个频率定的
        if (accelSensor != null) {
            m.registerListener(this, accelSensor, period)
        } else {
            m.registerListener(this, gravitySensor, period)
            m.registerListener(this, linearSensor, period)
        }
        isRunning = true
    }

    fun stop() {
        if (!isRunning) return
        manager?.unregisterListener(this)
        isRunning = false
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {}

    override fun onSensorChanged(e: SensorEvent) {
        val v = e.values
        when (e.sensor.type) {
            Sensor.TYPE_GRAVITY -> handleGravity(v[0] / G, v[1] / G, v[2] / G)
            Sensor.TYPE_LINEAR_ACCELERATION -> handleAcceleration(v[0] / G, v[1] / G, v[2] / G)
            Sensor.TYPE_ACCELEROMETER -> {
                if (!hasGrav) {
                    for (i in 0..2) grav[i] = v[i].toDouble()
                    hasGrav = true
                }
                for (i in 0..2) grav[i] = grav[i] * 0.9 + v[i] * 0.1
                handleGravity(grav[0] / G, grav[1] / G, grav[2] / G)
                handleAcceleration((v[0] - grav[0]) / G, (v[1] - grav[1]) / G, (v[2] - grav[2]) / G)
            }
        }
    }

    /** ax/ay/az：安卓传感器读数（单位 g）。安卓报的是支撑力方向，和 iOS 的重力方向正好相反 */
    private fun handleGravity(ax: Double, ay: Double, az: Double) {
        // 传感器的轴跟随设备的自然方向，屏幕可能竖拿、横放，也可能是默认横向的平板。
        @Suppress("DEPRECATION")
        val currentRotation = windows.defaultDisplay.rotation
        val sx = when (currentRotation) {
            Surface.ROTATION_90 -> ay
            Surface.ROTATION_180 -> ax
            Surface.ROTATION_270 -> -ay
            else -> -ax
        }
        if (rotation != currentRotation) {
            hasBase = false
            rotation = currentRotation
        }
        val sz = -az
        if (!hasBase) {
            baseX = sx
            baseZ = sz
            hasBase = true
        }
        baseX += (sx - baseX) * 0.008
        baseZ += (sz - baseZ) * 0.008
        tilt = Vec(((sx - baseX) * 3).coerceIn(-1.0, 1.0), ((baseZ - sz) * 3).coerceIn(-1.0, 1.0))
    }

    /** 摇晃：去掉重力后的加速度，能量累积超过阈值 */
    private fun handleAcceleration(x: Double, y: Double, z: Double) {
        val mag = sqrt(x * x + y * y + z * z)
        shakeEnergy = shakeEnergy * 0.85 + (if (mag > 1.1) mag else 0.0)
        val now = SystemClock.elapsedRealtime() / 1000.0
        if (shakeEnergy > 5 && now - lastShake > 2) {
            lastShake = now
            shakeEnergy = 0.0
            onShake?.invoke()
        }
    }

    private companion object {
        val G = SensorManager.GRAVITY_EARTH.toDouble()
    }
}
