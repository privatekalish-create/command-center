package com.commandcenter.mobile

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import com.google.mlkit.vision.barcode.BarcodeScanner
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Full-screen obsidian-themed CameraX + ML Kit QR code scanner activity
 * with custom viewfinder overlay, torch toggle, close button, and haptic pulse.
 */
class QrScannerActivity : AppCompatActivity() {

    companion object {
        const val EXTRA_RAW_VALUE = "raw_value"
        const val EXTRA_FORMAT = "format"
        const val EXTRA_ERROR = "error"
        const val RESULT_ERROR = Activity.RESULT_FIRST_USER + 1
    }

    private lateinit var previewView: PreviewView
    private lateinit var overlayView: ViewfinderOverlayView
    private lateinit var torchButton: TextView
    private lateinit var statusLabel: TextView
    private lateinit var cameraExecutor: ExecutorService
    private lateinit var barcodeScanner: BarcodeScanner

    private var activeCamera: Camera? = null
    private var torchEnabled = false
    private val scanHandled = AtomicBoolean(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.TRANSPARENT
        window.navigationBarColor = Color.parseColor("#090a0d")

        cameraExecutor = Executors.newSingleThreadExecutor()
        val scannerOptions = BarcodeScannerOptions.Builder()
            .setBarcodeFormats(Barcode.FORMAT_QR_CODE)
            .build()
        barcodeScanner = BarcodeScanning.getClient(scannerOptions)

        val root = buildUi()
        setContentView(root)
        startCamera()
    }

    private fun dp(value: Int): Int {
        return TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            value.toFloat(),
            resources.displayMetrics
        ).toInt()
    }

    private fun makePillBackground(fillHex: String, strokeHex: String): GradientDrawable {
        return GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(24).toFloat()
            setColor(Color.parseColor(fillHex))
            setStroke(dp(1), Color.parseColor(strokeHex))
        }
    }

    private fun buildUi(): FrameLayout {
        val root = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#090a0d"))
        }

        previewView = PreviewView(this).apply {
            implementationMode = PreviewView.ImplementationMode.COMPATIBLE
            scaleType = PreviewView.ScaleType.FILL_CENTER
        }
        root.addView(
            previewView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        overlayView = ViewfinderOverlayView(this)
        root.addView(
            overlayView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )

        val topBar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(20), dp(16), dp(20), dp(12))
        }

        val titleView = TextView(this).apply {
            text = "Scan Host QR Code"
            setTextColor(Color.parseColor("#f8fafc"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 17f)
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
        }
        topBar.addView(titleView)

        val closeButton = TextView(this).apply {
            text = "Close"
            setTextColor(Color.parseColor("#e2e8f0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            gravity = Gravity.CENTER
            background = makePillBackground("#CC11131a", "#33ffffff")
            setPadding(dp(18), dp(10), dp(18), dp(10))
            minHeight = dp(44)
            isClickable = true
            isFocusable = true
            setOnClickListener {
                setResult(Activity.RESULT_CANCELED)
                finish()
            }
        }
        topBar.addView(closeButton)

        val topParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP
        )
        root.addView(topBar, topParams)

        val bottomContainer = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(12), dp(24), dp(28))
        }

        statusLabel = TextView(this).apply {
            text = "Align the Command Center pairing QR inside the frame"
            setTextColor(Color.parseColor("#cbd5e1"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            gravity = Gravity.CENTER
            setPadding(0, 0, 0, dp(18))
        }
        bottomContainer.addView(statusLabel)

        torchButton = TextView(this).apply {
            text = "Torch Off"
            setTextColor(Color.parseColor("#f8fafc"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            gravity = Gravity.CENTER
            background = makePillBackground("#CC11131a", "#33ffffff")
            setPadding(dp(24), dp(12), dp(24), dp(12))
            minHeight = dp(48)
            minWidth = dp(148)
            isClickable = true
            isFocusable = true
            setOnClickListener { toggleTorch() }
        }
        bottomContainer.addView(torchButton)

        val bottomParams = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.BOTTOM
        )
        root.addView(bottomContainer, bottomParams)

        ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            topBar.setPadding(dp(20), bars.top + dp(12), dp(20), dp(12))
            bottomContainer.setPadding(dp(24), dp(12), dp(24), bars.bottom + dp(24))
            insets
        }

        return root
    }

    private fun toggleTorch() {
        val camera = activeCamera ?: return
        if (!camera.cameraInfo.hasFlashUnit()) {
            statusLabel.text = "Flashlight is not available on this device"
            return
        }
        torchEnabled = !torchEnabled
        camera.cameraControl.enableTorch(torchEnabled)
        torchButton.text = if (torchEnabled) "Torch On" else "Torch Off"
        torchButton.background = if (torchEnabled) {
            makePillBackground("#3338bdf8", "#8038bdf8")
        } else {
            makePillBackground("#CC11131a", "#33ffffff")
        }
    }

    private fun startCamera() {
        val cameraProviderFuture = ProcessCameraProvider.getInstance(this)
        cameraProviderFuture.addListener({
            try {
                val cameraProvider = cameraProviderFuture.get()
                val preview = Preview.Builder().build().also {
                    it.setSurfaceProvider(previewView.surfaceProvider)
                }

                val analysis = ImageAnalysis.Builder()
                    .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .build()
                    .also {
                        it.setAnalyzer(cameraExecutor) { imageProxy ->
                            processImageProxy(imageProxy)
                        }
                    }

                val cameraSelector = CameraSelector.DEFAULT_BACK_CAMERA
                cameraProvider.unbindAll()
                val camera = cameraProvider.bindToLifecycle(
                    this,
                    cameraSelector,
                    preview,
                    analysis
                )
                activeCamera = camera
                torchButton.visibility = if (camera.cameraInfo.hasFlashUnit()) View.VISIBLE else View.GONE
            } catch (ex: Exception) {
                val data = Intent().putExtra(EXTRA_ERROR, "Unable to start camera: ${ex.message}")
                setResult(RESULT_ERROR, data)
                finish()
            }
        }, ContextCompat.getMainExecutor(this))
    }

    @SuppressLint("UnsafeOptInUsageError")
    private fun processImageProxy(imageProxy: ImageProxy) {
        if (scanHandled.get()) {
            imageProxy.close()
            return
        }
        val mediaImage = imageProxy.image
        if (mediaImage == null) {
            imageProxy.close()
            return
        }

        val inputImage = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
        barcodeScanner.process(inputImage)
            .addOnSuccessListener { barcodes ->
                if (scanHandled.get()) return@addOnSuccessListener
                val qr = barcodes.firstOrNull { !it.rawValue.isNullOrBlank() } ?: return@addOnSuccessListener
                val value = qr.rawValue ?: return@addOnSuccessListener
                if (scanHandled.compareAndSet(false, true)) {
                    triggerHapticConfirmation()
                    val data = Intent()
                        .putExtra(EXTRA_RAW_VALUE, value)
                        .putExtra(EXTRA_FORMAT, "QR_CODE")
                    runOnUiThread {
                        setResult(Activity.RESULT_OK, data)
                        finish()
                    }
                }
            }
            .addOnCompleteListener {
                imageProxy.close()
            }
    }

    private fun triggerHapticConfirmation() {
        try {
            val vibrator: Vibrator? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                val manager = getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager
                manager?.defaultVibrator
            } else {
                @Suppress("DEPRECATION")
                getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
            }
            vibrator?.vibrate(VibrationEffect.createOneShot(45L, VibrationEffect.DEFAULT_AMPLITUDE))
        } catch (_: Exception) {
            // Ignore devices without vibrator hardware
        }
    }

    override fun onDestroy() {
        overlayView.stopAnimation()
        activeCamera?.cameraControl?.enableTorch(false)
        cameraExecutor.shutdown()
        barcodeScanner.close()
        super.onDestroy()
    }

    /**
     * Draws a dark translucent scrim around a centered square viewfinder cutout
     * with crisp cyan corner brackets and an animated scan line.
     */
    private class ViewfinderOverlayView(context: Context) : View(context) {

        private val scrimPaint = Paint().apply {
            color = Color.parseColor("#B3090a0d")
            style = Paint.Style.FILL
        }
        private val clearPaint = Paint().apply {
            xfermode = PorterDuffXfermode(PorterDuff.Mode.CLEAR)
            isAntiAlias = true
        }
        private val cornerPaint = Paint().apply {
            color = Color.parseColor("#38bdf8")
            style = Paint.Style.STROKE
            strokeWidth = dpF(3.5f)
            strokeCap = Paint.Cap.ROUND
            isAntiAlias = true
        }
        private val borderPaint = Paint().apply {
            color = Color.parseColor("#40f8fafc")
            style = Paint.Style.STROKE
            strokeWidth = dpF(1f)
            isAntiAlias = true
        }
        private val scanLinePaint = Paint().apply {
            color = Color.parseColor("#CC38bdf8")
            style = Paint.Style.STROKE
            strokeWidth = dpF(2f)
            isAntiAlias = true
        }

        private val frameRect = RectF()
        private var scanProgress = 0f
        private val animator: ValueAnimator = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 2200L
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            interpolator = LinearInterpolator()
            addUpdateListener {
                scanProgress = it.animatedValue as Float
                invalidate()
            }
        }

        init {
            setLayerType(LAYER_TYPE_SOFTWARE, null)
            animator.start()
        }

        private fun dpF(value: Float): Float {
            return TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                resources.displayMetrics
            )
        }

        fun stopAnimation() {
            animator.cancel()
        }

        override fun onDraw(canvas: Canvas) {
            super.onDraw(canvas)
            val w = width.toFloat()
            val h = height.toFloat()
            val boxSize = (minOf(w, h) * 0.68f).coerceAtMost(dpF(320f))
            val left = (w - boxSize) / 2f
            val top = (h - boxSize) / 2f - dpF(20f)
            val right = left + boxSize
            val bottom = top + boxSize
            val radius = dpF(20f)
            frameRect.set(left, top, right, bottom)

            // Scrim with cutout
            canvas.drawRect(0f, 0f, w, h, scrimPaint)
            canvas.drawRoundRect(frameRect, radius, radius, clearPaint)
            canvas.drawRoundRect(frameRect, radius, radius, borderPaint)

            // Animated horizontal scan line
            val lineInset = dpF(16f)
            val lineY = top + lineInset + (boxSize - lineInset * 2f) * scanProgress
            canvas.drawLine(left + lineInset, lineY, right - lineInset, lineY, scanLinePaint)

            // Corner brackets
            val arm = dpF(28f)
            // Top-left
            canvas.drawLine(left, top + arm, left, top + radius, cornerPaint)
            canvas.drawArc(left, top, left + radius * 2f, top + radius * 2f, 180f, 90f, false, cornerPaint)
            canvas.drawLine(left + radius, top, left + arm, top, cornerPaint)
            // Top-right
            canvas.drawLine(right - arm, top, right - radius, top, cornerPaint)
            canvas.drawArc(right - radius * 2f, top, right, top + radius * 2f, 270f, 90f, false, cornerPaint)
            canvas.drawLine(right, top + radius, right, top + arm, cornerPaint)
            // Bottom-left
            canvas.drawLine(left, bottom - arm, left, bottom - radius, cornerPaint)
            canvas.drawArc(left, bottom - radius * 2f, left + radius * 2f, bottom, 90f, 90f, false, cornerPaint)
            canvas.drawLine(left + radius, bottom, left + arm, bottom, cornerPaint)
            // Bottom-right
            canvas.drawLine(right - arm, bottom, right - radius, bottom, cornerPaint)
            canvas.drawArc(right - radius * 2f, bottom - radius * 2f, right, bottom, 0f, 90f, false, cornerPaint)
            canvas.drawLine(right, bottom - radius, right, bottom - arm, cornerPaint)
        }
    }
}
