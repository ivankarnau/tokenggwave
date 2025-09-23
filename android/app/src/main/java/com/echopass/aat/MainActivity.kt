package com.echopass.aat

import android.animation.AnimatorSet
import android.animation.ObjectAnimator
import android.media.AudioManager
import android.os.Bundle
import android.view.View
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.isGone
import androidx.core.view.isVisible
import androidx.lifecycle.lifecycleScope
import com.echopass.aat.aat.AATTokenBuilder
import com.echopass.aat.audio.GGWaveBridge
import com.echopass.aat.audio.TokenPlayer
import com.echopass.aat.databinding.ActivityMainBinding
import com.echopass.aat.databinding.DialogProvisionBinding
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.snackbar.Snackbar
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : AppCompatActivity() {
    private lateinit var binding: ActivityMainBinding
    private lateinit var deviceRepository: DeviceRepository
    private lateinit var currentProfile: DeviceProfile
    private lateinit var tokenBuilder: AATTokenBuilder
    private lateinit var tokenPlayer: TokenPlayer

    private val audioManager by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
    private var waveAnimator: AnimatorSet? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        binding = ActivityMainBinding.inflate(layoutInflater)
        setContentView(binding.root)

        deviceRepository = DeviceRepository(this)
        currentProfile = deviceRepository.getActiveProfile()
        tokenBuilder = AATTokenBuilder(currentProfile)
        tokenPlayer = TokenPlayer(SAMPLE_RATE)

        updateProfileUi(currentProfile)
        binding.statusText.text = getString(R.string.status_idle)

        binding.authorizeButton.setOnClickListener { launchAuthorizationFlow() }
        binding.manageProfileButton.setOnClickListener { showProvisioningDialog() }
    }

    override fun onDestroy() {
        super.onDestroy()
        waveAnimator?.cancel()
    }

    private fun launchAuthorizationFlow() {
        binding.volumeWarning.isGone = true
        if (audioManager.getStreamVolume(AudioManager.STREAM_MUSIC) == 0) {
            binding.volumeWarning.isVisible = true
            Snackbar.make(binding.root, R.string.warning_volume, Snackbar.LENGTH_LONG).show()
            return
        }

        binding.authorizeButton.isEnabled = false
        binding.progressIndicator.isVisible = true
        binding.statusText.text = getString(R.string.status_preparing)
        setWaveAnimationActive(true)

        lifecycleScope.launch {
            try {
                val tokenBytes = withContext(Dispatchers.Default) { tokenBuilder.buildToken() }
                val waveform = withContext(Dispatchers.Default) {
                    GGWaveBridge.encodeToken(
                        tokenBytes,
                        SAMPLE_RATE,
                        GGWaveBridge.PROTOCOL_AUDIBLE_FAST,
                        85,
                    )
                }

                if (waveform.isEmpty()) {
                    throw IllegalStateException(getString(R.string.status_error))
                }

                binding.statusText.text = getString(R.string.status_playing)
                tokenPlayer.play(waveform, 0.9f)

                binding.statusText.postDelayed({
                    binding.statusText.text = getString(R.string.status_success)
                }, 2400)
            } catch (t: Throwable) {
                showError(t.message ?: getString(R.string.status_error))
            } finally {
                binding.progressIndicator.isGone = true
                binding.authorizeButton.isEnabled = true
                setWaveAnimationActive(false)
            }
        }
    }

    private fun showError(message: String) {
        binding.progressIndicator.isGone = true
        binding.authorizeButton.isEnabled = true
        binding.statusText.text = message
        setWaveAnimationActive(false)
        Snackbar.make(binding.root, message, Snackbar.LENGTH_LONG).show()
    }

    private fun setWaveAnimationActive(active: Boolean) {
        val illustration = binding.waveIllustration
        if (active) {
            if (waveAnimator == null) {
                val scaleX = ObjectAnimator.ofFloat(illustration, View.SCALE_X, 1f, 1.08f, 1f)
                val scaleY = ObjectAnimator.ofFloat(illustration, View.SCALE_Y, 1f, 1.08f, 1f)
                val alpha = ObjectAnimator.ofFloat(illustration, View.ALPHA, 0.8f, 1f, 0.8f)
                listOf(scaleX, scaleY, alpha).forEach {
                    it.duration = 1600
                    it.repeatCount = ObjectAnimator.INFINITE
                    it.repeatMode = ObjectAnimator.RESTART
                }
                waveAnimator = AnimatorSet().apply { playTogether(scaleX, scaleY, alpha) }
            }
            if (waveAnimator?.isStarted != true) {
                waveAnimator?.start()
            }
        } else {
            waveAnimator?.cancel()
            illustration.scaleX = 1f
            illustration.scaleY = 1f
            illustration.alpha = 0.9f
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
        val seedB64 = android.util.Base64.encodeToString(profile.seed, android.util.Base64.NO_WRAP)
        deviceRepository.saveProfile(profile, seedB64)
        updateProfileUi(profile)
        binding.statusText.text = getString(R.string.status_idle)
        Snackbar.make(
            binding.root,
            getString(R.string.profile_updated, profile.displayName ?: profile.userId),
            Snackbar.LENGTH_LONG,
        ).show()
    }

    private fun updateProfileUi(profile: DeviceProfile) {
        val label = profile.displayName ?: profile.userId
        binding.profileTitle.text = label
        binding.profileDetails.text = getString(R.string.profile_overview_secondary, label)
    }

    companion object {
        private const val SAMPLE_RATE = 48_000
    }
}
