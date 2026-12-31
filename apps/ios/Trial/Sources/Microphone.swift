import AVFoundation

/// Mono sound as 16-bit little-endian numbers, on a thread of its own, until it is stopped.
@MainActor
protocol Microphone: AnyObject {
    /// False when the person does not allow it.
    func allowed() async -> Bool
    func start(onSound: @escaping @Sendable (_ pcm: Data, _ rate: Int) -> Void, onLost: @escaping @MainActor () -> Void) throws
    func stop()
}

/// The phone's own, also with the screen locked. From apps/desktop/src-tauri/keeper-mobile-audio (KG-13).
/// iOS gives no app another app's sound: a call is only heard through the speaker.
@MainActor
final class PhoneMicrophone: Microphone {
    private struct None: Error {}
    private let engine = AVAudioEngine()
    private var onSound: (@Sendable (Data, Int) -> Void)?
    private var onLost: (@MainActor () -> Void)?
    private var watching: [NSObjectProtocol] = []

    func allowed() async -> Bool { await AVAudioApplication.requestRecordPermission() }

    func start(onSound: @escaping @Sendable (Data, Int) -> Void, onLost: @escaping @MainActor () -> Void) throws {
        (self.onSound, self.onLost) = (onSound, onLost)
        let session = AVAudioSession.sharedInstance()
        // What plays goes on playing: a meeting's own sound is not stopped by us.
        try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker])
        do { try open() } catch {
            stop()
            throw error
        }
        let center = NotificationCenter.default
        watching = [
            // A phone call or Siri takes the microphone and gives it back.
            center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
                let ended = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.ended.rawValue
                if ended { MainActor.assumeIsolated { self?.again() } }
            },
            // A headset in or out changes what comes from it.
            center.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.again() }
            },
        ]
    }

    private func open() throws {
        try AVAudioSession.sharedInstance().setActive(true)
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let onSound else { throw None() }
        let rate = Int(format.sampleRate.rounded())
        input.removeTap(onBus: 0)
        input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(rate / 10), format: format, block: Self.tap(rate, onSound))
        engine.prepare()
        try engine.start()
    }

    /// Runs on the sound's own thread, so it is made away from the main actor.
    private nonisolated static func tap(_ rate: Int, _ onSound: @escaping @Sendable (Data, Int) -> Void) -> AVAudioNodeTapBlock {
        { buffer, _ in
            guard let sound = buffer.floatChannelData else { return }
            let channels = Int(buffer.format.channelCount)
            var pcm = Data(capacity: Int(buffer.frameLength) * 2)
            for frame in 0 ..< Int(buffer.frameLength) {
                var sum: Float = 0
                for channel in 0 ..< channels { sum += sound[channel][frame] }
                let number = UInt16(bitPattern: Int16(max(-1, min(1, sum / Float(channels))) * 32767))
                pcm.append(UInt8(number & 0xFF))
                pcm.append(UInt8(number >> 8))
            }
            onSound(pcm, rate)
        }
    }

    private func again() {
        guard onSound != nil else { return }
        if engine.isRunning { engine.stop() }
        do { try open() } catch { onLost?() }
    }

    func stop() {
        watching.forEach(NotificationCenter.default.removeObserver)
        (watching, onSound, onLost) = ([], nil, nil)
        engine.inputNode.removeTap(onBus: 0)
        if engine.isRunning { engine.stop() }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// A tone, for the sample: nothing in the room is heard.
@MainActor
final class SampleMicrophone: Microphone {
    private var playing: Task<Void, Never>?

    func allowed() async -> Bool { true }

    func start(onSound: @escaping @Sendable (Data, Int) -> Void, onLost _: @escaping @MainActor () -> Void) throws {
        var quarter = Data()
        for i in 0 ..< 4000 {
            let number = UInt16(bitPattern: Int16(sin(Double(i) * 440 * 2 * .pi / 16000) * 9000))
            quarter.append(contentsOf: [UInt8(number & 0xFF), UInt8(number >> 8)])
        }
        let sound = quarter
        playing = Task.detached {
            while !Task.isCancelled {
                onSound(sound, 16000)
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    func stop() { playing?.cancel() }
}
