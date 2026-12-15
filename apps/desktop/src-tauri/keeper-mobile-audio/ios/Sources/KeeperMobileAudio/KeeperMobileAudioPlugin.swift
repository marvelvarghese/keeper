// keeper-meetings KG-13: the microphone on iOS, recorded natively so the
// recording goes on with the screen locked.
//
// The app's Info.plist (src-tauri/Info.ios.plist) carries the `audio`
// UIBackgroundModes entry and NSMicrophoneUsageDescription; with an active
// .playAndRecord session and a running AVAudioEngine, iOS keeps the app
// running while it records. iOS gives no app another app's audio, so this is
// the microphone only (in-person meetings; a call on the phone is heard
// through the speaker at best).
//
// The input node's tap delivers Float32 at the hardware rate (usually
// 48 kHz). Each buffer is mixed to mono, converted to PCM16LE, base64'd and
// sent through the channel Rust created (`{kind: "pcm", data, rate}`); Rust
// resamples to 16 kHz (keeper-audio capture/push.rs). A phone call or Siri
// interrupts the session: `{kind: "interrupted"}`, then, when iOS gives it
// back, the engine restarts and `{kind: "resumed"}`. A route change (headset
// plugged in) restarts the engine with the new format.

import AVFoundation
import Tauri
import UIKit
import WebKit

class StartArgs: Decodable {
  let channel: Channel
  var sampleRate: Double?
}

enum RecorderError: LocalizedError {
  case busy
  case noInput
  var errorDescription: String? {
    switch self {
    case .busy: return "a recording is already running"
    case .noInput: return "no microphone"
    }
  }
}

class KeeperMobileAudioPlugin: Plugin {
  private let engine = AVAudioEngine()
  private var channel: Channel?
  private var running = false
  private let lock = NSLock()
  private var observers: [NSObjectProtocol] = []

  @objc public func start(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(StartArgs.self)
    requestPermission { granted in
      guard granted else {
        invoke.reject("microphone permission denied")
        return
      }
      do {
        let rate = try self.begin(args.channel)
        let answer: JsonObject = ["sampleRate": rate]
        invoke.resolve(answer)
      } catch {
        self.end()
        invoke.reject("microphone: \(error.localizedDescription)")
      }
    }
  }

  @objc public func stop(_ invoke: Invoke) throws {
    end()
    invoke.resolve()
  }

  private func requestPermission(_ done: @escaping (Bool) -> Void) {
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission { granted in done(granted) }
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission { granted in done(granted) }
    }
  }

  private func begin(_ channel: Channel) throws -> Double {
    lock.lock()
    defer { lock.unlock() }
    if running { throw RecorderError.busy }

    let session = AVAudioSession.sharedInstance()
    // .playAndRecord keeps other audio (and the app's own) playable;
    // .mixWithOthers so a meeting app's audio is not stopped by us.
    try session.setCategory(
      .playAndRecord, mode: .default,
      options: [.mixWithOthers, .allowBluetooth, .defaultToSpeaker])
    try session.setActive(true)

    self.channel = channel
    let rate = try startEngine()
    running = true
    observe()
    return rate
  }

  /// Install the tap in the input's current format and start the engine.
  private func startEngine() throws -> Double {
    let input = engine.inputNode
    let format = input.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { throw RecorderError.noInput }
    let rate = format.sampleRate
    input.removeTap(onBus: 0)
    // ~100 ms per buffer (iOS may deliver other sizes).
    input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(rate / 10), format: format) {
      [weak self] buffer, _ in
      self?.send(buffer, rate: rate)
    }
    engine.prepare()
    try engine.start()
    return rate
  }

  private func end() {
    lock.lock()
    defer { lock.unlock() }
    for o in observers { NotificationCenter.default.removeObserver(o) }
    observers = []
    engine.inputNode.removeTap(onBus: 0)
    if engine.isRunning { engine.stop() }
    if running {
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
    running = false
    channel = nil
  }

  private func send(_ buffer: AVAudioPCMBuffer, rate: Double) {
    guard let channel = channel, let data = buffer.floatChannelData else { return }
    let frames = Int(buffer.frameLength)
    let channels = Int(buffer.format.channelCount)
    if frames == 0 || channels == 0 { return }
    var pcm = Data(count: frames * 2)
    pcm.withUnsafeMutableBytes { (raw: UnsafeMutableRawBufferPointer) in
      let out = raw.bindMemory(to: Int16.self)
      for i in 0..<frames {
        var sum: Float = 0
        for c in 0..<channels { sum += data[c][i] }
        let v = max(-1, min(1, sum / Float(channels)))
        // The browser's floatToInt16 (keeper-audio float_to_i16).
        let s = v < 0 ? v * 32768 : v * 32767
        out[i] = Int16(s.rounded()).littleEndian
      }
    }
    let message: JsonObject = [
      "kind": "pcm",
      "data": pcm.base64EncodedString(),
      "rate": Int(rate.rounded()),
    ]
    channel.send(message)
  }

  private func notify(_ kind: String, _ message: String? = nil) {
    guard let channel = channel else { return }
    var payload: JsonObject = ["kind": kind]
    if let message = message { payload["message"] = message }
    channel.send(payload)
  }

  private func observe() {
    let center = NotificationCenter.default
    observers.append(
      center.addObserver(
        forName: AVAudioSession.interruptionNotification, object: nil, queue: .main
      ) { [weak self] note in
        self?.interruption(note)
      })
    // A route change (a headset in or out) stops the engine and may change
    // the input's format: start it again on the new one.
    observers.append(
      center.addObserver(
        forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main
      ) { [weak self] _ in
        self?.restart()
      })
  }

  private func interruption(_ note: Notification) {
    guard let info = note.userInfo,
      let raw = info[AVAudioSessionInterruptionTypeKey] as? UInt,
      let type = AVAudioSession.InterruptionType(rawValue: raw)
    else { return }
    switch type {
    case .began:
      notify("interrupted")
    case .ended:
      restart()
      notify("resumed")
    @unknown default:
      break
    }
  }

  private func restart() {
    lock.lock()
    defer { lock.unlock() }
    guard running else { return }
    do {
      try AVAudioSession.sharedInstance().setActive(true)
      if engine.isRunning { engine.stop() }
      _ = try startEngine()
    } catch {
      notify("error", "the microphone did not restart: \(error.localizedDescription)")
    }
  }
}

@_cdecl("init_plugin_keeper_mobile_audio")
public func initPlugin() -> Plugin {
  return KeeperMobileAudioPlugin()
}
