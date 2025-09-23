package com.echopass.aat

import android.content.Context
import android.util.Base64
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class DeviceRepository(context: Context) {
    private val masterKey = MasterKey.Builder(context)
        .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
        .build()

    private val securePrefs = EncryptedSharedPreferences.create(
        context,
        PREFS_NAME,
        masterKey,
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    private val legacyPrefs = context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE)

    private val secretKey: SecretKey = run {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val entry = keyStore.getEntry(masterKey.keyAlias, null) as KeyStore.SecretKeyEntry
        entry.secretKey
    }

    init {
        migrateLegacyProfile()
    }

    fun getActiveProfile(): DeviceProfile? {
        val userId = securePrefs.getString(KEY_USER_ID, null) ?: return null
        val kid = securePrefs.getLong(KEY_KID, -1L)
        val scopeId = securePrefs.getLong(KEY_SCOPE_ID, -1L)
        val scopeType = securePrefs.getInt(KEY_SCOPE_TYPE, -1)
        val seedBlob = securePrefs.getString(KEY_SEED, null) ?: return null

        if (kid < 0 || scopeId < 0 || scopeType < 0) {
            return null
        }

        val seed = decryptSeed(seedBlob) ?: return null

        return DeviceProfile(
            userId = userId,
            displayName = securePrefs.getString(KEY_DISPLAY_NAME, null),
            kid = kid.toUInt(),
            scopeId = scopeId.toUInt(),
            scopeType = scopeType.toUByte(),
            seed = seed,
        )
    }

    fun saveProfile(profile: DeviceProfile) {
        val encryptedSeed = encryptSeed(profile.seed)
        securePrefs.edit()
            .putString(KEY_USER_ID, profile.userId)
            .putString(KEY_DISPLAY_NAME, profile.displayName)
            .putLong(KEY_KID, profile.kid.toLong())
            .putLong(KEY_SCOPE_ID, profile.scopeId.toLong())
            .putInt(KEY_SCOPE_TYPE, profile.scopeType.toInt())
            .putString(KEY_SEED, encryptedSeed)
            .apply()
    }

    private fun migrateLegacyProfile() {
        if (!legacyPrefs.contains(KEY_USER_ID)) {
            legacyPrefs.edit().clear().apply()
            return
        }

        val userId = legacyPrefs.getString(KEY_USER_ID, null)
        val displayName = legacyPrefs.getString(KEY_DISPLAY_NAME, null)
        val kid = legacyPrefs.getLong(KEY_KID, -1L)
        val scopeId = legacyPrefs.getLong(KEY_SCOPE_ID, -1L)
        val scopeType = legacyPrefs.getInt(KEY_SCOPE_TYPE, -1)
        val seedB64 = legacyPrefs.getString(KEY_SEED, null)

        if (userId != null && seedB64 != null && kid >= 0 && scopeId >= 0 && scopeType >= 0) {
            val seed = runCatching { Base64.decode(seedB64, Base64.DEFAULT) }.getOrNull()
            if (seed != null) {
                val profile = DeviceProfile(
                    userId = userId,
                    displayName = displayName,
                    kid = kid.toUInt(),
                    scopeId = scopeId.toUInt(),
                    scopeType = scopeType.toUByte(),
                    seed = seed,
                )
                saveProfile(profile)
            }
        }

        legacyPrefs.edit().clear().apply()
    }

    private fun encryptSeed(seed: ByteArray): String {
        val cipher = Cipher.getInstance(AES_MODE)
        cipher.init(Cipher.ENCRYPT_MODE, secretKey)
        val cipherOutput = cipher.doFinal(seed)
        val tagStart = cipherOutput.size - GCM_TAG_LENGTH
        val ciphertext = cipherOutput.copyOfRange(0, tagStart)
        val tag = cipherOutput.copyOfRange(tagStart, cipherOutput.size)
        val iv = cipher.iv
        val payload = ByteArray(iv.size + ciphertext.size + tag.size)
        System.arraycopy(iv, 0, payload, 0, iv.size)
        System.arraycopy(ciphertext, 0, payload, iv.size, ciphertext.size)
        System.arraycopy(tag, 0, payload, iv.size + ciphertext.size, tag.size)
        return Base64.encodeToString(payload, Base64.NO_WRAP)
    }

    private fun decryptSeed(blob: String): ByteArray? {
        return runCatching {
            val payload = Base64.decode(blob, Base64.DEFAULT)
            if (payload.size <= IV_LENGTH + GCM_TAG_LENGTH) {
                return null
            }
            val iv = payload.copyOfRange(0, IV_LENGTH)
            val cipherTextLength = payload.size - IV_LENGTH - GCM_TAG_LENGTH
            if (cipherTextLength <= 0) {
                return null
            }
            val ciphertext = payload.copyOfRange(IV_LENGTH, IV_LENGTH + cipherTextLength)
            val tag = payload.copyOfRange(IV_LENGTH + cipherTextLength, payload.size)
            val cipher = Cipher.getInstance(AES_MODE)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(GCM_TAG_LENGTH * 8, iv))
            val cipherInput = ByteArray(ciphertext.size + tag.size)
            System.arraycopy(ciphertext, 0, cipherInput, 0, ciphertext.size)
            System.arraycopy(tag, 0, cipherInput, ciphertext.size, tag.size)
            cipher.doFinal(cipherInput)
        }.getOrNull()
    }

    companion object {
        private const val PREFS_NAME = "aat_device_secure"
        private const val LEGACY_PREFS_NAME = "aat_device"
        private const val KEY_USER_ID = "user_id"
        private const val KEY_DISPLAY_NAME = "display_name"
        private const val KEY_KID = "kid"
        private const val KEY_SCOPE_ID = "scope_id"
        private const val KEY_SCOPE_TYPE = "scope_type"
        private const val KEY_SEED = "seed_blob"
        private const val AES_MODE = "AES/GCM/NoPadding"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
        private const val IV_LENGTH = 12
        private const val GCM_TAG_LENGTH = 16
    }
}
