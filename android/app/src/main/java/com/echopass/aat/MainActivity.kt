package com.echopass.aat

import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import android.util.Base64
import android.view.inputmethod.EditorInfo
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isVisible
import com.echopass.aat.aat.AATTokenBuilder
import com.echopass.aat.audio.GGWaveBridge
import com.echopass.aat.audio.TokenPlayer
import com.echopass.aat.databinding.ActivityMainBinding
import com.echopass.aat.databinding.DialogProvisionBinding
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var deviceRepository: DeviceRepository
    private lateinit var currentProfile: DeviceProfile
    private lateinit var tokenBuilder: AATTokenBuilder
    private lateinit var tokenPlayer: TokenPlayer
    private lateinit var audioManager: AudioManager
    private val uiHandler = Handler(Looper.getMainLooper())
    private var progressRunnable: Runnable? = null
    private var playbackDurationMs: Long = 0L
    private var playbackStartMs: Long = 0L
    private var playbackEnvelope: List<Float> = emptyList()
    private var hideIndicatorsRunnable: Runnable? = null
    private var vibrator: Vibrator? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        deviceRepository = DeviceRepository(this)
        currentProfile = deviceRepository.getActiveProfile()
        tokenBuilder = AATTokenBuilder(currentProfile)
        tokenPlayer = TokenPlayer(SAMPLE_RATE)
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val manager = getSystemService(VibratorManager::class.java)
            manager?.defaultVibrator
        } else {
            @Suppress("DEPRECATION")
            getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
        }

        updateProfileUi(currentProfile)

        binding.statusText.text = getString(R.string.challenge_hint)

        binding.playbackProgress.isVisible = false
        binding.outputLevelIndicator.isVisible = false
        binding.volumeWarning.isVisible = false
        binding.playbackProgressLabel.text = getString(R.string.playback_progress_idle)
        binding.outputLevelLabel.text = getString(R.string.output_level_idle)

        // ✅ Настраиваем слайдер здесь (перенос из XML)
        binding.volumeSlider.valueFrom = 20f
        binding.volumeSlider.valueTo = 100f
        binding.volumeSlider.stepSize = 5f
        binding.volumeSlider.value = 75f
        binding.volumeLabel.text = "Громкость сигнала: 75%"

        // Слушатель изменений
        binding.volumeSlider.addOnChangeListener { _, value, _ ->
            binding.volumeLabel.text = "Громкость сигнала: ${value.roundToInt()}%"
        }

        binding.playButton.setOnClickListener { playToken() }
        binding.manageProfileButton.setOnClickListener { showProvisioningDialog() }
        binding.challengeEditText.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO) {
                playToken()
                true
            } else {
                false
            }
        }
    }


    private fun playToken() {
        val challengeInput = binding.challengeEditText.text?.toString().orEmpty()
        val challenge = ChallengeParser.parse(challengeInput)
        if (challenge == null) {
            binding.challengeInputLayout.error = "Введите challenge (десятичный или HEX)"
            return
        }
        binding.challengeInputLayout.error = null

        if (!ensureVolumeOrWarn()) {
            stopPlaybackIndicators(false)
            binding.statusText.text = getString(R.string.warning_volume_muted_status)
            return
        }

        stopPlaybackIndicators(false)

        binding.statusText.text = "Формируем токен..."
        val token = tokenBuilder.buildToken(challenge)
        val tokenB64 = Base64.encodeToString(token, Base64.NO_WRAP)
        binding.lastToken.text = getString(R.string.last_token_label) + "\n" + tokenB64

        try {
            val ggwaveVolume = binding.volumeSlider.value.roundToInt().coerceIn(20, 100)
            val samples = GGWaveBridge.encodeToken(
                token,
                SAMPLE_RATE,
                GGWaveBridge.PROTOCOL_AUDIBLE_FAST,
                ggwaveVolume,
            )
            if (samples.isEmpty()) {
                binding.statusText.text = "Не удалось сформировать аудиосигнал"
                stopPlaybackIndicators(false)
                return
            }
            val gain = (binding.volumeSlider.value / 100f).coerceIn(0.2f, 1.0f)
            val durationMs = samples.size.toLong() * 1000L / SAMPLE_RATE
            val envelope = computeEnvelope(samples)
            startPlaybackIndicators(durationMs, envelope)
            binding.statusText.text = getString(R.string.playback_running_status)
            vibrateDevice(35)
            tokenPlayer.play(samples, gain) {
                uiHandler.post {
                    stopPlaybackIndicators(true)
                    binding.statusText.text = getString(R.string.playback_done_status)
                    vibrateDevice(60)
                }
            }
        } catch (t: Throwable) {
            stopPlaybackIndicators(false)
            binding.statusText.text = "Ошибка: ${t.message}"
            Snackbar.make(binding.root, "Ошибка: ${t.message}", Snackbar.LENGTH_LONG).show()
        }
    }

    private fun showProvisioningDialog() {
        val dialogBinding = DialogProvisionBinding.inflate(layoutInflater)
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.profile_dialog_title)
            .setView(dialogBinding.root)
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.profile_dialog_save, null)
            .create()

        dialog.setOnShowListener {
            val positiveButton = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            positiveButton.setOnClickListener {
                val rawCode = dialogBinding.provisionCodeEdit.text?.toString().orEmpty()
                val profile = ProvisioningParser.parse(rawCode)
                if (profile == null) {
                    dialogBinding.provisionCodeLayout.error = getString(R.string.profile_dialog_error)
                    return@setOnClickListener
                }
                dialogBinding.provisionCodeLayout.error = null
                applyProfile(profile)
                dialog.dismiss()
            }
        }

        dialog.show()
    }

    private fun applyProfile(profile: DeviceProfile) {
        currentProfile = profile
        tokenBuilder = AATTokenBuilder(profile)
        val seedB64 = Base64.encodeToString(profile.seed, Base64.NO_WRAP)
        deviceRepository.saveProfile(profile, seedB64)
        updateProfileUi(profile)
        binding.statusText.text = getString(R.string.challenge_hint)
        Snackbar.make(
            binding.root,
            getString(
                R.string.profile_updated,
                profile.displayName ?: profile.userId,
            ),
            Snackbar.LENGTH_LONG,
        ).show()
    }

    private fun updateProfileUi(profile: DeviceProfile) {
        val label = profile.displayName ?: profile.userId
        binding.profileTitle.text = getString(R.string.profile_active, label)
        binding.profileDetails.text = getString(
            R.string.profile_scope,
            profile.userId,
            profile.kid.toLong(),
            profile.scopeId.toLong(),
        )
    }

    private fun ensureVolumeOrWarn(): Boolean {
        val stream = AudioManager.STREAM_MUSIC
        val maxVolume = audioManager.getStreamMaxVolume(stream)
        val currentVolume = audioManager.getStreamVolume(stream)
        val muted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            audioManager.isStreamMute(stream)
        } else {
            currentVolume == 0
        }

        if (!muted && currentVolume > 0) {
            binding.volumeWarning.isVisible = false
            return true
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            audioManager.adjustStreamVolume(stream, AudioManager.ADJUST_UNMUTE, AudioManager.FLAG_SHOW_UI)
        }
        audioManager.adjustStreamVolume(stream, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI)

        val updatedVolume = audioManager.getStreamVolume(stream)
        val stillMuted = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            audioManager.isStreamMute(stream)
        } else {
            updatedVolume == 0
        }

        if (stillMuted || updatedVolume == 0) {
            binding.volumeWarning.isVisible = true
            binding.volumeWarning.text = getString(R.string.warning_volume_muted_status)
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.warning_volume_muted_title)
                .setMessage(R.string.warning_volume_muted_message)
                .setPositiveButton(R.string.warning_volume_muted_action) { _, _ ->
                    audioManager.adjustStreamVolume(stream, AudioManager.ADJUST_RAISE, AudioManager.FLAG_SHOW_UI)
                }
                .setNegativeButton(android.R.string.cancel, null)
                .show()
            return false
        }

        binding.volumeWarning.isVisible = true
        binding.volumeWarning.text = getString(R.string.warning_volume_adjusted, updatedVolume, maxVolume)
        return true
    }

    private fun startPlaybackIndicators(durationMs: Long, envelope: List<Float>) {
        playbackDurationMs = durationMs.coerceAtLeast(1L)
        playbackStartMs = SystemClock.uptimeMillis()
        playbackEnvelope = if (envelope.isEmpty()) listOf(0f) else envelope

        progressRunnable?.let { uiHandler.removeCallbacks(it) }
        hideIndicatorsRunnable?.let { uiHandler.removeCallbacks(it) }
        hideIndicatorsRunnable = null
        binding.playbackProgress.isVisible = true
        binding.outputLevelIndicator.isVisible = true
        binding.playbackProgress.setProgressCompat(0, false)
        binding.playbackProgressLabel.text = getString(R.string.playback_progress_label, 0)
        binding.outputLevelIndicator.setProgressCompat(0, false)
        binding.outputLevelLabel.text = getString(R.string.output_level_label, 0)

        val update = object : Runnable {
            override fun run() {
                val elapsed = SystemClock.uptimeMillis() - playbackStartMs
                val progress = (elapsed.toFloat() / playbackDurationMs).coerceIn(0f, 1f)
                val percent = (progress * 100f).roundToInt().coerceIn(0, 100)
                binding.playbackProgress.setProgressCompat(percent, true)
                binding.playbackProgressLabel.text = getString(R.string.playback_progress_label, percent)

                val size = playbackEnvelope.size
                if (size > 0) {
                    val index = if (size == 1) 0 else min(size - 1, (progress * (size - 1)).roundToInt())
                    val levelPercent = (playbackEnvelope[index].coerceIn(0f, 1f) * 100f).roundToInt().coerceIn(0, 100)
                    binding.outputLevelIndicator.setProgressCompat(levelPercent, true)
                    binding.outputLevelLabel.text = getString(R.string.output_level_label, levelPercent)
                }

                if (progress < 1f) {
                    progressRunnable = this
                    uiHandler.postDelayed(this, 50)
                }
            }
        }

        progressRunnable = update
        uiHandler.post(update)
    }

    private fun stopPlaybackIndicators(completed: Boolean) {
        progressRunnable?.let { uiHandler.removeCallbacks(it) }
        progressRunnable = null
        hideIndicatorsRunnable?.let { uiHandler.removeCallbacks(it) }
        hideIndicatorsRunnable = null
        if (completed) {
            binding.playbackProgress.setProgressCompat(100, true)
            binding.playbackProgressLabel.text = getString(R.string.playback_progress_done)
            val hideTask = Runnable {
                binding.playbackProgress.isVisible = false
                binding.outputLevelIndicator.isVisible = false
                binding.outputLevelIndicator.setProgressCompat(0, false)
                binding.outputLevelLabel.text = getString(R.string.output_level_idle)
                hideIndicatorsRunnable = null
            }
            hideIndicatorsRunnable = hideTask
            uiHandler.postDelayed(hideTask, 600)
        } else {
            binding.playbackProgress.isVisible = false
            binding.outputLevelIndicator.isVisible = false
            binding.playbackProgress.setProgressCompat(0, false)
            binding.playbackProgressLabel.text = getString(R.string.playback_progress_idle)
            binding.outputLevelIndicator.setProgressCompat(0, false)
            binding.outputLevelLabel.text = getString(R.string.output_level_idle)
        }
    }

    private fun computeEnvelope(samples: ShortArray): List<Float> {
        if (samples.isEmpty()) return listOf(0f)
        val window = (SAMPLE_RATE / 60).coerceAtLeast(1)
        val result = mutableListOf<Float>()
        var index = 0
        while (index < samples.size) {
            val end = min(index + window, samples.size)
            var sum = 0.0
            for (i in index until end) {
                val value = samples[i].toDouble()
                sum += value * value
            }
            val mean = sum / (end - index)
            val rms = sqrt(mean) / Short.MAX_VALUE
            result.add(rms.toFloat().coerceIn(0f, 1f))
            index = end
        }
        return result
    }

    private fun vibrateDevice(duration: Long, amplitude: Int = VibrationEffect.DEFAULT_AMPLITUDE) {
        val vib = vibrator ?: return
        if (!vib.hasVibrator()) return
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vib.vibrate(VibrationEffect.createOneShot(duration, amplitude))
            } else {
                @Suppress("DEPRECATION")
                vib.vibrate(duration)
            }
        } catch (_: SecurityException) {
            // Игнорируем отсутствующие разрешения вибрации
        }
    }

    override fun onDestroy() {
        progressRunnable?.let { uiHandler.removeCallbacks(it) }
        progressRunnable = null
        hideIndicatorsRunnable?.let { uiHandler.removeCallbacks(it) }
        hideIndicatorsRunnable = null
        super.onDestroy()
    }

    companion object {
        private const val SAMPLE_RATE = 48_000
    }
}
