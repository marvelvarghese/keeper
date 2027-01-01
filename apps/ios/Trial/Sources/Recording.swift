import KeeperDocument
import KeeperFrame
import SwiftUI

/// One recording at a time: a new meeting, what the workspace's rules say of
/// it, the microphone, and its chunks sent in the order they were said. A chunk
/// that finds no connection waits, and with it those behind it. Android's is `Recording.kt`.
@MainActor @Observable
final class Recording {
    enum Phase { case idle, starting, asked, on, sending }

    private(set) var phase = Phase.idle
    private(set) var rule: Verdict?
    private(set) var seconds = 0
    private(set) var level = 0.0
    /// There is no connection: what was said waits on the phone.
    private(set) var waiting = false
    /// Why it did not begin, or ended by itself.
    var problem: String?
    @ObservationIgnored var onStarted: (MeetingRow) -> Void = { _ in }
    @ObservationIgnored var onEnded: (MeetingRow) -> Void = { _ in }
    @ObservationIgnored private let source: Source
    @ObservationIgnored private var meeting: MeetingRow?
    @ObservationIgnored private var microphone: Microphone?
    @ObservationIgnored private var voice: Voice?
    @ObservationIgnored private var chunks: AsyncStream<Chunk>.Continuation?
    @ObservationIgnored private var sending: Task<Void, Never>?

    init(_ source: Source) { self.source = source }

    var shown: Bool { phase == .on || phase == .sending }

    func begin() {
        guard phase == .idle else { return }
        phase = .starting
        problem = nil
        let mic = source.microphone()
        Task {
            guard await mic.allowed() else {
                phase = .idle
                return problem = "Keeper needs the microphone to record. You can allow it in the phone's Settings."
            }
            microphone = mic
            await guarded {
                let made = try await self.source.startMeeting()
                self.meeting = made
                if let said = try await self.source.recordingRule(made.id) { self.ask(said) } else { try self.listen() }
            }
        }
    }

    private func ask(_ said: Verdict) { (rule, phase) = (said, .asked) }

    /// The person read the rule and goes on.
    func accept() {
        guard let read = rule, let of = meeting else { return }
        (rule, phase) = (nil, .starting)
        Task {
            await guarded {
                // Another rule, or the same one in other words, is read again.
                if read.action == "confirm", let next = try await self.source.confirmRule(of.id, read) { self.ask(next) } else { try self.listen() }
            }
        }
    }

    /// Nothing was recorded, so the meeting made for it goes to the trash.
    func cancel() {
        let of = meeting
        reset()
        if let of { Task { try? await source.trash(of.pageId) } }
    }

    private func guarded(_ work: () async throws -> Void) async {
        do { try await work() } catch {
            cancel()
            problem = error is ApiError || error is URLError ? said(error) : "The microphone could not be opened. Another app may be using it."
        }
    }

    private func listen() throws {
        guard let of = meeting, let microphone else { return }
        let hearing = Voice()
        let (stream, out) = AsyncStream<Chunk>.makeStream()
        try microphone.start { pcm, rate in
            // Refused when it was stopped while this came in.
            for chunk in (try? hearing.push(pcm: pcm, rate: UInt32(rate))) ?? [] { out.yield(chunk) }
        } onLost: { [weak self] in
            self?.problem = "The microphone went away, so the recording ended. What was said until then is kept."
            self?.stop()
        }
        source.listening(of.id)
        (voice, chunks, phase) = (hearing, out, .on)
        onStarted(of)
        // On the phone first, then in the row to be sent: an app that is closed loses no more than the last half minute.
        let (held, row) = AsyncStream<Chunk>.makeStream()
        Task {
            for await chunk in stream {
                source.keepChunk(of.id, chunk)
                row.yield(chunk)
            }
            row.finish()
        }
        sending = Task {
            for await chunk in held where await !send(of.id, chunk) { break }
        }
        Task {
            while voice === hearing {
                (seconds, level) = (Int(hearing.lengthMs() / 1000), Double(hearing.level()))
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }

    /// False when the server takes no more of it.
    private func send(_ id: String, _ chunk: Chunk) async -> Bool {
        var tries = 0
        while true {
            do {
                try await source.sendChunk(id, chunk)
                waiting = false
                return true
            } catch let error as ApiError {
                if let why = recordingEnded(error.code, message: error.detail) {
                    halt(why)
                    return false
                }
                // The server's answer stands; what may pass is tried again.
                if error.status < 500, error.status != 429 {
                    problem = "A part of the recording was not taken. " + said(error)
                    return true
                }
            } catch {}
            waiting = true
            try? await Task.sleep(for: .seconds(min(15, 1 << min(tries, 4))))
            tries += 1
        }
    }

    func stop() {
        guard let of = meeting, let hearing = voice, let out = chunks else { return }
        (phase, voice) = (.sending, nil)
        microphone?.stop()
        if let last = try? hearing.finish() { out.yield(last) }
        out.finish()
        Task {
            await sending?.value
            // It may have ended meanwhile, by a rule or by someone in the meeting.
            guard phase == .sending else { return }
            while true {
                do { try await source.stopMeeting(of.id) } catch let error as ApiError { problem = said(error) } catch {
                    waiting = true
                    try? await Task.sleep(for: .seconds(5))
                    continue
                }
                break
            }
            reset()
            onEnded(of)
        }
    }

    private func halt(_ why: String) {
        microphone?.stop()
        chunks?.finish()
        reset()
        problem = why
    }

    private func reset() {
        (phase, rule, meeting, microphone, voice, chunks, sending) = (.idle, nil, nil, nil, nil, nil, nil)
        (seconds, level, waiting) = (0, 0, false)
    }

    func notice() async throws -> String? {
        guard let meeting else { return nil }
        return try await source.recordingNotice(meeting.id)
    }
}

/// Over every screen while the microphone is open: that it is, how long, and how to stop it.
struct RecordingStrip: View {
    let recording: Recording
    let onTell: () -> Void

    var body: some View {
        let on = recording.phase == .on
        HStack(spacing: 10) {
            Circle().fill(on ? Color(uiColor: Ink.colour(0xCD2B31)) : .gray).frame(width: 10, height: 10).accessibilityHidden(true)
            Text(recording.waiting ? "No connection, kept here" : on ? clock(recording.seconds) : "Sending the rest")
                .fontWeight(.semibold).monospacedDigit().lineLimit(1)
                .accessibilityLabel(on ? "Recording, \(clock(recording.seconds))" : "Sending the rest").accessibilityIdentifier("recording")
            if on { Capsule().fill(.white.opacity(0.6)).frame(width: 4 + 44 * min(1, recording.level), height: 4).accessibilityHidden(true) }
            Spacer(minLength: 0)
            if on {
                Button("Tell others", action: onTell).frame(minHeight: 44)
                Button("Stop") { recording.stop() }.bold().frame(minWidth: 52, minHeight: 44)
            }
        }
        .foregroundStyle(.white).tint(.white)
        .padding(.leading, 18).padding(.trailing, 10).frame(minHeight: 52)
        .background(Color(uiColor: Ink.colour(0x1C1B2E)).ignoresSafeArea(edges: .top))
    }
}

/// Text to pass on, on the phone's own share sheet.
struct ShareSheet: UIViewControllerRepresentable {
    struct Words: Identifiable {
        let id = UUID()
        let text: String
    }

    let words: Words
    func makeUIViewController(context _: Context) -> UIActivityViewController { UIActivityViewController(activityItems: [words.text], applicationActivities: nil) }
    func updateUIViewController(_: UIActivityViewController, context _: Context) {}
}
