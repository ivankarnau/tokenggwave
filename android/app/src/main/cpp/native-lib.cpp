#include <jni.h>
#include <vector>
#include <cstdint>
#include <algorithm>
#include "ggwave/ggwave.h"

extern "C"
JNIEXPORT jshortArray JNICALL
Java_com_echopass_aat_audio_GGWaveBridge_encodeToken(
        JNIEnv *env,
        jclass,
        jbyteArray tokenArray,
        jint sampleRate,
        jint protocolId,
        jint volume) {
    const jsize tokenLength = env->GetArrayLength(tokenArray);
    if (tokenLength <= 0) {
        return env->NewShortArray(0);
    }

    std::vector<uint8_t> token(static_cast<size_t>(tokenLength));
    env->GetByteArrayRegion(tokenArray, 0, tokenLength, reinterpret_cast<jbyte *>(token.data()));

    ggwave_Parameters params = ggwave_getDefaultParameters();
    params.payloadLength = tokenLength;
    params.sampleRateInp = static_cast<float>(sampleRate);
    params.sampleRateOut = static_cast<float>(sampleRate);
    params.sampleRate = static_cast<float>(sampleRate);
    params.sampleFormatOut = GGWAVE_SAMPLE_FORMAT_I16;
    params.operatingMode = GGWAVE_OPERATING_MODE_TX;

    ggwave_Instance instance = ggwave_init(params);
    if (instance < 0) {
        return env->NewShortArray(0);
    }

    const int estimatedSize = ggwave_encode(
            instance,
            token.data(),
            static_cast<int>(token.size()),
            static_cast<ggwave_ProtocolId>(protocolId),
            volume,
            nullptr,
            1);

    if (estimatedSize <= 0) {
        ggwave_free(instance);
        return env->NewShortArray(0);
    }

    std::vector<int16_t> waveform(static_cast<size_t>(estimatedSize) / sizeof(int16_t));
    const int generated = ggwave_encode(
            instance,
            token.data(),
            static_cast<int>(token.size()),
            static_cast<ggwave_ProtocolId>(protocolId),
            volume,
            waveform.data(),
            0);

    ggwave_free(instance);

    if (generated <= 0) {
        return env->NewShortArray(0);
    }

    const int sampleCount = generated / static_cast<int>(sizeof(int16_t));
    jshortArray result = env->NewShortArray(sampleCount);
    if (!result) {
        return env->NewShortArray(0);
    }

    env->SetShortArrayRegion(result, 0, sampleCount, reinterpret_cast<const jshort *>(waveform.data()));
    return result;
}

extern "C"
JNIEXPORT jbyteArray JNICALL
Java_com_echopass_aat_audio_GGWaveBridge_decodeMessage(
        JNIEnv *env,
        jclass,
        jshortArray samplesArray,
        jint sampleRate,
        jint protocolId) {
    const jsize sampleCount = env->GetArrayLength(samplesArray);
    if (sampleCount <= 0) {
        return env->NewByteArray(0);
    }

    std::vector<int16_t> samples(static_cast<size_t>(sampleCount));
    env->GetShortArrayRegion(samplesArray, 0, sampleCount, samples.data());

    for (int id = 0; id < GGWAVE_PROTOCOL_COUNT; ++id) {
        ggwave_rxToggleProtocol(static_cast<ggwave_ProtocolId>(id), id == protocolId ? 1 : 0);
    }

    ggwave_Parameters params = ggwave_getDefaultParameters();
    params.payloadLength = 0;
    params.sampleRateInp = static_cast<float>(sampleRate);
    params.sampleRateOut = static_cast<float>(sampleRate);
    params.sampleRate = static_cast<float>(sampleRate);
    params.sampleFormatInp = GGWAVE_SAMPLE_FORMAT_I16;
    params.sampleFormatOut = GGWAVE_SAMPLE_FORMAT_I16;
    params.operatingMode = GGWAVE_OPERATING_MODE_RX;

    ggwave_Instance instance = ggwave_init(params);
    if (instance < 0) {
        return env->NewByteArray(0);
    }

    std::vector<uint8_t> payload(GGWave::kMaxDataSize);
    int decodedBytes = 0;
    const int bytesPerSample = static_cast<int>(sizeof(int16_t));
    const int frameSizeBytes = params.samplesPerFrame * bytesPerSample;
    const int totalBytes = sampleCount * bytesPerSample;

    for (int offset = 0; offset < totalBytes; offset += frameSizeBytes) {
        const int chunkBytes = std::min(frameSizeBytes, totalBytes - offset);
        const int result = ggwave_decode(
                instance,
                samples.data() + offset / bytesPerSample,
                chunkBytes,
                payload.data());
        if (result > 0) {
            decodedBytes = result;
            break;
        }
    }

    ggwave_free(instance);

    if (decodedBytes <= 0) {
        return env->NewByteArray(0);
    }

    jbyteArray output = env->NewByteArray(decodedBytes);
    if (!output) {
        return env->NewByteArray(0);
    }
    env->SetByteArrayRegion(output, 0, decodedBytes, reinterpret_cast<const jbyte *>(payload.data()));
    return output;
}
